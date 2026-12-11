/**
 * Live updates over WebSocket: what the panel hears instead of asking again and again.
 *
 * A browser connects to /api/v1/events, says which server it shows ({"type":"subscribe","guild":...}), and gets that
 * server's whole state once, then every change as it happens: the player (every snapshot, at most four a second while
 * a track loads), the queue (what changed in it to a connection that takes patches, `patches=1`, see queue-patch.ts;
 * all of it to the others), the voice channel, and who is listening in a browser. Every message carries `v`, the
 * protocol version, so an old panel left open across an upgrade can tell it must reload.
 *
 * A crowd costs little more than one panel. The queue of a server goes out at most four times a second, each message
 * carrying every change since the last (a burst of changes becomes one message), and who is listening at most once a
 * second.
 * Each message is made once for everyone showing that server: a panel that can decompress (it says so with `gzip=1`
 * when it connects) gets a big one as one gzip binary frame, the same bytes for every panel; the others get the JSON
 * as text. Nothing is compressed per connection. How many connections there may be is capped in total, per login and
 * per address; one over a cap is closed with 1013 ("try again later") and a reason the panel shows.
 *
 * The browser plays along by itself, from the snapshots: the player is the clock (see core/player.ts). To turn the
 * server's times into its own, it measures the difference between the two clocks with ping/pong.
 *
 * Making a message can wait for the database (the names of who added what, the queue, the votes, the sound), so what
 * goes to one server's panels takes turns in an outbox of that server's, in the order it happened: a panel that
 * subscribes takes its turn there too, so its whole state is the first thing it gets from the server and everything
 * after it is newer, as when the state was made in one go.
 *
 * In a split jukecord an edge's hub is the same: its bus hears the core's events (bus/relay.ts), and what it reads it
 * asks the core (web/core.ts). A snapshot of the player that was on its way while a panel's state was read can arrive
 * after it, so a snapshot older than the newest one sent to a server's panels is dropped. Who listens counts the other
 * edges' browsers too (bus/presence.ts), and a logout or a revoked link ends connections on every edge.
 */
import type { WebSocket } from 'ws';
import { hostLike, type Principal, personOf } from '../app/access.ts';
import type { ActionContext } from '../app/actions.ts';
import { ActionError } from '../app/errors.ts';
import type { EdgeListeners } from '../bus/presence.ts';
import type { Ending } from '../bus/relay.ts';
import type { Bus } from '../core/bus.ts';
import { steadyNow } from '../core/clock.ts';
import { GuildLanes, throwFromTimer, timerFailure } from '../core/lanes.ts';
import type { PlayerSnapshot } from '../core/player.ts';
import type { Logger } from '../log.ts';
import { type Metrics, NO_METRICS } from '../metrics/registry.ts';
import { type LiveMetrics, liveMetrics } from '../metrics/web.ts';
import type { Outage } from '../store/outage.ts';
import type { UserRepository } from '../store/store.ts';
import { addressKey, type Caller, hostItself } from './auth.ts';
import type { AccessPort, ActionsPort } from './core.ts';
import { compressStart, gzip, gzipJoined, type Start } from './gzip.ts';
import { forGuest, type Presenter, queueForGuest } from './present.ts';
import { type QueuePatch, queuePatch, type ShownItem } from './queue-patch.ts';
import { TOO_MANY_READS } from './replies.ts';

/** The protocol version; raised when a message changes in a way an older panel would misread. */
export const EVENTS_VERSION = 1;

// A browser that has not answered two pings (60 s) is gone, even if its connection never said so.
const HEARTBEAT_MS = 30_000;
// A browser that reads so slowly that 8 MiB waits for it is cut off rather than allowed to use up memory. Nothing is
// compressed per connection, so this counts the bytes really waiting to go out: a thousand-track queue is about 40 KB
// as gzip and 350 KB as text, at most four times a second.
const MAX_BUFFERED = 8 * 1024 ** 2;
// The fewest milliseconds between two queue messages of one server; the second carries every change made meanwhile.
const QUEUE_EVERY_MS = 250;
// The same for who is listening: a crowd pressing "listen here" together is one message a second, not one each.
const LISTENERS_EVERY_MS = 1000;
// How many people a listeners message names (the panel shows a few faces and a count); the count covers everyone.
const LISTENERS_NAMED = 20;
// Messages bigger than this go as gzip to a panel that takes it; smaller ones are not worth the work on either side.
const GZIP_OVER = 2048;

/** A steady rate of messages and the most that may come at once. */
export interface SendRate {
  readonly perSecond: number;
  readonly burst: number;
}

/**
 * What one live connection may send, on its own: any message ten a second (twenty at once); a subscribe, answered with
 * the server's whole state (a quarter of a megabyte with a thousand tracks queued), two a second (five at once, a
 * person switching servers quickly); a ping one a second (three at once: the panel's first three). A connection past
 * one of them is closed (1008) with the reason: a 36-byte subscribe sent as fast as a loop goes made jukecord send
 * gigabytes in seconds and keep cores busy, as a guest of a listening link too.
 */
export const LIVE_SENDS: { readonly any: SendRate; readonly subscribe: SendRate; readonly ping: SendRate } = {
  any: { perSecond: 10, burst: 20 },
  subscribe: { perSecond: 2, burst: 5 },
  ping: { perSecond: 1, burst: 3 },
};

/** Why a connection that sent more than LIVE_SENDS allows was closed (1008). */
export const TOO_MUCH_SENT = 'this connection sent too many messages at once';

// One connection's allowance of one kind of message (see LIVE_SENDS): a bucket that fills at the rate, up to the burst,
// on the steady clock (a clock set back must not refill it, nor one set forward empty it).
class Allowance {
  private readonly rate: SendRate;
  // The messages it may send now, and when that was worked out.
  private tokens: number;
  private at: number;

  constructor(rate: SendRate, now: number) {
    this.rate = rate;
    this.tokens = rate.burst;
    this.at = now;
  }

  // Takes one message's place: false when there is none, which is the connection sending past its rate.
  take(now: number): boolean {
    // Refilled for the time since, never past the burst.
    this.tokens = Math.min(this.rate.burst, this.tokens + ((now - this.at) / 1000) * this.rate.perSecond);
    this.at = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

/** Someone listening in a browser, as the panel shows them. */
export interface Listener {
  /** The Discord user ID; null for the host, a friend and a guest. */
  readonly id: string | null;
  readonly name: string;
  readonly avatar: string | null;
  /** Set for a guest of a listening link (the panel says "Guest" in the person's language). */
  readonly guest?: true;
  /** Set for a friend the host let in with a login link (the panel says "Friend"). */
  readonly friend?: true;
}

/** Who listens in a server: the first people (up to twenty), and how many browsers play along in all. */
export interface Listeners {
  readonly people: Listener[];
  readonly count: number;
}

/** How many live connections there may be. The host's own are counted in the total only. */
export interface LiveLimits {
  /** In all (JUKECORD_LIVE_MAX). */
  readonly total: number;
  /** From one login: a panel session or an API token (each browser tab is a connection). */
  readonly perLogin: number;
  /** From one address (an IPv6 address by its /56, as the login limiter counts). */
  readonly perAddress: number;
  /**
   * How long the connections that hold a cap's places have to answer a ping after a new one was turned away for it,
   * before the ones that did not are closed (tests shorten it).
   */
  readonly probeMs?: number;
}

// How long a probed connection has to answer (see LiveLimits.probeMs). A pong comes back in a fraction of a second from
// a browser that is there, but a phone in a tunnel, or a ping stuck behind a big message on a slow line, stalls for
// several: five seconds closed a tab that stalled for six, and its reconnect was refused because the tab knocking had
// taken its place. Fifteen is the least time the panel waits before it knocks again after a 1013.
const PROBE_MS = 15_000;

/** The limits unless the settings say otherwise: a thousand in all, ten tabs per login, twenty per address. */
export const DEFAULT_LIVE_LIMITS: LiveLimits = { total: 1000, perLogin: 10, perAddress: 20, probeMs: PROBE_MS };

// One open connection.
interface Client {
  readonly socket: WebSocket;
  readonly caller: Caller;
  readonly principal: Principal;
  readonly who: Listener;
  // Who it is among the listeners: one person however many tabs (their Discord ID, the host), each friend's and
  // guest's browser one of its own.
  readonly person: string;
  // Whether its browser can decompress gzip (it said so when it connected).
  readonly gzip: boolean;
  // The keys it counts under for the caps, or null when it is not counted there (the host).
  readonly login: string | null;
  readonly address: string | null;
  // The server it shows, once subscribed.
  guild: string | null;
  // Whether its browser is playing along.
  listening: boolean;
  // Set by every pong; cleared by every ping. Still clear at the next ping means the browser is gone.
  alive: boolean;
  // When the last pong came (on the steady clock; at first, when it connected), for the probes at a cap.
  pongAt: number;
  // Counts subscribes: one that finishes after a newer one began is dropped, so the last server asked for wins.
  asking: number;
  // The newest queue version it has, so a combined queue message is not sent to a panel whose state already had it.
  queueVersion: number;
  // Whether it takes the queue's changes as patches (it said so when it connected, `patches=1`): it is sent the whole
  // queue in its state and when it holds another version than the one a patch is from, and patches otherwise.
  readonly patches: boolean;
  // What it may still send (see LIVE_SENDS), and whether it was closed for sending past it (what it sent after is
  // left unread).
  readonly sends: { readonly any: Allowance; readonly subscribe: Allowance; readonly ping: Allowance };
  cut: boolean;
}

// A server's queue as the start of a message, `{"v":1,"guild":"…","queue":{…}`, made once per version of the queue:
// both the queue messages and every subscribe's state are this start and an ending. Its compressed form is made the
// first time a panel that takes gzip needs it.
interface QueueStart {
  readonly version: number;
  readonly bytes: Buffer;
  compressed: Start | null;
}

// The queue as the panels are sent it (the presenter's form).
type Shown = Awaited<ReturnType<Presenter['queue']>>;

// One read of a server's queue, made once per version of it: the queue as the panels are sent it, and the starts of
// the messages that carry it whole, made the first time one is needed (a crowd whose panels all take patches never
// needs one, and a long queue's start is megabytes of JSON). The guests' start is the same queue with who added each
// track by name only (see forGuest).
interface QueueRead {
  readonly version: number;
  readonly shown: Shown;
  start: QueueStart | null;
  guestStart: QueueStart | null;
}

// Everything kept per server that some connection shows: those connections, its queue, who listens, and the timers
// that hold back the queue and listener messages.
interface Room {
  readonly clients: Set<Client>;
  // The newest read of its queue (each subscribe's state carries it), and the one its connections were last sent in a
  // queue message, which a patch is worked out from: they differ while changes wait for the next message.
  latest: QueueRead | null;
  sent: QueueRead | null;
  queueTimer: NodeJS.Timeout | null;
  // When the last queue and listener messages went, on the steady clock (core/clock.ts): never a date.
  queueSentAt: number;
  listeners: Listeners | null;
  listenersTimer: NodeJS.Timeout | null;
  listenersSentAt: number;
  // The votes to skip, held back like the queue (a crowd voting together is one message a quarter second).
  votesTimer: NodeJS.Timeout | null;
  votesSentAt: number;
}

// What one connection is sent: bytes, as a binary frame (gzip) or a text frame (JSON).
interface Frame {
  readonly data: Buffer;
  readonly binary: boolean;
}

/** What the hub reads of the actions: the state of a server and its changes (the core's own, or over the bus). */
export type HubActions = Pick<
  ActionsPort,
  'nowPlaying' | 'queue' | 'voiceChannels' | 'skipVotes' | 'skipVoters' | 'currentSound'
>;

/** Who listens in the browsers of the other edges of a split jukecord, as bus/presence.ts adds them up. */
export interface ElsewhereListeners {
  /** How many browsers play along to a server there. */
  count(guildId: string): number;
  /** The people among them as panels show them, each with the key the hub counts them by. */
  shown(guildId: string): readonly { readonly person: string; readonly who: Listener }[];
}

export interface EventHubOptions {
  readonly bus: Bus;
  readonly actions: HubActions;
  readonly access: Pick<AccessPort, 'context'>;
  readonly presenter: Presenter;
  readonly users: UserRepository;
  readonly log: Logger;
  /** A server's queue version without reading the queue, so a cached queue can be told current or not. */
  readonly queueVersion: (guildId: string) => number;
  readonly now?: () => number;
  /** Whether a caller's login still exists (logged out, expired and revoked logins end their connections). */
  readonly stillValid?: (caller: Caller) => boolean | Promise<boolean>;
  /** How many connections there may be (default DEFAULT_LIVE_LIMITS). */
  readonly limits?: LiveLimits;
  /** The fewest milliseconds between queue messages and between listener messages of a server (tests shorten them). */
  readonly queueEveryMs?: number;
  readonly listenersEveryMs?: number;
  /** Hears, when the log says so, that connections were refused at the cap of every live connection, and how many. */
  readonly refused?: (count: number, limit: number) => void;
  /** The other edges' listeners, in a split jukecord: counted with this hub's own and shown beside them. */
  readonly elsewhere?: ElsewhereListeners;
  /** Hears the connections this hub ends that other edges must end too (a logout, a revoked listening link). */
  readonly endings?: (ending: Ending) => void;
  /**
   * Whether what its messages are made of is read from another service (an edge's reads are the core's commands): a
   * read that fails (the core away or late) is then said in the log and the message left out, the panels hearing
   * the next change or asking again once the core is back, instead of thrown as jukecord's own trouble.
   */
  readonly remote?: boolean;
  /** Where the connections and what is sent on them are counted; nowhere in tests that do not look. */
  readonly metrics?: Metrics;
  /**
   * The database not answering while one process makes a message a timer sends (a queue, the votes): waited out, and
   * the message sent again once it answers (store/outage.ts).
   */
  readonly outage?: Outage;
  /**
   * Counts a subscribe, which reads a server's whole state, against its login's rate of reads (the API's GETs): 0 when
   * it may go ahead, else the milliseconds until it may. None: subscribes are held to LIVE_SENDS alone.
   */
  readonly readRate?: (caller: Caller) => Promise<number>;
  /** What one connection may send (default LIVE_SENDS; tests set others). */
  readonly sends?: typeof LIVE_SENDS;
}

// The labels of the two kinds of frame, made once (every message to every panel is counted).
const TEXT_FRAME = { frame: 'text' } as const;
const BINARY_FRAME = { frame: 'binary' } as const;

/** What a new connection asks for, where it comes from, and what its browser can take. */
export interface AttachOptions {
  /** The server to subscribe to at once. */
  readonly guild?: string | undefined;
  /** Whether the browser can decompress gzip messages. */
  readonly gzip?: boolean;
  /** Whether it takes the queue's changes as patches (`queue-patch`) rather than the whole queue each time. */
  readonly patches?: boolean;
  /** The address it comes from, for the per-address cap. */
  readonly address?: string | undefined;
  /**
   * Hands over what the browser said before the hub took the connection (its login was being read), in order, and
   * stops keeping it: called once, as the hub starts listening to the connection itself.
   */
  readonly early?: () => readonly string[];
}

// The voice channels as one viewer sees them, the votes to skip, and the voice channel's sound.
type VoiceView = Awaited<ReturnType<HubActions['voiceChannels']>>;
type SkipVotesView = Awaited<ReturnType<HubActions['skipVotes']>>;
type SoundView = Awaited<ReturnType<HubActions['currentSound']>>;

// The context for reading a server's state on behalf of everyone subscribed to it (reading needs no rights).
function reader(guildId: string): ActionContext {
  return { guildId, userId: null, mayControl: false, mayManage: false };
}

// What a guest is told of the voice channel: that the bot is in one (the listening bar says the music plays there),
// not which, nor the server's other channels.
function guestVoice(voice: VoiceView): VoiceView {
  return { current: voice.current ? { channelId: '', name: '' } : null, channels: [] };
}

// Whether a connection is a guest's (a listening link's), who is given no Discord ID or picture of anyone.
function isGuest(client: Client): boolean {
  return client.principal.kind === 'guest';
}

// What a guest is told of who listens: how many, not who (their names, IDs and pictures are the server's people's).
function guestListeners(listeners: Listeners): Listeners {
  return { people: [], count: listeners.count };
}

// A queue's patch as a guest is sent it: the items it brings with who added each by name only (see forGuest), as the
// guest's whole queue has them.
function patchForGuest<Item extends ShownItem & { readonly addedBy: string | null }>(
  patch: QueuePatch<Item>,
): QueuePatch<Item> {
  return {
    ...patch,
    added: patch.added.map((entry) => ({ index: entry.index, item: forGuest(entry.item) })),
    changed: patch.changed.map((item) => forGuest(item)),
  };
}

// The context for what one connection may see: its own person (voice channels are listed as they see them in
// Discord), or the host and whoever may do what the host may, who see them all.
function viewer(client: Client, guildId: string): ActionContext {
  const principal = client.principal;
  return {
    guildId,
    userId: personOf(principal),
    mayControl: false,
    mayManage: hostLike(principal),
  };
}

// A message as JSON bytes, with the protocol version first.
function json(message: Record<string, unknown>): Buffer {
  return Buffer.from(JSON.stringify({ v: EVENTS_VERSION, ...message }));
}

// A message for several connections: as text for those that read text, and as gzip, made once the first time a
// connection that takes gzip needs it (a big message only). Both forms are made only if someone needs them.
function outgoing(size: number, text: () => Buffer, packed: () => Buffer): (client: Client) => Frame {
  let asText: Buffer | null = null;
  let asGzip: Buffer | null = null;
  return (client) => {
    if (client.gzip && size > GZIP_OVER) {
      asGzip ??= packed();
      return { data: asGzip, binary: true };
    }
    asText ??= text();
    return { data: asText, binary: false };
  };
}

export class EventHub {
  private readonly options: EventHubOptions;
  private readonly now: () => number;
  // The caps: the options' at first; the total changes while jukecord runs when the settings say so (JUKECORD_LIVE_MAX).
  private limits: LiveLimits;
  private readonly queueEveryMs: number;
  private readonly listenersEveryMs: number;
  // What one connection may send (see LIVE_SENDS).
  private readonly sends: typeof LIVE_SENDS;
  // Connections closed for sending too much since the log last said so, and when that was (once a minute at most).
  private cutOff = 0;
  private cutOffToldAt = Number.NEGATIVE_INFINITY;
  private readonly clients = new Set<Client>();
  // The servers some connection shows, each with its connections and what is kept for them.
  private readonly rooms = new Map<string, Room>();
  // Open connections per login and per address, for the caps.
  private readonly perLogin = new Map<string, number>();
  private readonly perAddress = new Map<string, number>();
  // Connections refused since the log last said so, and when that was: a crowd knocking again and again is told in
  // the log once a minute, not once per knock.
  private refused = 0;
  private refusedToldAt = Number.NEGATIVE_INFINITY;
  // The probes under way, by the cap they are for (see probe), so a crowd knocking again does not ping again.
  private readonly probing = new Map<string, NodeJS.Timeout>();
  private readonly heartbeat: NodeJS.Timeout;
  // The bus listeners, kept to remove them on close.
  private readonly off: (() => void)[] = [];
  // What goes to each server's panels, one message (or one panel's state) at a time, in the order it happened: a
  // message waits for the database while it is made, and must not overtake the one before it.
  private readonly outbox = new GuildLanes();
  // The newest player snapshot's version sent to each server's panels (in a state or a message), while they are
  // there: an older one arriving afterwards (it was on its way while a state was read from the core) is not sent.
  private readonly newestPlayer = new Map<string, number>();
  // The messages and bytes sent, and the connections, for the metrics.
  private readonly sent: LiveMetrics;
  // Counted up by every restartAll: work begun before one (a snapshot on its way, a state being read) is for
  // connections that are gone, from a core that may be gone, and is dropped.
  private generation = 0;
  // When the log last said a message could not be made (an edge with its core away says it once a minute).
  private unsentToldAt = Number.NEGATIVE_INFINITY;

  /**
   * The most live connections at once from now on. Those already open stay (a smaller cap is not a reason to close
   * anyone's panel); new ones wait for a place under it.
   */
  setTotal(total: number): void {
    this.limits = { ...this.limits, total };
  }

  constructor(options: EventHubOptions) {
    this.options = options;
    const metrics = options.metrics ?? NO_METRICS;
    this.sent = liveMetrics(metrics);
    // Both kinds of frame named from the start, at zero.
    for (const labels of [TEXT_FRAME, BINARY_FRAME]) this.sent.messages.inc(labels, 0);
    // How many are connected, and how many of those play along, read when the metrics are written.
    metrics.collect(() => {
      const counts = this.counts();
      this.sent.connections.set(counts.connections);
      this.sent.listeners.set(counts.listening);
    });
    this.now = options.now ?? Date.now;
    this.limits = options.limits ?? DEFAULT_LIVE_LIMITS;
    this.queueEveryMs = options.queueEveryMs ?? QUEUE_EVERY_MS;
    this.listenersEveryMs = options.listenersEveryMs ?? LISTENERS_EVERY_MS;
    this.sends = options.sends ?? LIVE_SENDS;
    const { bus, presenter, actions } = options;
    const onPlayer = (snapshot: PlayerSnapshot) => {
      // Built only if someone is there to get it; small, so sent at once (the browsers follow the clock with it), in
      // its turn: the snapshot is the one of this moment, its names are read on the way.
      if (!this.rooms.has(snapshot.guildId)) return;
      const generation = this.generation;
      return this.post(snapshot.guildId, async () => {
        // Its panels are gone since (the last one left, or every one was told to reconnect): nobody to send it to,
        // and its number must not stay to hold back the snapshots that come next (a new core counts from the start).
        if (generation !== this.generation || !this.rooms.has(snapshot.guildId)) return;
        // Older than what the panels have: dropped (in one process that never happens; across services it can).
        if (snapshot.version <= (this.newestPlayer.get(snapshot.guildId) ?? -1)) return;
        this.newestPlayer.set(snapshot.guildId, snapshot.version);
        const player = await presenter.player(snapshot);
        const room = this.rooms.get(snapshot.guildId);
        if (!room) return;
        const bytes = json({ type: 'player', guild: snapshot.guildId, player });
        const frame = outgoing(
          bytes.length,
          () => bytes,
          () => gzip(bytes),
        );
        // A guest's form only when a guest shows the server: who added the track by name only.
        const guests = [...room.clients].some(isGuest);
        const guestBytes = guests ? json({ type: 'player', guild: snapshot.guildId, player: forGuest(player) }) : bytes;
        const guestFrame = guests
          ? outgoing(
              guestBytes.length,
              () => guestBytes,
              () => gzip(guestBytes),
            )
          : frame;
        this.broadcast(room, (client) => (isGuest(client) ? guestFrame : frame)(client));
      });
    };
    const onQueue = ({ guildId }: { guildId: string }) => {
      const room = this.rooms.get(guildId);
      if (room) this.queueSoon(guildId, room);
    };
    const onVoice = ({ guildId }: { guildId: string }) => {
      if (!this.rooms.has(guildId)) return;
      // In its turn, as every message to a server's panels: a state being made goes out before it.
      return this.post(guildId, () => {
        const room = this.rooms.get(guildId);
        if (!room) return;
        // Each connection gets the channels its own person can see, worked out once per person; a guest, only that
        // the bot is in one.
        const keyOf = (client: Client) => {
          const context = viewer(client, guildId);
          return client.principal.kind === 'guest'
            ? 'guest'
            : (context.userId ?? (context.mayManage ? 'host' : 'anyone'));
        };
        const lists = new Map<string, VoiceView | Promise<VoiceView>>();
        for (const client of room.clients) {
          const key = keyOf(client);
          if (lists.has(key)) continue;
          const shown = (voice: VoiceView) => (client.principal.kind === 'guest' ? guestVoice(voice) : voice);
          const voice = actions.voiceChannels(viewer(client, guildId));
          lists.set(key, voice instanceof Promise ? voice.then(shown) : shown(voice));
        }
        const send = (ready: ReadonlyMap<string, VoiceView>) => {
          for (const client of this.rooms.get(guildId)?.clients ?? []) {
            const list = ready.get(keyOf(client));
            if (list) this.send(client, { type: 'voice', guild: guildId, voice: list });
          }
        };
        // One process knows every list at once, and sends them at once; an edge asks the core for them all together.
        const asked = [...lists].filter((entry): entry is [string, Promise<VoiceView>] => entry[1] instanceof Promise);
        if (asked.length === 0) return send(lists as ReadonlyMap<string, VoiceView>);
        return Promise.all(asked.map(async ([key, list]) => [key, await list] as const)).then((answers) => {
          for (const [key, list] of answers) lists.set(key, list);
          send(lists as ReadonlyMap<string, VoiceView>);
        });
      }).catch((error: unknown) => this.unsent(error, 'voice channels', guildId, false));
    };
    // The votes to skip changed: the panels hear the new view soon, at most four times a second.
    const onVotes = ({ guildId }: { guildId: string }) => {
      const room = this.rooms.get(guildId);
      if (room) this.votesSoon(guildId, room);
    };
    // The voice channel's sound changed (a person's change, held to the rates): small, made once, sent at once.
    const onSound = ({ guildId }: { guildId: string }) => {
      if (!this.rooms.has(guildId)) return;
      return this.post(guildId, async () => {
        const sound = await actions.currentSound(guildId);
        const room = this.rooms.get(guildId);
        if (!room) return;
        const bytes = json({ type: 'sound', guild: guildId, sound });
        this.broadcast(
          room,
          outgoing(
            bytes.length,
            () => bytes,
            () => gzip(bytes),
          ),
        );
      }).catch((error: unknown) => this.unsent(error, 'sound', guildId, false));
    };
    bus.on('player', onPlayer);
    bus.on('queue', onQueue);
    bus.on('voice', onVoice);
    bus.on('votes', onVotes);
    bus.on('sound', onSound);
    this.off.push(
      () => bus.off('player', onPlayer),
      () => bus.off('queue', onQueue),
      () => bus.off('voice', onVoice),
      () => bus.off('votes', onVotes),
      () => bus.off('sound', onSound),
    );
    this.heartbeat = setInterval(() => this.beat(), HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  /**
   * Takes over a new connection from a logged-in caller; `guild` subscribes at once when given. A connection over one
   * of the caps is closed with 1013 and the reason, and false is returned (false too for a browser gone meanwhile).
   */
  async attach(socket: WebSocket, caller: Caller, options: AttachOptions = {}): Promise<boolean> {
    const principal = caller.principal;
    // The person's name and picture are read first: from the caps' check to the connection counted nothing waits, so
    // two connections at once cannot both take the last place.
    // A Discord user's and a member's name are the users table's (a member's key is theirs in the data).
    const personId = personOf(principal);
    const person = personId === null ? null : await this.options.users.get(personId);
    // Gone while the name was read: nothing to take, and no goodbye will come for it.
    if (socket.readyState !== socket.OPEN) return false;
    // The host itself (its token, the browsers it logged in with a link) is not held to the per-login and per-address
    // caps: it is the machine's own, and its tabs and scripts are its business. A token the host made is a login of its
    // own here too (see hostItself): one leaked or looping could otherwise take every place there is. Every
    // connection counts in the total.
    const host = hostItself(caller);
    const login = host ? null : (caller.sessionHash ?? `token ${caller.tokenId ?? 'host'}`);
    const address = host ? null : addressKey(options.address);
    const refusal =
      this.clients.size >= this.limits.total
        ? 'jukecord has as many live connections as it allows'
        : login !== null && (this.perLogin.get(login) ?? 0) >= this.limits.perLogin
          ? 'too many live connections for this login; close a tab or two'
          : address !== null && (this.perAddress.get(address) ?? 0) >= this.limits.perAddress
            ? 'too many live connections from this address; close a tab or two'
            : null;
    if (refusal) {
      // 1013: try again later. Said in the log too, at most once a minute with how many there were, and with a hint
      // for the usual cause of the per-address one.
      this.refused += 1;
      if (steadyNow() - this.refusedToldAt >= 60_000) {
        this.options.log.info('refused live connections', {
          count: this.refused,
          last: refusal,
          ...(address !== null && refusal.includes('address')
            ? { hint: 'behind a reverse proxy, set JUKECORD_TRUST_PROXY so each browser has its own address' }
            : {}),
        });
        if (refusal.startsWith('jukecord has as many')) this.options.refused?.(this.refused, this.limits.total);
        this.refused = 0;
        this.refusedToldAt = steadyNow();
      }
      socket.close(1013, refusal);
      // The places may be held by tabs whose browser is gone without a goodbye (the network lost), which the
      // heartbeat finds only within a minute: those that hold this cap's places are pinged now, and the ones that do
      // not answer are let go, so that the panel's next try, a little later, gets in.
      if (refusal.includes('login')) {
        this.probe(`login ${login}`, (other) => other.login === login);
      } else if (refusal.includes('address')) {
        this.probe(`address ${address}`, (other) => other.address === address);
      } else {
        this.probe('all', () => true);
      }
      return false;
    }
    const who: Listener =
      principal.kind === 'host'
        ? { id: null, name: 'Host', avatar: null }
        : principal.kind === 'guest'
          ? { id: null, name: 'Guest', avatar: null, guest: true }
          : principal.kind === 'friend'
            ? { id: null, name: 'Friend', avatar: null, friend: true }
            : { id: personId, name: person?.name ?? personId ?? '', avatar: person?.avatar ?? null };
    const client: Client = {
      socket,
      caller,
      principal,
      who,
      // A Discord user and a member by who they are, however many tabs; the host as one; each friend's and guest's
      // browser on its own.
      person:
        personId ??
        (principal.kind === 'host' ? 'host' : `${principal.kind} ${caller.sessionHash ?? caller.tokenId ?? ''}`),
      gzip: options.gzip === true,
      login,
      address,
      guild: null,
      listening: false,
      alive: true,
      pongAt: steadyNow(),
      asking: 0,
      queueVersion: -1,
      patches: options.patches === true,
      // Every kind's allowance full at the start: the panel's first messages (a subscribe, "listening", three pings)
      // come together.
      sends: {
        any: new Allowance(this.sends.any, steadyNow()),
        subscribe: new Allowance(this.sends.subscribe, steadyNow()),
        ping: new Allowance(this.sends.ping, steadyNow()),
      },
      cut: false,
    };
    this.clients.add(client);
    if (login !== null) this.perLogin.set(login, (this.perLogin.get(login) ?? 0) + 1);
    if (address !== null) this.perAddress.set(address, (this.perAddress.get(address) ?? 0) + 1);
    socket.on('pong', () => {
      client.alive = true;
      client.pongAt = steadyNow();
    });
    socket.on('message', (data) => void this.onMessage(client, String(data)));
    // What it said before it was taken (while its login was read), handed over now that the hub listens itself.
    const early = options.early?.() ?? [];
    socket.on('close', () => this.drop(client));
    socket.on('error', (error) => this.options.log.debug('a panel connection failed', { error }));
    this.send(client, { type: 'hello', serverTime: this.now(), you: who });
    if (options.guild) void this.subscribe(client, options.guild);
    // Heard in the order it was said, after the subscribe the connection asked for in its address.
    for (const text of early) void this.onMessage(client, text);
    return true;
  }

  // Sends to a server's panels in that server's turn of the outbox (see the module comment): `task` makes the
  // message and writes it, after everything asked for before.
  private post(guildId: string, task: () => void | Promise<void>): Promise<void> {
    return this.outbox.later(guildId, task);
  }

  // Pings the connections that match, unless they were pinged for the same cap within the last probe, and closes the
  // ones that have not answered when the probe's time is up. The heartbeat's own marks are left alone.
  private probe(key: string, holds: (client: Client) => boolean): void {
    if (this.probing.has(key)) return;
    const started = steadyNow();
    const probed = [...this.clients].filter(holds);
    for (const client of probed) {
      try {
        client.socket.ping();
      } catch {
        // A socket that cannot take a ping is as good as gone: it is closed below with the others that did not answer.
      }
    }
    const timer = setTimeout(() => {
      this.probing.delete(key);
      for (const client of probed) {
        if (!this.clients.has(client) || client.pongAt >= started) continue;
        client.socket.terminate();
        this.drop(client);
      }
    }, this.limits.probeMs ?? PROBE_MS);
    timer.unref();
    this.probing.set(key, timer);
  }

  /**
   * The people listening in a browser to a server (the first twenty), and how many browsers that is: this hub's, and
   * the other edges' in a split jukecord.
   */
  listeners(guildId: string): Listeners {
    const room = this.rooms.get(guildId);
    if (room) return this.listenersOf(room, guildId);
    const elsewhere = this.options.elsewhere;
    if (!elsewhere) return { people: [], count: 0 };
    return {
      people: elsewhere
        .shown(guildId)
        .slice(0, LISTENERS_NAMED)
        .map((entry) => entry.who),
      count: elsewhere.count(guildId),
    };
  }

  /** Who listens to a server in this hub's own browsers, for the other services of a split jukecord. */
  ownListeners(guildId: string): EdgeListeners {
    const room = this.rooms.get(guildId);
    if (!room) return { count: 0, shown: [], people: [] };
    const shown = new Map<string, Listener>();
    let count = 0;
    for (const client of room.clients) {
      if (!client.listening) continue;
      count += 1;
      if (shown.size < LISTENERS_NAMED && !shown.has(client.person)) shown.set(client.person, client.who);
    }
    return {
      count,
      shown: [...shown].map(([person, who]) => ({ person, who })),
      people: this.listeningPeople(guildId),
    };
  }

  /** The servers with anyone listening in this hub's browsers. */
  listenedGuilds(): string[] {
    const guilds: string[] = [];
    for (const [guildId, room] of this.rooms) {
      for (const client of room.clients) {
        if (!client.listening) continue;
        guilds.push(guildId);
        break;
      }
    }
    return guilds;
  }

  /** Who listens to a server on the other edges changed: its panels hear the new count, as for a change here. */
  elsewhereChanged(guildId: string): void {
    const room = this.rooms.get(guildId);
    if (!room) return;
    room.listeners = null;
    this.listenersSoon(guildId, room);
  }

  /**
   * Who listens along in a server's browsers, each person once: for the votes to skip, which count people, not tabs.
   * By Discord ID, "host" for the host, and each friend's browser on its own (as the listeners count them). A guest of
   * a listening link is not counted: it has no login of the server's, cannot vote, and one link lets in 25 of them.
   */
  listeningPeople(guildId: string): string[] {
    const room = this.rooms.get(guildId);
    if (!room) return [];
    const people = new Set<string>();
    for (const client of room.clients) {
      if (client.listening && client.principal.kind !== 'guest') people.add(client.person);
    }
    return [...people];
  }

  /** Open connections and, of those, how many are playing along (for /metrics). */
  counts(): { connections: number; listening: number } {
    let listening = 0;
    for (const client of this.clients) if (client.listening) listening += 1;
    return { connections: this.clients.size, listening };
  }

  /**
   * Ends the connections of the logins that match, saying why (a logout ends that browser's live updates at once, a
   * revoked listening link its guests').
   */
  end(match: (caller: Caller) => boolean, reason = 'logged out'): void {
    for (const client of this.clients) {
      if (!match(client.caller)) continue;
      client.socket.close(4401, reason);
      this.drop(client);
    }
  }

  /** Ends a session's connections (it logged out): here, and on every other edge of a split jukecord. */
  endSession(sessionHash: string, reason = 'logged out'): void {
    this.ended({ what: 'session', sessionHash, reason });
    this.options.endings?.({ what: 'session', sessionHash, reason });
  }

  /** Ends a listening link's guests' connections (it was revoked): here, and on every other edge. */
  endGuests(linkId: number, reason = 'the listening link has ended'): void {
    this.ended({ what: 'guests', linkId, reason });
    this.options.endings?.({ what: 'guests', linkId, reason });
  }

  /** Ends the connections an ending names, here only (another edge or the core said so, and told the others). */
  ended(ending: Ending): void {
    if (ending.what === 'session') this.end((caller) => caller.sessionHash === ending.sessionHash, ending.reason);
    else
      this.end(
        (caller) => caller.principal.kind === 'guest' && caller.principal.linkId === ending.linkId,
        ending.reason,
      );
  }

  /**
   * Closes every connection with 1012 (a service restart), which the panels take as "reconnect", and goes on taking
   * connections: the core this edge serves was lost or replaced, or the bus lost what it was carrying, so each panel
   * asks for the whole state again (its player numbers start afresh with a new core).
   */
  restartAll(reason = 'jukecord is restarting'): void {
    this.generation += 1;
    for (const client of [...this.clients]) {
      client.socket.close(1012, reason);
      this.drop(client);
    }
    // Every room is empty now, and the next states start the count of snapshots afresh.
    this.newestPlayer.clear();
  }

  /** Closes every connection (shutting down): the panels reconnect to the next jukecord. */
  close(): void {
    clearInterval(this.heartbeat);
    for (const off of this.off) off();
    for (const room of this.rooms.values()) this.stopTimers(room);
    this.rooms.clear();
    for (const client of this.clients) client.socket.close(1001, 'jukecord is restarting');
    this.clients.clear();
    this.perLogin.clear();
    this.perAddress.clear();
    for (const timer of this.probing.values()) clearTimeout(timer);
    this.probing.clear();
  }

  // One message from a browser. Anything unexpected is ignored: a panel from a newer version may say more.
  private async onMessage(client: Client, text: string): Promise<void> {
    // A connection closed for sending too much: what it sent after is not read.
    if (client.cut) return;
    // Every message counts, read or not (one that is no JSON costs its parse too).
    const now = steadyNow();
    if (!client.sends.any.take(now)) return this.sentTooMuch(client);
    let message: { type?: unknown; guild?: unknown; on?: unknown; t?: unknown };
    try {
      message = JSON.parse(text) as typeof message;
    } catch {
      return;
    }
    if (message.type === 'subscribe' && typeof message.guild === 'string') {
      // Each is answered with the server's whole state: held to a rate of its own.
      if (!client.sends.subscribe.take(now)) return this.sentTooMuch(client);
      await this.subscribe(client, message.guild);
    } else if (message.type === 'ping' && !client.sends.ping.take(now)) {
      // A ping is answered at once: held to its own rate too (the panel sends three, then one a half minute).
      return this.sentTooMuch(client);
    } else if (message.type === 'listening' && typeof message.on === 'boolean') {
      if (client.listening === message.on) return;
      client.listening = message.on;
      if (client.guild) this.listenersChanged(client.guild);
    } else if (message.type === 'ping' && typeof message.t === 'number') {
      // The browser's own time comes back with the server's: the browser works out the difference of the clocks.
      this.send(client, { type: 'pong', t: message.t, serverTime: this.now() });
    }
  }

  // Closes a connection that sent more than it may (see LIVE_SENDS), once, with why (1008: the rules of the
  // connection were broken); said in the log at most once a minute, with how many since.
  private sentTooMuch(client: Client): void {
    if (client.cut) return;
    client.cut = true;
    client.socket.close(1008, TOO_MUCH_SENT);
    this.cutOff += 1;
    if (steadyNow() - this.cutOffToldAt < 60_000) return;
    this.options.log.warn('closed live connections that sent too many messages', {
      count: this.cutOff,
      login: client.login ?? 'the host',
    });
    this.cutOff = 0;
    this.cutOffToldAt = steadyNow();
  }

  // Switches a connection to a server and sends that server's whole state.
  private async subscribe(client: Client, guildId: string): Promise<void> {
    // The whole state is a read of the server, held to the login's rate of reads as the API's are (the host's own
    // apart, as there): past it, the connection is asked to come back later (1013), as a read is answered 429. Asked
    // only where there is a rate to ask (a hub without one goes on in the same turn).
    const rate = this.options.readRate;
    if (rate && (await rate(client.caller)) > 0) {
      if (!client.cut) {
        client.cut = true;
        client.socket.close(1013, TOO_MANY_READS);
      }
      return;
    }
    // The access check may wait for Discord; a subscribe that began later (another server chosen meanwhile) wins.
    client.asking += 1;
    const mine = client.asking;
    const generation = this.generation;
    try {
      await this.options.access.context(client.principal, guildId);
    } catch (error) {
      if (client.asking !== mine) return;
      const code = error instanceof ActionError ? error.code : 'unavailable';
      this.send(client, { type: 'error', code, message: error instanceof Error ? error.message : String(error) });
      return;
    }
    // Asked again later, or closed while Discord answered: this answer is not needed.
    if (client.asking !== mine || !this.clients.has(client)) return;
    // Its turn among what goes to the server's panels: the state is the first thing this connection gets from the
    // server, and every message after it is newer.
    await this.post(guildId, async () => {
      // Asked again later, or closed, while it waited for its turn: not needed either.
      if (client.asking !== mine || !this.clients.has(client)) return;
      const before = client.guild;
      if (before !== guildId) {
        this.leaveRoom(client);
        client.guild = guildId;
        this.roomOf(guildId).clients.add(client);
        // A listener who switches servers stops counting in the old one and starts in the new one, before the state
        // below is made: the listeners in it count this one already.
        if (client.listening) {
          if (before) this.listenersChanged(before);
          this.listenersChanged(guildId);
        }
      }
      const room = this.roomOf(guildId);
      const { actions, presenter } = this.options;
      let state: {
        snapshot: PlayerSnapshot;
        voice: VoiceView;
        votes: SkipVotesView;
        sound: SoundView;
        start: QueueStart;
      };
      try {
        // The player as it is at this turn: a change of it from now on is sent after this state. (Asked of the core
        // in an edge, where a snapshot on its way meanwhile may come after it: the newest is noted, see onPlayer.)
        const snapshot = await actions.nowPlaying(reader(guildId));
        // Gone meanwhile (closed, or every connection told to reconnect): its number would outlive it.
        if (generation !== this.generation || client.asking !== mine || !this.clients.has(client)) return;
        this.newestPlayer.set(guildId, Math.max(snapshot.version, this.newestPlayer.get(guildId) ?? -1));
        // The queue, the big part, is the start made once per version (a guest's, its own form); only the end is this
        // connection's own.
        const start = this.startOf(guildId, await this.queueRead(guildId, room), isGuest(client));
        const voice = await actions.voiceChannels(viewer(client, guildId));
        // The votes as this connection's person sees them: with whether they voted (their panel's Skip says so).
        const votes = await actions.skipVotes(viewer(client, guildId));
        const sound = await actions.currentSound(guildId);
        state = { snapshot, voice, votes, sound, start };
      } catch (error) {
        // The state could not be read (an edge's core away or late, or the database): the connection leaves the
        // room it never got the state of, and is told, as for a server it may not open; "unavailable" has the
        // panel ask again shortly.
        this.unsent(error, 'state', guildId, true);
        if (client.asking !== mine || !this.clients.has(client)) return;
        this.leaveRoom(client);
        client.guild = null;
        if (client.listening) this.listenersChanged(guildId);
        const code = error instanceof ActionError ? error.code : 'unavailable';
        const message =
          error instanceof ActionError
            ? error.message
            : 'jukecord could not read this server now; try again in a moment';
        this.send(client, { type: 'error', code, message });
        return;
      }
      const { snapshot, voice, votes, sound, start } = state;
      client.queueVersion = start.version;
      const presented = await presenter.player(snapshot);
      // A guest is told who added the track by name only, of the voice channel that the bot is in one, and of who
      // listens how many: no Discord ID, name of a channel or picture of anyone.
      const guest = isGuest(client);
      const player = guest ? forGuest(presented) : presented;
      const listeners = this.listenersOf(room, guildId);
      const ending = Buffer.from(
        `,"type":"state","player":${JSON.stringify(player)},` +
          `"voice":${JSON.stringify(guest ? guestVoice(voice) : voice)},` +
          `"listeners":${JSON.stringify(guest ? guestListeners(listeners) : listeners)},` +
          `"votes":${JSON.stringify(votes)},` +
          `"sound":${JSON.stringify(sound)}}`,
      );
      this.write(
        client,
        outgoing(
          start.bytes.length + ending.length,
          () => Buffer.concat([start.bytes, ending]),
          () => gzipJoined(this.compressedStart(start), ending),
        )(client),
      );
    });
  }

  // A message for a server's panels that could not be made. An edge's reads are the core's commands, which fail
  // while the core is away or late: said in the log (once a minute) and left, the panels hearing the next change or
  // asking again once the core is back. In one process it is jukecord's own trouble: a timer's message waits for a
  // database that does not answer (said once, and `again` sends it once it answers, store/outage.ts), any other
  // failure is thrown from the timer as before (`fromTimer`); a listener's is passed on to the bus, which says which
  // listener failed, as before; a state that could not be read is said either way, since the panel asking for it is
  // told.
  private unsent(error: unknown, what: string, guildId: string, fromTimer: boolean, again?: () => void): void {
    if (!this.options.remote && what !== 'state') {
      if (fromTimer) {
        timerFailure(this.options.outage, `panels ${what} ${guildId}`, again ?? (() => {}))(error);
        return;
      }
      throw error;
    }
    if (!this.options.remote) {
      this.options.log.error("could not read a server's state for a panel", { guild: guildId, error });
      return;
    }
    const now = steadyNow();
    if (now - this.unsentToldAt < 60_000) return;
    this.unsentToldAt = now;
    this.options.log.warn(`could not make the ${what} for a server's panels: the core did not answer`, {
      guild: guildId,
      error,
    });
  }

  // The room of a server, made when the first connection shows it.
  private roomOf(guildId: string): Room {
    let room = this.rooms.get(guildId);
    if (!room) {
      room = {
        clients: new Set(),
        latest: null,
        sent: null,
        queueTimer: null,
        queueSentAt: Number.NEGATIVE_INFINITY,
        listeners: null,
        listenersTimer: null,
        listenersSentAt: Number.NEGATIVE_INFINITY,
        votesTimer: null,
        votesSentAt: Number.NEGATIVE_INFINITY,
      };
      this.rooms.set(guildId, room);
    }
    return room;
  }

  // Takes a connection out of the room of the server it showed; the last one out closes the room and what it kept.
  private leaveRoom(client: Client): void {
    const guildId = client.guild;
    const room = guildId === null ? undefined : this.rooms.get(guildId);
    if (!room || guildId === null) return;
    room.clients.delete(client);
    if (room.clients.size > 0) return;
    this.stopTimers(room);
    this.rooms.delete(guildId);
    // Nobody shows the server any more: the next state starts the count of snapshots afresh.
    this.newestPlayer.delete(guildId);
  }

  private stopTimers(room: Room): void {
    if (room.queueTimer) clearTimeout(room.queueTimer);
    if (room.listenersTimer) clearTimeout(room.listenersTimer);
    room.queueTimer = null;
    room.listenersTimer = null;
    if (room.votesTimer) clearTimeout(room.votesTimer);
    room.votesTimer = null;
  }

  // This server's queue as it is now, read again only when it has changed since. Made in the server's turn of the
  // outbox, so two are never read at once. The first read of a room is what its first connection is sent in its
  // state, so the room's next queue message is worked out from it.
  private async queueRead(guildId: string, room: Room): Promise<QueueRead> {
    const kept = room.latest;
    if (kept && kept.version === this.options.queueVersion(guildId)) return kept;
    const { actions, presenter } = this.options;
    const shown = await presenter.queue(await actions.queue(reader(guildId)));
    const read: QueueRead = { version: shown.version, shown, start: null, guestStart: null };
    room.latest = read;
    room.sent ??= read;
    return read;
  }

  // The start of every message with a read's queue whole, made the first time one is needed; a guest's (`guest`) is
  // the same queue with who added each track by name only (see forGuest).
  private startOf(guildId: string, read: QueueRead, guest: boolean): QueueStart {
    const made = (shown: Shown): QueueStart => ({
      version: read.version,
      bytes: Buffer.from(`{"v":${EVENTS_VERSION},"guild":${JSON.stringify(guildId)},"queue":${JSON.stringify(shown)}`),
      compressed: null,
    });
    if (guest) {
      read.guestStart ??= made(queueForGuest(read.shown));
      return read.guestStart;
    }
    read.start ??= made(read.shown);
    return read.start;
  }

  private compressedStart(start: QueueStart): Start {
    start.compressed ??= compressStart(start.bytes);
    return start.compressed;
  }

  // Sends a server's queue soon: at once if none went lately, otherwise when QUEUE_EVERY_MS has passed since the last,
  // carrying every change made meanwhile. "At once" is the next turn of the event loop, so changes made together (a
  // track put back and the next one taken out) are one message.
  private queueSoon(guildId: string, room: Room): void {
    if (room.queueTimer) return;
    const wait = Math.max(0, room.queueSentAt + this.queueEveryMs - steadyNow());
    room.queueTimer = setTimeout(() => {
      room.queueTimer = null;
      room.queueSentAt = steadyNow();
      // Made and sent in its turn; a failure is the timer's, as it was when this ran in it.
      void this.post(guildId, async () => {
        // The room may have closed meanwhile (its last connection left); then this is the old room, and nobody needs
        // it.
        if (this.rooms.get(guildId) !== room) return;
        const read = await this.queueRead(guildId, room);
        // What its connections were last sent, which a patch starts from; this read is that from now on.
        const base = room.sent;
        room.sent = read;
        // The patch from it, worked out only when a connection that takes patches holds that version (null: sent
        // whole, a shuffle or a clear).
        const patch =
          base !== null &&
          base.version < read.version &&
          [...room.clients].some((client) => client.patches && client.queueVersion === base.version)
            ? queuePatch(base.shown, read.shown)
            : null;
        // Each kind of message made once, the first time a connection needs it: the whole queue (the members' form and
        // the guests'), and the patch (the same two forms).
        const ending = Buffer.from(',"type":"queue"}');
        const wholeOf = (made: QueueStart) =>
          outgoing(
            made.bytes.length + ending.length,
            () => Buffer.concat([made.bytes, ending]),
            () => gzipJoined(this.compressedStart(made), ending),
          );
        const patchOf = (changes: QueuePatch<Shown['items'][number]>) => {
          const bytes = json({ type: 'queue-patch', guild: guildId, ...changes });
          return outgoing(
            bytes.length,
            () => bytes,
            () => gzip(bytes),
          );
        };
        const frames = new Map<string, (client: Client) => Frame>();
        const frameFor = (client: Client): Frame => {
          const guest = isGuest(client);
          // A patch to a connection that takes them and holds the version it is from; the whole queue to the others.
          const patched = patch !== null && client.patches && client.queueVersion === base?.version;
          const key = `${patched ? 'patch' : 'whole'} ${guest ? 'guest' : 'member'}`;
          let frame = frames.get(key);
          if (!frame) {
            frame =
              patch !== null && patched
                ? patchOf(guest ? patchForGuest(patch) : patch)
                : wholeOf(this.startOf(guildId, read, guest));
            frames.set(key, frame);
          }
          return frame(client);
        };
        for (const client of room.clients) {
          // A state sent since (a subscribe) had this queue already.
          if (client.queueVersion >= read.version) continue;
          const frame = frameFor(client);
          client.queueVersion = read.version;
          this.write(client, frame);
        }
      }).catch((error: unknown) => this.unsent(error, 'queue', guildId, true, () => this.queueAgain(guildId)));
    }, wait);
    room.queueTimer.unref();
  }

  // Sends a server's queue again (the database answered again), to its panels as they are now.
  private queueAgain(guildId: string): void {
    const room = this.rooms.get(guildId);
    if (room) this.queueSoon(guildId, room);
  }

  // Who listens in a server: worked out when it changed, not for every message. In a split jukecord the other edges'
  // browsers count too, and their people are named after this hub's own.
  private listenersOf(room: Room, guildId: string): Listeners {
    if (room.listeners) return room.listeners;
    const people = new Map<string, Listener>();
    let count = 0;
    for (const client of room.clients) {
      if (!client.listening) continue;
      count += 1;
      // The first twenty people are named; everyone counts.
      if (people.size < LISTENERS_NAMED) people.set(client.person, client.who);
    }
    const elsewhere = this.options.elsewhere;
    if (elsewhere) {
      count += elsewhere.count(guildId);
      for (const entry of elsewhere.shown(guildId)) {
        if (people.size >= LISTENERS_NAMED) break;
        if (!people.has(entry.person)) people.set(entry.person, entry.who);
      }
    }
    room.listeners = { people: [...people.values()], count };
    return room.listeners;
  }

  // Someone started or stopped listening in a server: its panels hear about it, at most once a second, and the rest of
  // jukecord at once (whether a server is heard anywhere, see app/rest.ts), the last listener leaving included.
  private listenersChanged(guildId: string): void {
    // Who listens changed, also when the last panel of the server has just gone: an open vote to skip counts again.
    this.options.bus.emit('people', { guildId });
    const room = this.rooms.get(guildId);
    let count = 0;
    for (const client of room?.clients ?? []) if (client.listening) count += 1;
    // Worked out anew from now on, before the bus is told: those who hear it read the count back (app/rest.ts), and
    // got the one from before the change (a server played to nobody until its next change).
    if (room) room.listeners = null;
    this.options.bus.emit('listeners', { guildId, count });
    if (room) this.listenersSoon(guildId, room);
  }

  // Sends a server's listeners soon: at once if none went lately, otherwise when LISTENERS_EVERY_MS has passed since
  // the last, with who listens then.
  private listenersSoon(guildId: string, room: Room): void {
    if (room.listenersTimer) return;
    const wait = Math.max(0, room.listenersSentAt + this.listenersEveryMs - steadyNow());
    room.listenersTimer = setTimeout(() => {
      room.listenersTimer = null;
      room.listenersSentAt = steadyNow();
      // In its turn, after a state being made (which counts the listeners as they are then).
      void this.post(guildId, () => {
        if (this.rooms.get(guildId) !== room) return;
        const listeners = this.listenersOf(room, guildId);
        const bytes = json({ type: 'listeners', guild: guildId, listeners });
        const frame = outgoing(
          bytes.length,
          () => bytes,
          () => gzip(bytes),
        );
        // A guest hears how many listen, not who.
        const guestBytes = json({ type: 'listeners', guild: guildId, listeners: guestListeners(listeners) });
        const guestFrame = outgoing(
          guestBytes.length,
          () => guestBytes,
          () => gzip(guestBytes),
        );
        this.broadcast(room, (client) => (isGuest(client) ? guestFrame : frame)(client));
      }).catch(throwFromTimer);
    }, wait);
    room.listenersTimer.unref();
  }

  // Sends a server's votes to skip soon: at once if none went lately, otherwise when QUEUE_EVERY_MS has passed since
  // the last, with the view as it is then. The view is made once for every panel of the server, in two forms: for the
  // panels of the people who voted (their Skip says "voted") and for everyone else, so no panel learns who voted.
  private votesSoon(guildId: string, room: Room): void {
    if (room.votesTimer) return;
    const wait = Math.max(0, room.votesSentAt + this.queueEveryMs - steadyNow());
    room.votesTimer = setTimeout(() => {
      room.votesTimer = null;
      room.votesSentAt = steadyNow();
      void this.post(guildId, () => this.sendVotes(guildId, room)).catch((error: unknown) =>
        this.unsent(error, 'votes', guildId, true, () => {
          // Sent again once the database answers, to the panels as they are then.
          const now = this.rooms.get(guildId);
          if (now) this.votesSoon(guildId, now);
        }),
      );
    }, wait);
    room.votesTimer.unref();
  }

  // The votes message of a server, made once for every panel in it (see votesSoon), in the server's turn.
  private async sendVotes(guildId: string, room: Room): Promise<void> {
    // The room may have closed meanwhile; then nobody needs it.
    if (this.rooms.get(guildId) !== room) return;
    const { actions } = this.options;
    // Made for no one in particular (voted: false), and the people whose votes count, once for the whole room.
    const view = await actions.skipVotes(reader(guildId));
    const voters = await actions.skipVoters(guildId);
    const form = (voted: boolean) => {
      const bytes = json({ type: 'votes', guild: guildId, votes: { ...view, voted } });
      return outgoing(
        bytes.length,
        () => bytes,
        () => gzip(bytes),
      );
    };
    const others = form(false);
    // The voters' form only when someone voted; each form is packed at most once, whoever needs it first.
    const theirs = voters.size > 0 ? form(true) : others;
    this.broadcast(room, (client) => (voters.has(client.person) ? theirs : others)(client));
  }

  // Sends one message, made once, to every connection showing a server.
  private broadcast(room: Room, frame: (client: Client) => Frame): void {
    for (const client of room.clients) this.write(client, frame(client));
  }

  // Sends a message of one connection's own.
  private send(client: Client, message: Record<string, unknown>): void {
    const bytes = json(message);
    this.write(
      client,
      outgoing(
        bytes.length,
        () => bytes,
        () => gzip(bytes),
      )(client),
    );
  }

  // Writes to one connection, cutting off one that has fallen too far behind.
  private write(client: Client, frame: Frame): void {
    if (client.socket.readyState !== client.socket.OPEN) return;
    if (client.socket.bufferedAmount > MAX_BUFFERED) {
      this.options.log.info('closed a panel connection that could not keep up');
      client.socket.terminate();
      this.drop(client);
      return;
    }
    // The same bytes go to every connection (a Buffer is not copied per socket); nothing is compressed here.
    client.socket.send(frame.data, { binary: frame.binary, compress: false });
    this.sent.messages.inc(frame.binary ? BINARY_FRAME : TEXT_FRAME);
    this.sent.bytes.inc(undefined, frame.data.length);
  }

  // Pings every connection and closes the ones that did not answer the last ping. The login behind each connection is
  // checked again too: a logout, an expired session, a revoked token or a person who left the server ends it.
  private beat(): void {
    for (const client of this.clients) {
      if (!client.alive) {
        client.socket.terminate();
        this.drop(client);
        continue;
      }
      // Read from the database, which answers a moment later (see loginEnded).
      void this.loginEnded(client);
      if (client.guild) {
        const guild = client.guild;
        // Membership answers are kept for a minute (Access), so this costs Discord at most one question a minute.
        this.options.access.context(client.principal, guild).catch((error: unknown) => {
          // Discord not answering (unavailable) is no reason to end anything; only a clear "not any more" is.
          const gone = error instanceof ActionError && (error.code === 'forbidden' || error.code === 'not-found');
          if (!gone || client.guild !== guild) return;
          client.socket.close(4410, 'no longer allowed in that server');
          this.drop(client);
        });
      }
      client.alive = false;
      client.socket.ping();
    }
  }

  // Ends a connection whose login has ended (logged out, expired, revoked, a guest's link gone). If the database cannot
  // say this once, the connection stays and the next beat asks again.
  private async loginEnded(client: Client): Promise<void> {
    let valid = true;
    try {
      valid = (await this.options.stillValid?.(client.caller)) ?? true;
    } catch (error) {
      this.options.log.debug('could not check a login', { error });
    }
    // Still good, or gone meanwhile by itself.
    if (valid || !this.clients.has(client)) return;
    client.socket.close(4401, 'the login has ended');
    this.drop(client);
  }

  // Forgets a connection; a listener leaving is announced to the others.
  private drop(client: Client): void {
    if (!this.clients.delete(client)) return;
    // Its places in the caps are free again.
    for (const [counts, key] of [
      [this.perLogin, client.login],
      [this.perAddress, client.address],
    ] as const) {
      if (key === null) continue;
      const left = (counts.get(key) ?? 1) - 1;
      if (left > 0) counts.set(key, left);
      else counts.delete(key);
    }
    const guildId = client.guild;
    this.leaveRoom(client);
    if (client.listening && guildId) this.listenersChanged(guildId);
  }
}

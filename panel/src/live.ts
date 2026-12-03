/**
 * The live connection: a WebSocket to /api/v1/events that delivers every change of the server shown, and the clock
 * exchange that lets this browser play the same second as the voice channel.
 *
 * A browser that can decompress gzip (it has DecompressionStream) says so with `gzip=1`, and jukecord then sends big
 * messages (a long queue) as gzip binary frames, made once for every panel. Unpacking one takes a moment and happens
 * off the page's thread, so messages are handled strictly one after another in the order they arrived: a small one
 * that came after a big one waits for it.
 *
 * A connection can be gone without either end being told (a laptop taken to another network, a router restarted): the
 * browser keeps it open for minutes, and the panel went on saying "Playing" over music long over. So each ping is waited
 * for, and a connection that says nothing for that long is given up and made again.
 *
 * It reconnects by itself (about 1 s, then doubling up to about 10 s, each wait spread at random) and subscribes again
 * after each reconnect, so a laptop waking up or jukecord restarting needs nothing from the person. When jukecord asks
 * to be tried again later (1013: it has as many connections as it allows), it says why and waits longer (15 to 30 s
 * at first, past the fifteen seconds jukecord gives silent tabs to answer before it frees their places). A jukecord
 * that has just started may not know its Discord servers yet and answers "unavailable"; the subscription is then asked
 * again the same way, and the connection counts as open only once the server's state has arrived. The server's clock is
 * the one that counts: the difference to this browser's clock is measured with pings and the fastest round trip of the
 * last few wins, because a slow answer says more about the network than about the clocks.
 */

// How often the connection is asked whether it is there, and how long it has to say anything at all: long enough for a
// long queue to come down a slow phone's line in front of the answer.
const PING_MS = 15_000;
const ANSWER_MS = 20_000;

/** The protocol version this panel understands (src/web/events.ts). */
const PROTOCOL = 1;

// 'refused': jukecord turned this page's connection away for good (its address is not the panel's); no retry.
export type LiveStatus = 'connecting' | 'open' | 'closed' | 'refused';

export interface LiveHandlers {
  message(message: Record<string, unknown>): void;
  status(status: LiveStatus): void;
  /** The server speaks a newer protocol: the panel must reload to understand it. */
  outdated(): void;
  /** The server ended the connection for good: 4401 the login is gone, 4403 this page's address is refused, 4410 the
   * server shown may not be opened any more; with the server's reason (a login whose way in is off says so). */
  ended(code: number, reason: string): void;
  /** The server asked to be tried again later (1013), saying why (too many connections, too many failed logins; ''
   * when it gave no reason); called once per run of such refusals, and with null once a connection is taken again. */
  waiting(reason: string | null): void;
}

export class Live {
  private socket: WebSocket | null = null;
  private guild: string | null = null;
  private listeningOn = false;
  private retry = 1000;
  private retryTimer = 0;
  // Whether the last close was a 1013 ("try again later"), so the reason is said once, not at every refusal.
  private told = false;
  private pingTimer = 0;
  // The wait for a word from jukecord after a ping (0: none), and when it ends by this browser's steady clock.
  private answerTimer = 0;
  private answerBy = 0;
  private closedByUs = false;
  // Whether the server shown has sent its state on this socket, and the wait before asking again when it was not ready.
  private subscribed = false;
  private resubscribe = 1000;
  // Whether the whole state was asked for again (a queue patch that did not follow the queue held) and has not come
  // yet: asked once, however many patches come meanwhile, so a gap is not a run of subscribes.
  private askedAgain = false;
  private resubscribeTimer = 0;
  // Clock samples: offset (server minus this browser) and the round trip it was measured over.
  private samples: { offset: number; rtt: number }[] = [];
  // The messages being handled, one after another (unpacking a gzip one is asynchronous).
  private inbox: Promise<void> = Promise.resolve();
  /** Milliseconds to add to this browser's clock to get the server's. */
  offset = 0;
  private readonly handlers: LiveHandlers;

  constructor(handlers: LiveHandlers) {
    this.handlers = handlers;
  }

  /** The server's time now, in milliseconds since the epoch. */
  now(): number {
    return Date.now() + this.offset;
  }

  /** Connects (once) and shows a server. */
  show(guild: string): void {
    this.guild = guild;
    this.subscribed = false;
    // The subscribe below asks for this server's whole state: nothing asked again for the one before stays waiting.
    this.askedAgain = false;
    this.resubscribe = 1000;
    window.clearTimeout(this.resubscribeTimer);
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.handlers.status('connecting');
      this.send({ type: 'subscribe', guild });
    } else if (this.socket?.readyState !== WebSocket.CONNECTING) {
      // No socket, or one waiting to retry: connect now (connect() cancels the retry, so no second socket opens), and
      // a person choosing a server starts the waits between retries from the shortest again.
      this.retry = 1000;
      this.connect();
    }
    // A socket still connecting subscribes to the server chosen meanwhile as soon as it opens (onopen).
  }

  /**
   * Asks for the whole state of the server shown again: a queue patch that did not follow the queue held (a gap)
   * leaves the queue to be had whole.
   */
  again(): void {
    if (!this.guild || this.askedAgain) return;
    this.askedAgain = true;
    this.send({ type: 'subscribe', guild: this.guild });
  }

  /** Tells the others whether this browser plays along. */
  listening(on: boolean): void {
    this.listeningOn = on;
    this.send({ type: 'listening', on });
  }

  /** Closes for good (logging out). */
  close(): void {
    this.closedByUs = true;
    window.clearTimeout(this.retryTimer);
    window.clearTimeout(this.resubscribeTimer);
    window.clearInterval(this.pingTimer);
    this.heard();
    this.socket?.close();
    this.socket = null;
  }

  /** Asks whether the connection is still there: as the page comes back into view, or the network returns. */
  check(): void {
    this.ping();
  }

  private connect(): void {
    window.clearTimeout(this.retryTimer);
    this.subscribed = false;
    // A new connection subscribes afresh: whatever was asked again on the old one is asked by that.
    this.askedAgain = false;
    this.handlers.status('connecting');
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    const params = new URLSearchParams();
    if (this.guild) params.set('guild', this.guild);
    // Only a browser that can unpack gzip asks for it; any other gets every message as text.
    if (typeof DecompressionStream !== 'undefined') params.set('gzip', '1');
    // The queue's changes as patches (queue-patch.ts applies them): the whole queue comes in the state alone.
    params.set('patches', '1');
    // toString(), not .size: Safari before 17 has DecompressionStream but not URLSearchParams.size.
    const query = params.toString() ? `?${params.toString()}` : '';
    const socket = new WebSocket(`${scheme}://${location.host}/api/v1/events${query}`);
    // Binary frames (gzip) arrive as bytes to unpack, not as a Blob.
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    socket.onopen = () => {
      // The wait between tries is not made short again here but at jukecord's hello (see handle): a connection that
      // jukecord turns away (1013) opens first too.
      // The server in the address may not be the one shown any more: it changed while the socket was connecting.
      const asked = new URL(socket.url).searchParams.get('guild');
      if (this.guild && this.guild !== asked) this.send({ type: 'subscribe', guild: this.guild });
      // With no server to show there is no state to wait for.
      if (!this.guild) this.handlers.status('open');
      if (this.listeningOn) this.send({ type: 'listening', on: true });
      // Three quick pings for a first estimate, then one at a time: to follow drift, and to see that it is there.
      this.samples = [];
      for (const delay of [0, 400, 800]) window.setTimeout(() => this.ping(), delay);
      window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => this.ping(), PING_MS);
    };
    socket.onmessage = (event) => {
      // When it arrived, for the clock: a pong waiting behind a big message must not count the wait as network time.
      const arrived = Date.now();
      // Anything that comes says the connection is there.
      if (this.socket === socket) this.heard();
      const data = event.data as string | ArrayBuffer;
      this.inbox = this.inbox.then(async () => {
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(typeof data === 'string' ? data : await unpack(data)) as Record<string, unknown>;
        } catch {
          // A message that cannot be read is skipped; the next one is handled as usual.
          return;
        }
        // A message of a socket replaced meanwhile says nothing about the new one.
        if (this.socket !== socket) return;
        try {
          this.handle(message, arrived);
        } catch (error) {
          // A mistake in handling one is still reported as an uncaught error, without stopping the ones after it.
          window.setTimeout(() => {
            throw error;
          });
        }
      });
    };
    socket.onclose = (event) => this.lost(socket, event.code, event.reason);
  }

  // The connection is over: closed by jukecord or the network, or given up here (see wait).
  private lost(socket: WebSocket, code: number, reason: string): void {
    // A socket replaced by a newer one says nothing about the connection any more, and the timers are the new one's.
    if (this.socket !== socket) return;
    window.clearInterval(this.pingTimer);
    window.clearTimeout(this.resubscribeTimer);
    this.heard();
    this.socket = null;
    if (this.closedByUs) return;
    this.handlers.status('closed');
    // 4401 (the login is gone), 4403 (this page's address is refused) and 4410 (the server shown is closed to this
    // login now): retrying would not help.
    if (code === 4401 || code === 4403 || code === 4410) {
      this.handlers.ended(code, reason);
      return;
    }
    // 1013: jukecord is full (as many live connections as it allows, in all, from this login or from this address)
    // or this address failed to log in too often. The panel says why, once, and waits longer than after a drop (15 s,
    // doubling up to a minute) so that refused panels do not knock again all together.
    const later = code === 1013;
    if (later) {
      // The reason as jukecord gave it (the panel says it in the person's language), or '' for none.
      if (!this.told) this.handlers.waiting(reason);
      this.told = true;
      this.retry = Math.max(this.retry, 15_000);
    }
    // Each panel waits a different share of the delay (half to one and a half times it): after a restart of jukecord
    // a crowd of panels comes back spread over the seconds, not all in the same instant. Turned away, one to two
    // times it: jukecord frees the places of tabs that went away by asking them whether they are there and closing
    // the ones silent after fifteen seconds (src/web/events.ts), and a knock before that found no room again.
    const share = later ? 1 + Math.random() : 0.5 + Math.random();
    this.retryTimer = window.setTimeout(() => this.connect(), this.retry * share);
    this.retry = Math.min(later ? 60_000 : 10_000, this.retry * 2);
  }

  // One message, in its turn.
  private handle(message: Record<string, unknown>, arrived: number): void {
    if (typeof message.v === 'number' && message.v > PROTOCOL) {
      this.handlers.outdated();
      return;
    }
    if (message.type === 'hello') {
      // jukecord took the connection: the next drop waits the shortest time again, and a refusal said is over.
      this.retry = 1000;
      if (this.told) this.handlers.waiting(null);
      this.told = false;
    }
    if (message.type === 'pong') this.pong(message, arrived);
    else if (message.type === 'hello' && typeof message.serverTime === 'number' && this.samples.length === 0) {
      // A first rough difference until the pings come back.
      this.offset = message.serverTime - arrived;
    } else if (message.type === 'state' && message.guild === this.guild) {
      // Only the state of the server shown counts: one for a server left behind can still be on its way.
      this.subscribed = true;
      this.askedAgain = false;
      this.resubscribe = 1000;
      this.handlers.status('open');
    } else if (message.type === 'error' && this.askedAgain) {
      // The state asked for again was refused: the next gap asks again.
      this.askedAgain = false;
    }
    if (message.type === 'error' && !this.subscribed && this.guild) {
      if (message.code === 'unavailable') {
        // Just started and not connected to Discord yet: asked again shortly, without a message each time.
        const guild = this.guild;
        window.clearTimeout(this.resubscribeTimer);
        this.resubscribeTimer = window.setTimeout(() => {
          if (this.guild === guild && !this.subscribed) this.send({ type: 'subscribe', guild });
        }, this.resubscribe);
        this.resubscribe = Math.min(10_000, this.resubscribe * 2);
        return;
      }
      // Refused for good (the server cannot be opened): the connection itself works, the panel says why.
      this.handlers.status('open');
    }
    this.handlers.message(message);
  }

  private ping(): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.send({ type: 'ping', t: Date.now() });
    // One wait at a time, from the first ping not answered.
    if (!this.answerTimer) this.wait();
  }

  // Waits for a word from jukecord, and gives the connection up when none comes.
  private wait(): void {
    this.answerBy = performance.now() + ANSWER_MS;
    this.answerTimer = window.setTimeout(() => {
      this.answerTimer = 0;
      const socket = this.socket;
      if (!socket) return;
      // Far past its time: the page itself slept (a laptop's lid, a phone's tab in the background), and the answer may
      // be here already, not handed over yet. It is asked again rather than given up.
      if (performance.now() > this.answerBy + 5000) {
        this.ping();
        return;
      }
      // Closing it waits for the other end's word too, which is what does not come: it is over here as of now.
      socket.close();
      this.lost(socket, 1006, '');
    }, ANSWER_MS);
  }

  // A word came, or there is nothing to wait for any more.
  private heard(): void {
    window.clearTimeout(this.answerTimer);
    this.answerTimer = 0;
  }

  private pong(message: Record<string, unknown>, arrived: number): void {
    if (typeof message.t !== 'number' || typeof message.serverTime !== 'number') return;
    const rtt = arrived - message.t;
    // The server read its clock about halfway through the round trip.
    this.samples.push({ offset: message.serverTime - (message.t + arrived) / 2, rtt });
    this.samples = this.samples.slice(-8);
    const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    this.offset = best.offset;
  }

  private send(message: Record<string, unknown>): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }
}

// A gzip message as text, unpacked by the browser itself.
async function unpack(bytes: ArrayBuffer): Promise<string> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

/**
 * A running jukecord's holds on its database.
 *
 * The running hold, which `jukecord db copy` respects. A copy into a database a running jukecord uses emptied it under
 * that jukecord (--replace), or filled it under it; it is refused now, with the database named. Every service of a
 * split holds it at once (a core and its edges share one database); a copy takes it alone, and a service that starts
 * while a copy holds it waits for the copy to end.
 *
 * The acting hold, which one jukecord at a time has: the one that plays, restores the players from the database and
 * writes their state, the queues and the history (one process, or a split's core; an edge never acts). Two jukecords
 * on one database (a second checkout or bundle started with the same address, an old container left running beside a
 * new one) both played, each writing over the other's state, without a word. A second one process run by hand is
 * refused at its start; one a supervisor runs (a container's restart policy, a pod, a service manager, the launcher),
 * which would only start it again and again, waits, as a second core does (src/main.ts says so on its port meanwhile).
 * A copy is refused while a jukecord acts there too.
 *
 * - PostgreSQL: advisory locks of the session, on connections of their own kept for as long as the service runs: the
 *   running one shared by the services and taken alone by a copy, the acting one alone. Per schema, since a schema is
 *   a jukecord of its own.
 * - MySQL and MariaDB: named locks, which have no shared kind: each service takes the first free one of HOLDERS names
 *   of its database, a copy takes them all, and the acting jukecord a name of its own.
 * - SQLite: locks of the operating system's on a file beside the database (<file>.lock, empty), which SQLite takes for
 *   it: each service holds a read of it open (a shared lock), the acting one a write begun (SQLite's reserved lock,
 *   which one connection at a time may have, reads beside it), and a copy an exclusive write. The system lets a
 *   process's locks go when it ends, a crash included, so no mark is ever left behind to clear.
 *
 * The database a lock is of is the one the hold's own connection is told it reaches (store/identity.ts): the schema
 * PostgreSQL says is in use, the database MySQL says, the SQLite file's real path. Keyed by the address as written,
 * `.../jk` and `.../jk?schema=public` were two databases to the holds and one to everything else: two jukecords acted
 * on one schema, and a copy got in beside one.
 *
 * A hold whose connection is lost (the database restarted, the connection cut) is taken again at once, and again every
 * second while it cannot be, said in the log; one found taken meanwhile is said to the service, which stops. The acting
 * hold is checked every second on its connection, its lock still on that connection's own session of the server's,
 * and whoever writes what only the jukecord that acts writes asks it first (core/fence.ts, sure): a lock found there
 * within the last three seconds, by the steady clock, lets it write; a hold lost, being taken again, or not found
 * lately (a process frozen, a connection gone silent) does not, until it is found again. A jukecord went on writing
 * through the time its hold took to come back (up to half a minute), and one waiting to act that took the database
 * meanwhile acted beside it. A lock found on another session is lost too, and said: a pooler that hands each
 * transaction to a session of its own holds it for nobody (jukecord needs session pooling, or none).
 *
 * The kept connections say something every few seconds (the acting one every second), so a server's idle timeout
 * never closes them; and each has the server end it once it has heard nothing on it for a minute, or sooner where the
 * server's own limit is shorter (never later), so a jukecord that vanished without closing it (its machine gone, the
 * network cut, its process frozen) lets the next one act, and a copy in, within that time, where the server would keep
 * it for hours. The limit is set on the session that took the lock and nowhere else: through a pooler, a setting made
 * on a connection is kept by whichever session ran it.
 *
 * A connection can be cut on this jukecord's side alone (a proxy, a load balancer or a NAT that forgot the flow): the
 * server keeps the session, and its lock, until that limit is over. Each hold remembers which session of the server's
 * took its lock (PostgreSQL's backend and when it started, MySQL's connection id and when the server started, as ids
 * are given again after a restart), so the acting hold, finding its lock held as it takes it again, asks who holds it:
 * its own earlier session is ended (it is this jukecord's, cut on the way) and the lock taken again, where the jukecord
 * took it for another and stopped. The session is written in the data folder too, so a start that finds its own earlier
 * session holding the lock (a restart within that time) waits for the server to end it, saying so, rather than refuse
 * to start as if another jukecord acted there.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Logger } from '../log.ts';
import { type DatabaseAddress, describeAddress, realFile, type ServerAddress } from './address.ts';
import { identityFrom, MYSQL_IDENTITY, POSTGRES_IDENTITY, type ServerIdentity } from './identity.ts';
import { mysqlConnection } from './mysql.ts';
import { ConnectionError, connectionFailure, pause, tlsOptions } from './network.ts';
import { StoreError } from './sql.ts';

/** A hold on a database, given back by release (or by the process ending, whichever comes first). */
export interface DatabaseHold {
  /**
   * Whether it is had for sure now: a server's lock found on its own session within the last few seconds, by the
   * steady clock; a SQLite file's lock held by this process. Asked before every write only the jukecord that acts
   * makes (core/fence.ts).
   */
  sure(): boolean;
  release(): Promise<void>;
}

/** How many services of one database may hold it at once on MySQL or MariaDB, whose named locks have no shared kind. */
export const HOLDERS = 64;

// How often a service waiting for a copy into its database tries the hold again, and how often a lost hold is taken
// again once more (it is taken again at once first): every second, the time a jukecord waiting to act takes to try.
const WAIT_MS = 1000;
const AGAIN_MS = 1000;
// How often the running hold's connection says something at most, and how often the acting hold's lock is checked on
// its session; how long one check is trusted (three missed in a row: the hold is not sure until the next answers);
// and how long a check may go unanswered before its connection is taken for gone (it said nothing, and the system
// would say so only once its own keepalive gives up, minutes later).
const KEEP_ALIVE_MS = 15_000;
const CHECK_EVERY_MS = 1000;
const SURE_FOR_MS = 3000;
const ANSWER_WAIT_MS = 10_000;
// The same for a copy's hold: a server busy with the copy's own rows may answer late, and a hold given up ends the copy.
const COPY_ANSWER_WAIT_MS = 60_000;
// How long the server waits for a word on a hold's connection before it ends it (and the hold with it), unless its
// own limit is shorter: well past a few missed words, and past nothing a running jukecord does, whose main thread a
// watchdog ends after half a minute of silence.
const SILENT_FOR_S = 60;
// How long the acting lock is tried again once this jukecord's own earlier session was ended (the server lets the lock
// go as that session ends, a moment later), and how long a start waits past the idle limit for it.
const RECLAIM_MS = 5000;
const OWN_WAIT_MARGIN_MS = 15_000;
// How many more times a start tries a lock that was held when it tried and nobody's when it asked who holds it, and how
// long it waits in between. A few: a server that does not say who holds a lock must not keep the start from its answer.
const FREED_TRIES = 5;
const FREED_PAUSE_MS = 200;

/** The file in the data folder that says which session of the server's holds this jukecord's acting hold. */
export const ACTING_RECORD = 'acting.json';

/**
 * The file beside a SQLite database whose locks are the holds (see the module comment), beside the file it really is:
 * a link to the database and the database itself meet at one lock file.
 */
export function lockFileOf(file: string): string {
  return `${realFile(file)}.lock`;
}

// The key a PostgreSQL advisory lock of a hold is asked by, for the schema its connection's server says it uses (see
// store/identity.ts). PostgreSQL's default schema, public, keys as an address that names no schema always keyed its
// locks: a jukecord that keyed them by the address as written (0.6.0) and runs beside this one is kept out all the same.
function postgresKey(hold: 'running' | 'acting', schema: string): string {
  return `jukecord:${hold}:${schema === 'public' ? '' : schema}`;
}

// The names of a MySQL or MariaDB database's holds, for the database its connection's server says: the running hold's
// first `holders` ones and the acting one's. A named lock is the whole server's: the database's name is in each, hashed
// to fit 64 characters.
function mysqlNames(database: string, holders = HOLDERS): { readonly running: string[]; readonly acting: string } {
  const hash = createHash('sha256').update(database).digest('hex').slice(0, 24);
  return {
    running: Array.from({ length: holders }, (_, index) => `jukecord.run.${hash}.${index}`),
    acting: `jukecord.act.${hash}`,
  };
}

/**
 * The locks of a server's database the holds are, by kind (see the module comment), for the database its server says
 * the address reaches (asked on a connection of its own): PostgreSQL's advisory lock keys (hashed as the holds hash
 * them), or MySQL's lock names, the running hold's HOLDERS ones and the acting one's.
 */
export async function holdLocks(
  address: ServerAddress,
): Promise<{ readonly running: readonly string[]; readonly acting: string }> {
  return address.kind === 'postgres' ? postgresKind(address).locks() : mysqlKind(address).locks();
}

// What a copy into a held database is told: which database, and what to do.
function held(address: DatabaseAddress): StoreError {
  return new StoreError(`a running jukecord uses ${describeAddress(address)}: stop it before copying into it`);
}

/**
 * Another jukecord acts on the database (it holds the acting hold): a second one process run by hand is refused with
 * it, in words that name the database and say what to do. A SQLite file is one process's; a server's database also
 * takes the edges of a split beside the jukecord that acts.
 */
export class ActingElsewhere extends Error {
  override name = 'ActingElsewhere';
  constructor(address: DatabaseAddress) {
    super(
      `another jukecord acts on ${describeAddress(address)}: stop it, or ${
        address.kind === 'sqlite'
          ? 'give this one a database of its own (JUKECORD_DATABASE_URL)'
          : 'run this one as an edge of a split beside it (JUKECORD_ROLE=edge)'
      }`,
    );
  }
}

// A session of the server's, as it tells them apart: PostgreSQL's backend by its process number and when it started
// (a number is given again once its backend ended), MySQL's and MariaDB's connection by its id and when the server
// started (the ids are counted from the start again after a restart, and another's session had this one's id).
interface Session {
  readonly id: number;
  readonly since: string | null;
}

// Whether two sessions are one.
function sameSession(a: Session | null, b: Session | null): boolean {
  return a !== null && b !== null && a.id === b.id && a.since === b.since;
}

// One try at a lock: it was had (and is kept until `release`, on the session named, where the server has sessions,
// of the database the server named), or someone else holds it (null). `confirmed` says when the lock was last found
// on its session, by the steady clock (null: a lock nothing takes away while this process lives, SQLite's), and
// `alive` whether its connection is still there (one lost as it was being had is no hold).
type Try = {
  readonly release: () => Promise<void>;
  readonly session: Session | null;
  readonly database: string | null;
  readonly confirmed: () => number | null;
  readonly alive: () => boolean;
} | null;

// How a hold lost its lock: its connection went (closed, failed, or silent past ANSWER_WAIT_MS), or the lock was
// found on another session than its connection's own (a pooler between them).
type Loss = 'gone' | 'strayed';

// How a kept hold's connection is watched: what hears that it was lost, how long the server waits for a word on it
// before it ends it (in seconds, unless the server's own limit is shorter), and how often its lock is checked at most
// (the acting hold's, every second; the running one's, as often as it must say something).
interface Watch {
  readonly lost: (how: Loss) => void;
  readonly silentForS: number;
  readonly checkEveryMs?: number;
}

// Who holds the acting lock now, as a question to the server answers it: the session (null: none, or not told), and
// the database the server says the question was asked of.
interface Holder {
  readonly session: Session | null;
  readonly database: string;
}

// A database's holds, by its kind, each tried once.
interface Kind {
  // A service's share of the running hold, or null while a copy holds it alone (or, on MySQL, every name is held).
  share(watch: Watch): Promise<Try>;
  // The acting hold, or null while another jukecord has it.
  act(watch: Watch): Promise<Try>;
  // Both alone, for a copy, or null while a service holds or acts on the database. With `lost`, the connection is kept
  // and watched for as long as the copy takes, and its loss is heard.
  alone(lost?: (how: Loss) => void): Promise<Try>;
  // Who holds the acting hold now (null: not a server, whose sessions a lock could outlive).
  holder(): Promise<Holder | null>;
  // Ends a session of the server's (one of this jukecord's own that was cut on the way); nothing if it is gone.
  end(session: Session): Promise<void>;
  // Why no share of the running hold was free: a copy holds them all, or (MySQL and MariaDB) as many services as there
  // are names.
  full(): Promise<'copy' | 'services'>;
}

// A server's holds, which tests reach from outside too: the locks' keys or names (holdLocks).
interface ServerKind extends Kind {
  locks(): Promise<{ readonly running: readonly string[]; readonly acting: string }>;
}

/** What a kept hold tells the service that holds it while it runs, and how it is kept. */
export interface HoldEvents {
  /**
   * The hold was lost with its connection, and found taken by someone else when it was taken again: a copy into the
   * database (the running hold), or another jukecord acting on it (the acting hold). Said once; the service stops.
   */
  readonly taken?: () => void;
  /**
   * A start begins to wait for the acting hold, or stops waiting (null): another jukecord acts on the database, or this
   * jukecord's own earlier session still holds it. Said again only when the reason changes.
   */
  readonly waiting?: (why: 'another' | 'own' | null) => void;
  /** How long the server waits for a word on the hold's connection before it ends it, in seconds (a minute). */
  readonly silentForS?: number;
  /** How many names of the running hold a service tries on MySQL and MariaDB (HOLDERS). */
  readonly holders?: number;
}

// What came of asking whose a lost hold's lock is (see Kept): this jukecord's own earlier session's, which was ended;
// nobody's any more; or another's.
type Reclaimed = 'ended' | 'free' | 'other';

// What a kept hold says in the log as it is lost, found on another session, held again, and found taken.
interface Words {
  readonly lost: string;
  readonly strayed: string;
  readonly back: string;
  readonly taken: string;
}

// A hold kept for as long as the service runs (see the module comment): taken again when its connection is lost, at
// once and then every second while it cannot be, until it is had again, found taken (told), or given back. With
// `reclaim` (the acting hold), a lock found held as it is taken again is asked who holds it, and the session it was had
// on before, cut on the way and kept by the server, is ended and the lock taken once more.
class Kept implements DatabaseHold {
  private current: Try = null;
  private stopped = false;
  private retrying = false;
  // The session the hold was had on when its connection was lost: this jukecord's own, should the server still keep it.
  private earlier: Session | null = null;
  private readonly take: (lost: (how: Loss) => void) => Promise<Try>;
  private readonly log: Logger;
  private readonly words: Words;
  private readonly events: HoldEvents;
  private readonly reclaim: ((earlier: Session) => Promise<Reclaimed>) | null;
  // Heard with each lock had (written in the data folder, see holdActing), and with null as it is given back.
  private readonly had: (taken: Try) => void;

  constructor(
    take: (lost: (how: Loss) => void) => Promise<Try>,
    log: Logger,
    words: Words,
    events: HoldEvents,
    own: {
      readonly reclaim?: (earlier: Session) => Promise<Reclaimed>;
      readonly had?: (taken: Try) => void;
    } = {},
  ) {
    this.take = take;
    this.log = log;
    this.words = words;
    this.events = events;
    this.reclaim = own.reclaim ?? null;
    this.had = own.had ?? (() => {});
  }

  /** Whether the hold is had for sure now (see DatabaseHold.sure): had, and its lock found on its session lately. */
  sure(): boolean {
    const current = this.current;
    if (current === null || this.stopped || !current.alive()) return false;
    const at = current.confirmed();
    // A lock nothing can take away (SQLite's) needs no checking; a server's, a check within SURE_FOR_MS.
    return at === null || performance.now() - at < SURE_FOR_MS;
  }

  /** Tries it once: had, someone else's (null), or a failure of the database's (thrown). */
  async first(): Promise<Try> {
    const taken = await this.take(this.lost);
    this.current = taken;
    if (taken) this.had(taken);
    return taken;
  }

  /** Tried again in the background: it could not be had at the start (the database did not answer it). */
  later(): void {
    this.again();
  }

  // Heard when the hold's connection went away, or its lock was found elsewhere: said, and taken again (its session
  // remembered, see reclaim). The loss of a connection that is not the hold's now (one being had as it went, below) is
  // the take's own to see.
  readonly lost = (how: Loss): void => {
    if (this.stopped || this.current?.alive()) return;
    this.earlier = this.current?.session ?? this.earlier;
    this.current = null;
    this.log.warn(how === 'strayed' ? this.words.strayed : this.words.lost);
    this.again();
  };

  // Taken again at once, then every second, while the database does not answer it.
  private again(): void {
    if (this.stopped || this.retrying) return;
    this.retrying = true;
    void (async () => {
      let tries = 0;
      while (!this.stopped) {
        if (tries > 0) await pause(AGAIN_MS);
        tries += 1;
        if (this.stopped) break;
        try {
          let taken = await this.take(this.lost);
          // Held: by the session this jukecord had it on, cut on its side alone and kept by the server? That one is
          // ended, and the lock taken again as the server lets it go. One let go since the try (the server ended that
          // session itself just then) is tried again too: it is nobody's, where the service stopped for another jukecord.
          const reclaimed =
            !taken && !this.stopped && this.reclaim && this.earlier ? await this.reclaim(this.earlier) : 'other';
          if (reclaimed === 'ended')
            this.log.warn(
              'the database still kept this jukecord’s hold on a connection cut on the way; that session was ended, and the hold is taken again',
            );
          if (reclaimed !== 'other') {
            const until = Date.now() + RECLAIM_MS;
            while (!taken && !this.stopped && Date.now() < until) {
              await pause(200);
              taken = await this.take(this.lost);
              // Held still: asked whose it is each time, since another may have come in the moment it was nobody's (the
              // server was handing it to one that waited for it). That one is told of now, not once the tries are over.
              if (!taken && this.reclaim && this.earlier && (await this.reclaim(this.earlier)) === 'other') break;
            }
          }
          if (this.stopped) {
            await taken?.release().catch(() => {});
            break;
          }
          // Had, and lost on the way already (the database went again): tried again in a second.
          if (taken && !taken.alive()) continue;
          if (taken) {
            this.current = taken;
            this.earlier = null;
            this.had(taken);
            this.log.info(this.words.back);
            break;
          }
          // Someone else's now: said once, and the service stops (nothing to take back while it holds it).
          this.log.error(this.words.taken);
          this.events.taken?.();
          break;
        } catch {
          // The database does not answer yet: tried again in a second.
        }
      }
      this.retrying = false;
    })();
  }

  async release(): Promise<void> {
    this.stopped = true;
    const holding = this.current;
    this.current = null;
    if (!holding) return;
    await holding.release().catch(() => {});
    // Given back on its connection: no session of this jukecord's holds it any more. One lost, and not had again,
    // stays written down: the server may keep that session for a while, and the next start should know it for its own.
    this.had(null);
  }
}

/**
 * Holds a database for a service that runs on it, until release. A copy into it under way is waited for (said once in
 * the log): the service starts on the database the copy leaves; so is a service of a database whose every share is
 * held by the services already there (MySQL and MariaDB, HOLDERS of them), said as such. A hold that cannot be had at
 * all (the database does not answer it) is tried again in the background, said once; so is one whose connection is
 * lost later.
 */
export async function holdDatabase(
  address: DatabaseAddress,
  log: Logger,
  events: HoldEvents = {},
): Promise<DatabaseHold> {
  const kind = kindOf(address, events.holders);
  const silentForS = events.silentForS ?? SILENT_FOR_S;
  const kept = new Kept((lost) => kind.share({ lost, silentForS }), log, RUNNING, events);
  // What the start waits for, as last said: a copy, or the services that hold every share.
  let waitedFor: 'copy' | 'services' | null = null;
  for (;;) {
    let taken: Try;
    try {
      taken = await kept.first();
    } catch (error) {
      // The database answered the store but not the hold's own connection: started without it, held once it can be.
      log.warn('could not hold the database to keep jukecord db copy out; trying again in the background', {
        reason: error instanceof Error ? error.message : String(error),
      });
      kept.later();
      break;
    }
    if (taken) {
      if (waitedFor === 'copy') log.info('the copy into the database is over; jukecord goes on starting');
      if (waitedFor === 'services') log.info('a service of the database stopped; jukecord goes on starting');
      break;
    }
    // None free: a copy holds them all, or as many services as there are shares (a copy is the answer of a database
    // that cannot say, as it was before shares were counted).
    const why = await kind.full().catch(() => 'copy' as const);
    // Each wait said once, as it begins.
    if (why !== waitedFor) {
      log.warn(
        why === 'copy'
          ? 'jukecord db copy is copying into this database; jukecord waits for it before it starts'
          : `every one of the ${events.holders ?? HOLDERS} services MySQL and MariaDB let hold one database at once runs on this one already; jukecord waits for one of them to stop`,
      );
      waitedFor = why;
    }
    await pause(WAIT_MS);
  }
  return kept;
}

// What the running hold says as it is lost, found on another session, held again, and found taken by a copy.
const RUNNING: Words = {
  lost: 'the hold on the database that keeps jukecord db copy out was lost with its connection; taking it again',
  strayed:
    'the hold on the database that keeps jukecord db copy out is not on its connection’s own session (a pooler between jukecord and the database hands statements to other sessions: jukecord needs session pooling, or none); taking it again',
  back: 'the database is held again for jukecord db copy',
  taken:
    'jukecord db copy took the database while its hold was lost; jukecord stops, and waits for the copy as it starts again',
};

// What the acting hold says as it is lost, found on another session, held again, and found taken by another jukecord.
const ACTING: Words = {
  lost: 'the hold on the database that keeps a second jukecord from acting on it was lost with its connection; nothing is written until it is taken again',
  strayed:
    'the hold on the database that keeps a second jukecord from acting on it is not on its connection’s own session (a pooler between jukecord and the database hands statements to other sessions: jukecord needs session pooling, or none); nothing is written until it is taken again',
  back: 'this jukecord acts on the database alone again',
  taken: 'another jukecord acts on the database: it took it while this one’s hold was lost; this one stops',
};

/**
 * Takes the acting hold of a database (see the module comment), for the jukecord that plays on it, until release.
 * Another holding it: refused at once with ActingElsewhere, or, with `wait` (a split's core, which waits for the one
 * before it as it waits for its lease, or one process a supervisor runs), waited for, said when the wait begins and
 * every half minute after. One that cannot be had at all (the database does not answer it) is tried again in the
 * background, said once. `record` is the file in the data folder that keeps which session holds it (ACTING_RECORD): one
 * held by this jukecord's own earlier session, which the server keeps after a cut on the way, is waited for until the
 * server ends that session, said once. The wait is said in a core's words, unless `core` is false.
 */
export async function holdActing(
  address: DatabaseAddress,
  log: Logger,
  options: {
    readonly wait: boolean;
    readonly core?: boolean;
    readonly retryMs?: number;
    readonly events?: HoldEvents;
    readonly record?: string;
  },
): Promise<DatabaseHold> {
  const kind = kindOf(address);
  const events = options.events ?? {};
  const silentForS = events.silentForS ?? SILENT_FOR_S;
  const kept = new Kept((lost) => kind.act({ lost, silentForS, checkEveryMs: CHECK_EVERY_MS }), log, ACTING, events, {
    // Taken again after its connection was lost: its own earlier session, found holding the lock, is ended.
    reclaim: async (earlier) => {
      const holder = await kind.holder();
      if (holder?.session === null) return 'free';
      if (!sameSession(holder?.session ?? null, earlier)) return 'other';
      await kind.end(earlier);
      return 'ended';
    },
    // Each session it is had on is kept in the data folder for the next start, and forgotten as it is given back.
    had: (taken) => keepRecord(options.record, taken),
  });
  let toldAt = Number.NEGATIVE_INFINITY;
  // Since when the start has found its own earlier session holding the lock (null: not yet), said as it is first found.
  let ownSince: number | null = null;
  // How often the start found the lock let go between its try and its question (see FREED_TRIES).
  let freed = 0;
  // What the start waits for now, as told to `waiting` (null: it does not wait).
  let waitingFor: 'another' | 'own' | null = null;
  const wait = (why: 'another' | 'own' | null): void => {
    if (why === waitingFor) return;
    waitingFor = why;
    events.waiting?.(why);
  };
  try {
    for (;;) {
      let taken: Try;
      try {
        taken = await kept.first();
      } catch (error) {
        // As the running hold: started without it, and held once the database answers it (nothing is written until).
        log.warn('could not take the hold that keeps a second jukecord from acting on the database; trying again', {
          reason: error instanceof Error ? error.message : String(error),
        });
        kept.later();
        return kept;
      }
      if (taken) return kept;
      // Whose it is: asked to know its own earlier session, and before a refusal. A start that waits for another
      // jukecord with no session of its own written down only tries again.
      const earlier = recorded(options.record);
      const holder = earlier !== null || !options.wait ? await whose(kind, earlier) : 'other';
      // Let go since the try (the server ended the session that held it just then): tried again, where the start was
      // refused for a jukecord that was no longer there.
      if (holder === 'nobody' && freed < FREED_TRIES) {
        freed += 1;
        await pause(FREED_PAUSE_MS);
        continue;
      }
      // Held by this jukecord's own earlier session (a restart soon after its connection was cut on the way): waited
      // for until the server ends it, for its idle limit and a margin, rather than refused as another jukecord's.
      if (holder === 'own') {
        if (ownSince === null) {
          ownSince = Date.now();
          log.warn(
            'this jukecord’s own earlier connection to the database still holds it (cut on the way; the server ends it once it has heard nothing on it for a while); jukecord waits for that, then starts',
            { seconds: silentForS },
          );
        }
        if (Date.now() - ownSince < silentForS * 1000 + OWN_WAIT_MARGIN_MS) {
          wait('own');
          await pause(Math.min(options.retryMs ?? 1000, 1000));
          continue;
        }
      }
      if (!options.wait) throw new ActingElsewhere(address);
      wait('another');
      if (Date.now() - toldAt >= 30_000) {
        toldAt = Date.now();
        log.warn(
          options.core === false
            ? 'another jukecord acts on this database; this jukecord waits until it stops (only one may act on it)'
            : 'another jukecord acts on this database; this core waits until it stops (only one may act on it)',
        );
      }
      await pause(options.retryMs ?? 2000);
    }
  } finally {
    // Had, refused, or failed: no longer waiting.
    wait(null);
  }
}

// The session this jukecord's record says its acting hold was had on, and the database it was of.
interface Recorded {
  readonly database: string;
  readonly session: Session;
}

// What the record says, or null: none (a first start, or one given back as it should be), or not readable.
function recorded(record: string | undefined): Recorded | null {
  if (!record) return null;
  let kept: { database?: unknown; session?: { id?: unknown; since?: unknown } } | null = null;
  try {
    kept = JSON.parse(fs.readFileSync(record, 'utf8'));
  } catch {
    return null;
  }
  if (typeof kept?.database !== 'string' || typeof kept.session?.id !== 'number') return null;
  const since = typeof kept.session.since === 'string' ? kept.session.since : null;
  return { database: kept.database, session: { id: kept.session.id, since } };
}

// Whose the acting lock is now: this jukecord's own earlier session's, of the same database (a record of another
// database, or of the same one before its server started again, says nothing of this one), nobody's any more, or
// another's. Another's too where nothing tells (a SQLite file has no sessions, and a server may not answer).
async function whose(kind: Kind, earlier: Recorded | null): Promise<'own' | 'nobody' | 'other'> {
  const holder = await kind.holder().catch(() => null);
  if (holder === null) return 'other';
  if (holder.session === null) return 'nobody';
  return holder.database === earlier?.database && sameSession(holder.session, earlier.session) ? 'own' : 'other';
}

// Keeps in the data folder which session holds the acting hold, and of which database, for the next start (see
// recorded), or forgets it once it is given back. A record that cannot be written costs that start a refusal it could
// have waited out, nothing more.
function keepRecord(record: string | undefined, taken: Try): void {
  if (!record) return;
  try {
    if (taken === null || taken.session === null) fs.rmSync(record, { force: true });
    else
      fs.writeFileSync(record, `${JSON.stringify({ database: taken.database, session: taken.session })}\n`, {
        mode: 0o600,
      });
  } catch {
    // Not kept: see above.
  }
}

/**
 * Who uses a database now, asked without waiting and without changing anything there (each hold tried and given back
 * at once): another jukecord acts on it ('acting'), a jukecord runs on it without acting (an edge of a split, or one
 * that starts: 'running'), or nobody (null). A SQLite file with no lock file beside it has nobody (one that runs makes
 * it), and nothing is made beside it. A database that does not answer it says nobody.
 */
export async function usedBy(address: DatabaseAddress): Promise<'acting' | 'running' | null> {
  if (address.kind === 'sqlite' && !fs.existsSync(lockFileOf(address.file))) return null;
  try {
    const kind = kindOf(address);
    // Free for a copy: nobody holds either.
    const alone = await kind.alone();
    if (alone) {
      await alone.release();
      return null;
    }
    // Held: by one that acts, or only by one that runs. Heard of no loss: given back as soon as it is had.
    const acting = await kind.act({ lost: () => {}, silentForS: SILENT_FOR_S });
    if (!acting) return 'acting';
    await acting.release();
    return 'running';
  } catch {
    // Not asked: a failure of the database's own, which the test of an address says otherwise.
    return null;
  }
}

/** A copy's hold on its target: `lost` is aborted, with the reason to say, when the hold went with its connection. */
export interface AloneHold extends DatabaseHold {
  readonly lost: AbortSignal;
}

/**
 * Takes a database alone, for a copy into it (store/copy-into.ts), until release: refused, with the database named,
 * while a running jukecord holds it or acts on it. Its connection says something often enough that the server's idle
 * limit never ends it: said nothing on, a copy longer than that limit went on without its hold, and a jukecord that
 * started meanwhile had the copy's rows written under it. One lost all the same ends the copy.
 */
export async function takeDatabase(address: DatabaseAddress): Promise<AloneHold> {
  const gone = new AbortController();
  const taken = await kindOf(address).alone(() =>
    gone.abort(
      new ConnectionError(
        `the hold on ${describeAddress(address)} was lost with its connection, so a jukecord could have started on it during the copy; the copy was stopped, try again`,
        true,
      ),
    ),
  );
  if (!taken) throw held(address);
  return { sure: () => !gone.signal.aborted, release: taken.release, lost: gone.signal };
}

// The holds' way for each kind of database.
function kindOf(address: DatabaseAddress, holders?: number): Kind {
  if (address.kind === 'sqlite') return sqliteKind(address.file);
  return address.kind === 'postgres' ? postgresKind(address) : mysqlKind(address, holders);
}

// SQLite: the locks of the file beside the database (see the module comment).
function sqliteKind(file: string): Kind {
  // Beside the file it really is (see lockFileOf), asked as each lock is taken: a file made meanwhile may be a link.
  const lockFile = (): string => lockFileOf(file);
  // Opens the lock file, made empty for this user alone when it is not there (it holds nothing, but sits beside the
  // data, which is this user's alone).
  const open = (): DatabaseSync => {
    const lock = lockFile();
    // Its folder made as SQLite's own open makes the database's (store/sqlite.ts): a start, and a copy into a file it
    // makes, hold the file before it is there, in a folder that may not be there yet either.
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    const made = !fs.existsSync(lock);
    const db = new DatabaseSync(lock, { timeout: 0 });
    if (made && process.platform !== 'win32') fs.chmodSync(lock, 0o600);
    return db;
  };
  // Whether SQLite said someone else holds the lock (SQLITE_BUSY): the other kind of hold is held.
  const busy = (error: unknown): boolean =>
    (error as { errcode?: unknown } | null)?.errcode === 5 || /database is locked/i.test(String(error));
  // Tries `begin` on the lock file: had (kept until the release), or held by someone else.
  const attempt = (begin: (db: DatabaseSync) => void): Try => {
    const db = open();
    try {
      // The rollback journal in memory: a hold never writes to the file, but a write begun on it (the acting hold's,
      // a copy's) sets up the empty file's first page, for which SQLite made <file>.lock-journal beside the database,
      // kept as long as the hold and left behind by a process that died holding it. The locks are the file's either
      // way. Asked here, where a busy answer is the other kind of hold held: setting it waits for a copy's lock too.
      db.exec('PRAGMA journal_mode = MEMORY');
      begin(db);
    } catch (error) {
      db.close();
      if (busy(error)) return null;
      throw error;
    }
    return {
      release: async () => {
        try {
          db.exec('ROLLBACK');
        } finally {
          db.close();
        }
      },
      // The system's locks are this process's: no session of a server to tell apart, nor left behind, nor taken away.
      session: null,
      database: null,
      confirmed: () => null,
      alive: () => true,
    };
  };
  return {
    // A read left open: a shared lock, as every running service holds one.
    share: async () =>
      attempt((db) => {
        db.exec('BEGIN');
        db.prepare('SELECT count(*) AS n FROM sqlite_master').get();
      }),
    // A write begun: the reserved lock, which one connection at a time may have; the services' reads go on beside it.
    act: async () => attempt((db) => db.exec('BEGIN IMMEDIATE')),
    // A write begun alone: the exclusive lock, which no running service's read nor the acting one's write may share.
    alone: async () => attempt((db) => db.exec('BEGIN EXCLUSIVE')),
    // A lock of the system's goes with the process that held it: nothing is ever kept for one that is gone.
    holder: async () => null,
    end: async () => {},
    // Shared locks are not counted: none free is a copy's.
    full: async () => 'copy',
  };
}

// The idle limit a hold's session is given, in milliseconds: the hold's own, or the server's where that is shorter
// (`serverMs`: 0 or null for none). Never made longer: a host that set a shorter limit has a session cut on the way
// ended sooner, and a start after it waits that much less for its own earlier session.
function sessionLimitMs(serverMs: number | null, silentForS: number): number {
  const ours = Math.round(silentForS * 1000);
  return serverMs !== null && serverMs > 0 && serverMs < ours ? serverMs : ours;
}

// How often a kept connection says something: as often as asked (the acting hold's check, every second) or every
// KEEP_ALIVE_MS at most, and always four times within the session's idle limit.
function checkEvery(watch: Watch, limitMs: number): number {
  return Math.max(100, Math.min(watch.checkEveryMs ?? KEEP_ALIVE_MS, limitMs / 4));
}

// Asks `mine` every `everyMs` until stopped: whether the hold's lock is still on its connection's own session. A yes
// confirms the hold as of the moment it was asked (the steady clock); a no is the lock found elsewhere (strayed); an
// answer that fails, or does not come within `answerWaitMs`, is a connection gone (its own events would say so only
// once the system gives up on it, minutes later). Each question is also the word that keeps a server's idle timeout
// from ending the session.
function watchLock(
  mine: () => Promise<boolean>,
  everyMs: number,
  confirm: (at: number) => void,
  went: (how: Loss) => void,
  answerWaitMs = ANSWER_WAIT_MS,
): () => void {
  // When the question under way was asked (null: none is): never two at once on one connection.
  let asked: number | null = null;
  const timer = setInterval(() => {
    const now = performance.now();
    if (asked !== null) {
      if (now - asked > answerWaitMs) went('gone');
      return;
    }
    asked = now;
    mine().then(
      (yes) => {
        asked = null;
        if (yes) confirm(now);
        else went('strayed');
      },
      () => {
        asked = null;
        // A question the connection could not answer: taken for gone, and the hold taken again on a new one.
        went('gone');
      },
    );
  }, everyMs);
  // Never what keeps a process from ending.
  timer.unref();
  return () => clearInterval(timer);
}

// PostgreSQL: advisory locks of the session, on connections of the holds' own.
function postgresKind(address: ServerAddress): ServerKind {
  // A connection of its own, outside the pool: the lock is its session's, and lasts as long as it does.
  const connect = async () => {
    const { default: pg } = await import('pg');
    const tls = tlsOptions(address);
    const client = new pg.Client({
      host: address.socket ?? address.host,
      port: address.port,
      user: address.user,
      ...(address.password === null ? {} : { password: address.password }),
      database: address.database,
      ssl: tls === null ? false : tls.options,
      connectionTimeoutMillis: address.connectTimeoutMs,
      // A connection cut on the way is noticed in seconds, as the pool's are (src/store/postgres.ts).
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      application_name: 'jukecord',
      // The schema the address names, as the store's own connections have it: the server then says it is in use.
      ...(address.schema === null ? {} : { options: `-c search_path=${address.schema}` }),
    });
    try {
      await client.connect();
    } catch (error) {
      throw connectionFailure(error, address) ?? error;
    }
    return client;
  };
  type Client = Awaited<ReturnType<typeof connect>>;
  // Which database a connection reaches, as its server says it (store/identity.ts), with the server's own idle limit
  // for a session (milliseconds, 0 for none; null where the server does not know the setting, before PostgreSQL 14).
  const identify = async (client: Client): Promise<{ identity: ServerIdentity; idleMs: number | null }> => {
    const answer = await client.query(
      `SELECT ${POSTGRES_IDENTITY}, (SELECT setting FROM pg_settings WHERE name = 'idle_session_timeout') AS idle`,
    );
    const row = answer.rows[0] as Record<string, unknown> | undefined;
    const idle = row?.idle;
    return {
      identity: identityFrom('postgres', row, address.schema),
      idleMs: idle === null || idle === undefined ? null : Number(idle),
    };
  };
  // Whether this connection's own session holds the lock of `key`: the database's own list of locks, by the key (a
  // 64-bit key is a lock's class and object numbers together).
  const mine = async (client: Client, key: string): Promise<boolean> => {
    const answer = await client.query(
      `SELECT EXISTS (SELECT 1 FROM pg_locks
                       WHERE locktype = 'advisory' AND granted AND objsubid = 1 AND pid = pg_backend_pid()
                         AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
                         AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)) AS mine`,
      [key],
    );
    return (answer.rows[0] as { mine?: unknown } | undefined)?.mine === true;
  };
  // A lock of the session for a service, asked with `ask` (true: had): kept on its connection, whose lock is checked
  // every so often (see watchLock), whose loss is heard, and which the server ends once it heard nothing on it for the
  // session's limit (a server that does not know the setting, older than PostgreSQL 14, keeps it as before). Had, it
  // names its session and its database.
  const kept = async (ask: string, hold: 'running' | 'acting', watch: Watch): Promise<Try> => {
    const client = await connect();
    // Heard at once, and the hold taken again; an 'error' nobody listens to would end the process.
    let gone = false;
    let quiet = (): void => {};
    const went = (how: Loss) => {
      if (gone) return;
      gone = true;
      quiet();
      // Closed if it is still open (its lock found elsewhere, or silent): its events say nothing more after this.
      client.end().catch(() => {});
      watch.lost(how);
    };
    client.on('error', () => went('gone'));
    client.on('end', () => went('gone'));
    let row: { got?: unknown; id?: unknown; since?: unknown } | undefined;
    let identity: ServerIdentity;
    let key: string;
    let limitMs: number;
    // When the lock was asked for, by the steady clock: had, it is sure from then.
    let asked: number;
    try {
      const told = await identify(client);
      identity = told.identity;
      key = postgresKey(hold, identity.key);
      limitMs = sessionLimitMs(told.idleMs, watch.silentForS);
      asked = performance.now();
      // The lock, its session (its backend's number and when that backend started), and, where it was had, the idle
      // limit set on that very session in the same statement, unless the server's own is it already (or the server does
      // not know the setting).
      const answer = await client.query(
        `SELECT l.got, pg_backend_pid() AS id,
                (SELECT backend_start::text FROM pg_stat_activity WHERE pid = pg_backend_pid()) AS since,
                CASE WHEN l.got AND $2::text IS NOT NULL THEN set_config('idle_session_timeout', $2::text, false) END AS limited
           FROM (SELECT ${ask}(hashtextextended($1, 0)) AS got) AS l`,
        [key, told.idleMs === null || told.idleMs === limitMs ? null : `${limitMs}ms`],
      );
      row = answer.rows[0] as typeof row;
    } catch (error) {
      // Asked of a connection that failed on the way: not held, and said as the database's failure.
      gone = true;
      await client.end().catch(() => {});
      throw connectionFailure(error, address) ?? error;
    }
    if (row?.got !== true) {
      gone = true;
      await client.end().catch(() => {});
      return null;
    }
    let confirmed = asked;
    quiet = watchLock(
      () => mine(client, key),
      checkEvery(watch, limitMs),
      (at) => {
        confirmed = Math.max(confirmed, at);
      },
      went,
    );
    return {
      release: async () => {
        gone = true;
        quiet();
        await client.end().catch(() => {});
      },
      session: { id: Number(row.id), since: typeof row.since === 'string' ? row.since : null },
      database: identity.id,
      confirmed: () => confirmed,
      alive: () => !gone,
    };
  };
  // A question on a connection of its own, closed after it, with the database it reaches: who holds a lock, ending a
  // session, the locks' keys.
  const ask = async <T>(question: (client: Client, identity: ServerIdentity) => Promise<T>): Promise<T> => {
    const client = await connect();
    client.on('error', () => {});
    try {
      return await question(client, (await identify(client)).identity);
    } finally {
      await client.end().catch(() => {});
    }
  };
  // Asks for a lock without waiting on a copy's connection: whether it was had.
  const take = async (client: Client, ask: string, key: string): Promise<boolean> => {
    const answer = await client.query(`SELECT ${ask}(hashtextextended($1, 0)) AS got`, [key]);
    return (answer.rows[0] as { got?: unknown } | undefined)?.got === true;
  };
  return {
    share: (watch) => kept('pg_try_advisory_lock_shared', 'running', watch),
    act: (watch) => kept('pg_try_advisory_lock', 'acting', watch),
    // The session that holds the acting lock: the database's own list of locks, by its key, with when that backend
    // started.
    holder: () =>
      ask(async (client, identity) => {
        const answer = await client.query(
          `SELECT l.pid AS id, a.backend_start::text AS since
             FROM pg_locks l LEFT JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
              AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended($1, 0)
            LIMIT 1`,
          [postgresKey('acting', identity.key)],
        );
        const row = answer.rows[0] as { id?: unknown; since?: unknown } | undefined;
        const session = row ? { id: Number(row.id), since: typeof row.since === 'string' ? row.since : null } : null;
        return { session, database: identity.id };
      }),
    // Ended only if that backend still is the one that started then (a number is given again once its backend ended).
    end: (session) =>
      ask(async (client) => {
        await client.query(
          'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid = $1 AND backend_start::text = $2',
          [session.id, session.since],
        );
      }),
    alone: async (lost) => {
      const client = await connect();
      let gone = false;
      let quiet = (): void => {};
      // Its loss is heard once by the copy; given back, or refused below, it is no loss.
      const went = (how: Loss) => {
        if (gone) return;
        gone = true;
        quiet();
        client.end().catch(() => {});
        lost?.(how);
      };
      client.on('error', () => went('gone'));
      client.on('end', () => went('gone'));
      try {
        const { identity, idleMs } = await identify(client);
        // Both, or none: a lock had so far goes back with the session.
        if (
          (await take(client, 'pg_try_advisory_lock', postgresKey('running', identity.key))) &&
          (await take(client, 'pg_try_advisory_lock', postgresKey('acting', identity.key)))
        ) {
          // For a copy, its lock is looked for as a service's is, which keeps the session from its idle limit too.
          if (lost)
            quiet = watchLock(
              () => mine(client, postgresKey('acting', identity.key)),
              checkEvery({ lost, silentForS: SILENT_FOR_S }, sessionLimitMs(idleMs, SILENT_FOR_S)),
              () => {},
              went,
              COPY_ANSWER_WAIT_MS,
            );
          // Closing the session gives the locks back.
          return {
            release: async () => {
              gone = true;
              quiet();
              await client.end().catch(() => {});
            },
            session: null,
            database: identity.id,
            confirmed: () => null,
            alive: () => !gone,
          };
        }
        gone = true;
      } catch (error) {
        gone = true;
        await client.end().catch(() => {});
        throw connectionFailure(error, address) ?? error;
      }
      await client.end().catch(() => {});
      return null;
    },
    // Shared locks are not counted: none free is a copy's.
    full: async () => 'copy',
    // The keys, for the tests that reach the holds from outside (holdLocks).
    locks: () =>
      ask(async (_client, identity) => ({
        running: [postgresKey('running', identity.key)],
        acting: postgresKey('acting', identity.key),
      })),
  };
}

// MySQL and MariaDB: HOLDERS named locks of the database for the running hold, and one more for the acting one.
function mysqlKind(address: ServerAddress, holders = HOLDERS): ServerKind {
  // A connection of its own, outside the pool: the locks are its session's, and last as long as it does.
  const connect = async () => {
    const { default: mysql } = await import('mysql2/promise');
    const tls = tlsOptions(address);
    try {
      return await mysql.createConnection({
        // As the store's own connections are made (see mysqlConnection()).
        ...mysqlConnection(address, tls),
        enableKeepAlive: true,
        keepAliveInitialDelay: 10_000,
      });
    } catch (error) {
      throw connectionFailure(error, address) ?? error;
    }
  };
  type Connection = Awaited<ReturnType<typeof connect>>;
  // Which database a connection reaches, as its server says it (store/identity.ts), with the connection's own id and
  // the idle limit the server gave its session (seconds).
  const identify = async (
    connection: Connection,
  ): Promise<{ identity: ServerIdentity; self: number; idleS: number | null }> => {
    const [rows] = await connection.query(
      `SELECT ${MYSQL_IDENTITY}, CONNECTION_ID() AS self, @@session.wait_timeout AS idle`,
    );
    const row = (rows as Record<string, unknown>[])[0];
    const idle = Number(row?.idle);
    return {
      identity: identityFrom('mysql', row),
      self: Number(row?.self),
      idleS: Number.isFinite(idle) ? idle : null,
    };
  };
  // Takes one named lock without waiting: whether it was had.
  const take = async (connection: Connection, name: string): Promise<boolean> => {
    const [rows] = await connection.query('SELECT GET_LOCK(?, 0) AS got', [name]);
    return Number((rows as { got?: unknown }[])[0]?.got) === 1;
  };
  // Whether this connection holds the named lock `name` (another connection's id, or none, is a no).
  const mine = async (connection: Connection, name: string): Promise<boolean> => {
    const [rows] = await connection.query('SELECT IS_USED_LOCK(?) = CONNECTION_ID() AS mine', [name]);
    return Number((rows as { mine?: unknown }[])[0]?.mine) === 1;
  };
  // A hold of a service: the first of the names `choose` picks of the database that is free, kept on its connection,
  // whose lock is checked every so often (see watchLock), whose loss is heard, and which the server ends once it heard
  // nothing on it for the session's limit. Had, it names its session (the connection's id, and when the server
  // started) and its database.
  const kept = async (
    choose: (names: ReturnType<typeof mysqlNames>) => readonly string[],
    watch: Watch,
  ): Promise<Try> => {
    const connection = await connect();
    let gone = false;
    let quiet = (): void => {};
    const went = (how: Loss) => {
      if (gone) return;
      gone = true;
      quiet();
      // Closed if it is still open (its lock found elsewhere, or silent): its events say nothing more after this.
      connection.destroy();
      watch.lost(how);
    };
    connection.on('error', () => went('gone'));
    connection.on('end', () => went('gone'));
    try {
      const told = await identify(connection);
      const limitMs = sessionLimitMs(told.idleS === null ? null : told.idleS * 1000, watch.silentForS);
      for (const name of choose(mysqlNames(told.identity.key, holders))) {
        // When the lock was asked for, by the steady clock: had, it is sure from then.
        const asked = performance.now();
        if (await take(connection, name)) {
          // The idle limit set on this session now that it holds the lock (MySQL's setting is the session's own), unless
          // the server's is it already: never longer than the server's.
          if (told.idleS === null || told.idleS * 1000 !== limitMs)
            await connection.query('SET SESSION wait_timeout = ?', [Math.max(1, Math.ceil(limitMs / 1000))]);
          let confirmed = asked;
          quiet = watchLock(
            () => mine(connection, name),
            checkEvery(watch, limitMs),
            (at) => {
              confirmed = Math.max(confirmed, at);
            },
            went,
          );
          return {
            release: async () => {
              gone = true;
              quiet();
              await connection.end().catch(() => connection.destroy());
            },
            session: { id: told.self, since: told.identity.started },
            database: told.identity.id,
            confirmed: () => confirmed,
            alive: () => !gone,
          };
        }
      }
    } catch (error) {
      // Asked of a connection that failed on the way: not held, and said as the database's failure.
      gone = true;
      connection.destroy();
      throw connectionFailure(error, address) ?? error;
    }
    // None free: a copy holds them all (or every service there may be does), or another jukecord acts.
    gone = true;
    await connection.end().catch(() => connection.destroy());
    return null;
  };
  // A question on a connection of its own, closed after it, with the database it reaches: who holds the acting name,
  // ending a connection, the names.
  const ask = async <T>(
    question: (connection: Connection, told: Awaited<ReturnType<typeof identify>>) => Promise<T>,
  ): Promise<T> => {
    const connection = await connect();
    connection.on('error', () => {});
    try {
      return await question(connection, await identify(connection));
    } finally {
      await connection.end().catch(() => connection.destroy());
    }
  };
  // The connection that holds the acting name now, by its id and the server's start (the server answering is the one
  // it holds the name on), or null.
  const holderOn = async (connection: Connection, identity: ServerIdentity): Promise<Session | null> => {
    const [rows] = await connection.query('SELECT IS_USED_LOCK(?) AS id', [mysqlNames(identity.key).acting]);
    const id = Number((rows as { id?: unknown }[])[0]?.id);
    return id > 0 ? { id, since: identity.started } : null;
  };
  return {
    // The first name free: one service's share.
    share: (watch: Watch) => kept((names) => names.running, watch),
    act: (watch: Watch) => kept((names) => [names.acting], watch),
    holder: () =>
      ask(async (connection, told) => ({
        session: await holderOn(connection, told.identity),
        database: told.identity.id,
      })),
    // Ended only while it still holds the acting name, on the server that started then (an id of a server started
    // since is another's).
    end: (session: Session) =>
      ask(async (connection, told) => {
        if (sameSession(await holderOn(connection, told.identity), session))
          await connection.query(`KILL ${Math.floor(session.id)}`);
      }),
    alone: async (lost): Promise<Try> => {
      const connection = await connect();
      let gone = false;
      let quiet = (): void => {};
      // Its loss is heard once by the copy; given back, or refused below, it is no loss.
      const went = (how: Loss) => {
        if (gone) return;
        gone = true;
        quiet();
        connection.destroy();
        lost?.(how);
      };
      connection.on('error', () => went('gone'));
      connection.on('end', () => went('gone'));
      try {
        const { identity, idleS } = await identify(connection);
        // Every name and the acting one, or none, whatever number of them the services try: a name a service holds
        // refuses the copy, and the names had so far go back with the session.
        const names = mysqlNames(identity.key);
        for (const name of [...names.running, names.acting]) {
          if (!(await take(connection, name))) {
            gone = true;
            await connection.end().catch(() => connection.destroy());
            return null;
          }
        }
        // For a copy, one of its names is looked for as a service's is, which keeps the session from its idle limit too.
        if (lost)
          quiet = watchLock(
            () => mine(connection, names.acting),
            checkEvery(
              { lost, silentForS: SILENT_FOR_S },
              sessionLimitMs(idleS === null ? null : idleS * 1000, SILENT_FOR_S),
            ),
            () => {},
            went,
            COPY_ANSWER_WAIT_MS,
          );
        return {
          release: async () => {
            gone = true;
            quiet();
            await connection.end().catch(() => connection.destroy());
          },
          session: null,
          database: identity.id,
          confirmed: () => null,
          alive: () => !gone,
        };
      } catch (error) {
        gone = true;
        connection.destroy();
        throw connectionFailure(error, address) ?? error;
      }
    },
    // A copy holds every name and the acting one on one connection; a service, a name on a connection of its own (and
    // the acting name, when it acts, on another): the first name a service tries held with the acting one is a copy's.
    full: () =>
      ask(async (connection, told) => {
        const names = mysqlNames(told.identity.key, holders);
        const [rows] = await connection.query('SELECT IS_USED_LOCK(?) AS first, IS_USED_LOCK(?) AS acting', [
          names.running[0],
          names.acting,
        ]);
        const row = (rows as { first?: unknown; acting?: unknown }[])[0];
        const first = Number(row?.first);
        return first > 0 && first !== Number(row?.acting) ? 'services' : 'copy';
      }),
    // The names, for the tests that reach the holds from outside (holdLocks).
    locks: () => ask(async (_connection, told) => mysqlNames(told.identity.key)),
  };
}

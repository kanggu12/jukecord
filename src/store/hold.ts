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
 * new one) both played, each writing over the other's state, without a word. A second one process is refused at its
 * start; a second core waits, as it waits for the lease on the bus. A copy is refused while a jukecord acts there too.
 *
 * - PostgreSQL: advisory locks of the session, on connections of their own kept for as long as the service runs: the
 *   running one shared by the services and taken alone by a copy, the acting one alone. Per schema, since a schema in
 *   the address is a jukecord of its own.
 * - MySQL and MariaDB: named locks, which have no shared kind: each service takes the first free one of HOLDERS names
 *   of its database, a copy takes them all, and the acting jukecord a name of its own.
 * - SQLite: locks of the operating system's on a file beside the database (<file>.lock, empty), which SQLite takes for
 *   it: each service holds a read of it open (a shared lock), the acting one a write begun (SQLite's reserved lock,
 *   which one connection at a time may have, reads beside it), and a copy an exclusive write. The system lets a
 *   process's locks go when it ends, a crash included, so no mark is ever left behind to clear.
 *
 * A hold whose connection is lost (the database restarted, the connection cut) is taken again at once, and again a
 * little later each time while it cannot be, said in the log; it was taken again only ten seconds later, and a copy
 * started meanwhile was not refused. One found taken meanwhile is said to the service, which stops. The kept
 * connections say something every few seconds, so a server's idle timeout never closes them; and each asks the server
 * to end it once it has heard nothing for a minute, so a jukecord that vanished without closing it (its machine gone,
 * the network cut, its process frozen) lets the next one act, and a copy in, within a minute, where the server would
 * keep it for hours.
 *
 * A connection can be cut on this jukecord's side alone (a proxy, a load balancer or a NAT that forgot the flow): the
 * server keeps the session, and its lock, until that minute is over. Each hold remembers which session of the server's
 * took its lock (PostgreSQL's backend, MySQL's connection id), so the acting hold, finding its lock held as it takes it
 * again, asks who holds it: its own earlier session is ended (it is this jukecord's, cut on the way) and the lock taken
 * again, where the jukecord took it for another and stopped. The session is written in the data folder too, so a start
 * that finds its own earlier session holding the lock (a restart within that minute) waits for the server to end it,
 * saying so, rather than refuse to start as if another jukecord acted there.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Logger } from '../log.ts';
import { type DatabaseAddress, describeAddress, type ServerAddress } from './address.ts';
import { mysqlSsl } from './mysql.ts';
import { connectionFailure, pause, tlsOptions } from './network.ts';
import { StoreError } from './sql.ts';

/** A hold on a database, given back by release (or by the process ending, whichever comes first). */
export interface DatabaseHold {
  release(): Promise<void>;
}

/** How many services of one database may hold it at once on MySQL or MariaDB, whose named locks have no shared kind. */
export const HOLDERS = 64;

// How often a service waiting for a copy into its database tries the hold again; the first pause before a lost hold is
// taken again once more (it is taken again at once first), and the longest, the pause doubling up to it.
const WAIT_MS = 1000;
const AGAIN_MS = 1000;
const AGAIN_MAX_MS = 30_000;
// How often a kept connection says something, and how long the server waits for a word on the acting one before it
// ends it (and the acting hold with it): well past a few missed words, and past nothing a running jukecord does, whose
// main thread a watchdog ends after half a minute of silence.
const KEEP_ALIVE_MS = 15_000;
const SILENT_FOR_S = 60;
// How long the acting lock is tried again once this jukecord's own earlier session was ended (the server lets the lock
// go as that session ends, a moment later), and how long a start waits past the server's idle limit for it.
const RECLAIM_MS = 5000;
const OWN_WAIT_MARGIN_MS = 15_000;

/** The file in the data folder that says which session of the server's holds this jukecord's acting hold. */
export const ACTING_RECORD = 'acting.json';

/** The file beside a SQLite database whose locks are the holds (see the module comment). */
export function lockFileOf(file: string): string {
  return `${file}.lock`;
}

/**
 * The locks of a server's database the holds are, by kind (see the module comment): PostgreSQL's advisory lock keys
 * (hashed as the holds hash them), or MySQL's lock names, the running hold's HOLDERS ones and the acting one's.
 */
export function holdLocks(address: ServerAddress): { readonly running: readonly string[]; readonly acting: string } {
  if (address.kind === 'postgres') {
    // One key each per database and schema (the locks are the database's own; the schema is in the keys).
    return { running: [`jukecord:running:${address.schema ?? ''}`], acting: `jukecord:acting:${address.schema ?? ''}` };
  }
  // A named lock is the server's, whichever database: the database's name is in each, hashed to fit 64 characters.
  const hash = createHash('sha256').update(address.database).digest('hex').slice(0, 24);
  return {
    running: Array.from({ length: HOLDERS }, (_, index) => `jukecord.run.${hash}.${index}`),
    acting: `jukecord.act.${hash}`,
  };
}

// What a copy into a held database is told: which database, and what to do.
function held(address: DatabaseAddress): StoreError {
  return new StoreError(`a running jukecord uses ${describeAddress(address)}: stop it before copying into it`);
}

/**
 * Another jukecord acts on the database (it holds the acting hold): a second one process is refused with it, in words
 * that name the database and say what to do. A SQLite file is one process's; a server's database also takes the edges
 * of a split beside the jukecord that acts.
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
// (a number is given again once its backend ended), MySQL's and MariaDB's connection by its id (null start).
interface Session {
  readonly id: number;
  readonly since: string | null;
}

// Whether two sessions are one.
function sameSession(a: Session | null, b: Session | null): boolean {
  return a !== null && b !== null && a.id === b.id && a.since === b.since;
}

// One try at a lock: it was had (and is kept until `release`, on the session named, where the server has sessions),
// or someone else holds it (null).
type Try = { readonly release: () => Promise<void>; readonly session: Session | null } | null;

// A database's holds, by its kind, each tried once.
interface Kind {
  // A service's share of the running hold, or null while a copy holds it alone; `lost` hears that its connection went,
  // which the server ends after `silentForS` without a word.
  share(lost: () => void, silentForS: number): Promise<Try>;
  // The acting hold, or null while another jukecord has it; `lost` and `silentForS` as for share.
  act(lost: () => void, silentForS: number): Promise<Try>;
  // Both alone, for a copy, or null while a service holds or acts on the database.
  alone(): Promise<Try>;
  // The session that holds the acting hold now, or null (none, not known, or SQLite, whose locks are a process's).
  holder(): Promise<Session | null>;
  // Ends a session of the server's (one of this jukecord's own that was cut on the way); nothing if it is gone.
  end(session: Session): Promise<void>;
}

/** What a kept hold tells the service that holds it while it runs, and how it is kept. */
export interface HoldEvents {
  /**
   * The hold was lost with its connection, and found taken by someone else when it was taken again: a copy into the
   * database (the running hold), or another jukecord acting on it (the acting hold). Said once; the service stops.
   */
  readonly taken?: () => void;
  /** How long the server waits for a word on the hold's connection before it ends it, in seconds (a minute). */
  readonly silentForS?: number;
}

// What a kept hold says in the log as it is lost, held again, and found taken.
interface Words {
  readonly lost: string;
  readonly back: string;
  readonly taken: string;
}

// A hold kept for as long as the service runs (see the module comment): taken again when its connection is lost, at
// once and then a little later each time while it cannot be, until it is had again, found taken (told), or given back.
// With `reclaim` (the acting hold), a lock found held as it is taken again is asked who holds it, and the session it
// was had on before, cut on the way and kept by the server, is ended and the lock taken once more.
class Kept implements DatabaseHold {
  private current: Try = null;
  private stopped = false;
  private retrying = false;
  // The session the hold was had on when its connection was lost: this jukecord's own, should the server still keep it.
  private earlier: Session | null = null;
  private readonly take: (lost: () => void) => Promise<Try>;
  private readonly log: Logger;
  private readonly words: Words;
  private readonly events: HoldEvents;
  private readonly reclaim: ((earlier: Session) => Promise<boolean>) | null;
  // Heard with each session the hold is had on (written in the data folder, see holdActing), and as it is given back.
  private readonly had: (session: Session | null) => void;

  constructor(
    take: (lost: () => void) => Promise<Try>,
    log: Logger,
    words: Words,
    events: HoldEvents,
    own: {
      readonly reclaim?: (earlier: Session) => Promise<boolean>;
      readonly had?: (session: Session | null) => void;
    } = {},
  ) {
    this.take = take;
    this.log = log;
    this.words = words;
    this.events = events;
    this.reclaim = own.reclaim ?? null;
    this.had = own.had ?? (() => {});
  }

  /** Tries it once: had, someone else's (null), or a failure of the database's (thrown). */
  async first(): Promise<Try> {
    const taken = await this.take(this.lost);
    this.current = taken;
    if (taken) this.had(taken.session);
    return taken;
  }

  /** Tried again in the background: it could not be had at the start (the database did not answer it). */
  later(): void {
    this.again();
  }

  // Heard when the hold's connection went away: said, and taken again (its session remembered, see reclaim).
  readonly lost = (): void => {
    if (this.stopped) return;
    this.earlier = this.current?.session ?? this.earlier;
    this.current = null;
    this.log.warn(this.words.lost);
    this.again();
  };

  // Taken again at once, then after a pause that doubles each time, while the database does not answer it.
  private again(): void {
    if (this.stopped || this.retrying) return;
    this.retrying = true;
    void (async () => {
      let waitMs = 0;
      while (!this.stopped) {
        if (waitMs > 0) await pause(waitMs);
        if (this.stopped) break;
        try {
          let taken = await this.take(this.lost);
          // Held: by the session this jukecord had it on, cut on its side alone and kept by the server? That one is
          // ended, and the lock taken again as the server lets it go.
          if (!taken && !this.stopped && this.reclaim && this.earlier && (await this.reclaim(this.earlier))) {
            this.log.warn(
              'the database still kept this jukecord’s hold on a connection cut on the way; that session was ended, and the hold is taken again',
            );
            const until = Date.now() + RECLAIM_MS;
            while (!taken && !this.stopped && Date.now() < until) {
              await pause(200);
              taken = await this.take(this.lost);
            }
          }
          if (this.stopped) {
            await taken?.release().catch(() => {});
            break;
          }
          if (taken) {
            this.current = taken;
            this.earlier = null;
            this.had(taken.session);
            this.log.info(this.words.back);
            break;
          }
          // Someone else's now: said once, and the service stops (nothing to take back while it holds it).
          this.log.error(this.words.taken);
          this.events.taken?.();
          break;
        } catch {
          // The database does not answer yet: tried again a little later.
        }
        waitMs = waitMs === 0 ? AGAIN_MS : Math.min(waitMs * 2, AGAIN_MAX_MS);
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
 * the log): the service starts on the database the copy leaves. A hold that cannot be had at all (the database does
 * not answer it) is tried again in the background, said once; so is one whose connection is lost later.
 */
export async function holdDatabase(
  address: DatabaseAddress,
  log: Logger,
  events: HoldEvents = {},
): Promise<DatabaseHold> {
  const kind = kindOf(address);
  const silentForS = events.silentForS ?? SILENT_FOR_S;
  const kept = new Kept((lost) => kind.share(lost, silentForS), log, RUNNING, events);
  let waitedSaid = false;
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
      if (waitedSaid) log.info('the copy into the database is over; jukecord goes on starting');
      break;
    }
    // A copy holds it alone: the start waits for it, said once.
    if (!waitedSaid) {
      log.warn('jukecord db copy is copying into this database; jukecord waits for it before it starts');
      waitedSaid = true;
    }
    await pause(WAIT_MS);
  }
  return kept;
}

// What the running hold says as it is lost, held again, and found taken by a copy.
const RUNNING: Words = {
  lost: 'the hold on the database that keeps jukecord db copy out was lost with its connection; taking it again',
  back: 'the database is held again for jukecord db copy',
  taken:
    'jukecord db copy took the database while its hold was lost; jukecord stops, and waits for the copy as it starts again',
};

// What the acting hold says as it is lost, held again, and found taken by another jukecord.
const ACTING: Words = {
  lost: 'the hold on the database that keeps a second jukecord from acting on it was lost with its connection; taking it again',
  back: 'this jukecord acts on the database alone again',
  taken: 'another jukecord acts on the database: it took it while this one’s hold was lost; this one stops',
};

/**
 * Takes the acting hold of a database (see the module comment), for the jukecord that plays on it, until release.
 * Another holding it: refused at once with ActingElsewhere, or, with `wait` (a split's core, which waits for the one
 * before it as it waits for its lease), waited for, said when the wait begins and every half minute after. One that
 * cannot be had at all (the database does not answer it) is tried again in the background, said once. `record` is the
 * file in the data folder that keeps which session holds it (ACTING_RECORD): one held by this jukecord's own earlier
 * session, which the server keeps after a cut on the way, is waited for until the server ends that session, said once.
 */
export async function holdActing(
  address: DatabaseAddress,
  log: Logger,
  options: {
    readonly wait: boolean;
    readonly retryMs?: number;
    readonly events?: HoldEvents;
    readonly record?: string;
  },
): Promise<DatabaseHold> {
  const kind = kindOf(address);
  const events = options.events ?? {};
  const silentForS = events.silentForS ?? SILENT_FOR_S;
  // The database the record speaks of: a record of another database says nothing of this one.
  const database = databaseOf(address);
  const kept = new Kept((lost) => kind.act(lost, silentForS), log, ACTING, events, {
    // Taken again after its connection was lost: its own earlier session, found holding the lock, is ended.
    reclaim: async (earlier) => {
      if (!sameSession(await kind.holder(), earlier)) return false;
      await kind.end(earlier);
      return true;
    },
    // Each session it is had on is kept in the data folder for the next start, and forgotten as it is given back.
    had: (session) => keepRecord(options.record, database, session),
  });
  let toldAt = Number.NEGATIVE_INFINITY;
  // Since when the start has found its own earlier session holding the lock (null: not yet), said as it is first found.
  let ownSince: number | null = null;
  for (;;) {
    let taken: Try;
    try {
      taken = await kept.first();
    } catch (error) {
      // As the running hold: started without it, and held once the database answers it.
      log.warn('could not take the hold that keeps a second jukecord from acting on the database; trying again', {
        reason: error instanceof Error ? error.message : String(error),
      });
      kept.later();
      return kept;
    }
    if (taken) return kept;
    // Held by this jukecord's own earlier session (a restart soon after its connection was cut on the way): waited for
    // until the server ends it, for its idle limit and a margin, rather than refused as another jukecord's.
    if (await ownEarlier(kind, options.record, database)) {
      if (ownSince === null) {
        ownSince = Date.now();
        log.warn(
          'this jukecord’s own earlier connection to the database still holds it (cut on the way; the server ends it once it has heard nothing on it for a while); jukecord waits for that, then starts',
          { seconds: silentForS },
        );
      }
      if (Date.now() - ownSince < silentForS * 1000 + OWN_WAIT_MARGIN_MS) {
        await pause(Math.min(options.retryMs ?? 1000, 1000));
        continue;
      }
    }
    if (!options.wait) throw new ActingElsewhere(address);
    if (Date.now() - toldAt >= 30_000) {
      toldAt = Date.now();
      log.warn('another jukecord acts on this database; this core waits until it stops (only one may act on it)');
    }
    await pause(options.retryMs ?? 2000);
  }
}

// A database as a record names it: its kind, its name and its schema, without the way to it (the same database reached
// through a proxy, or by another host name, is one).
function databaseOf(address: DatabaseAddress): string {
  return address.kind === 'sqlite'
    ? `sqlite ${address.file}`
    : `${address.kind} ${address.database} ${address.schema ?? ''}`;
}

// Whether the acting lock is held by the session this jukecord's record says it was had on: its own earlier one.
async function ownEarlier(kind: Kind, record: string | undefined, database: string): Promise<boolean> {
  if (!record) return false;
  let kept: { database?: unknown; session?: { id?: unknown; since?: unknown } } | null = null;
  try {
    kept = JSON.parse(fs.readFileSync(record, 'utf8'));
  } catch {
    // None (a first start, or one given back as it should be), or not readable: nothing known of an earlier session.
    return false;
  }
  if (kept?.database !== database || typeof kept.session?.id !== 'number') return false;
  const since = typeof kept.session.since === 'string' ? kept.session.since : null;
  return sameSession(await kind.holder().catch(() => null), { id: kept.session.id, since });
}

// Keeps in the data folder which session holds the acting hold, for the next start (see ownEarlier), or forgets it once
// it is given back. A record that cannot be written costs that start a refusal it could have waited out, nothing more.
function keepRecord(record: string | undefined, database: string, session: Session | null): void {
  if (!record) return;
  try {
    if (session === null) fs.rmSync(record, { force: true });
    else fs.writeFileSync(record, `${JSON.stringify({ database, session })}\n`, { mode: 0o600 });
  } catch {
    // Not kept: see above.
  }
}

/**
 * Whether another jukecord acts on a database now (it holds the acting hold), asked without waiting and without
 * changing anything there: the hold is tried and given back at once. A SQLite file with no lock file beside it has none
 * acting on it (one that runs makes it), and nothing is made beside it. A database that does not answer it says no.
 */
export async function actedOn(address: DatabaseAddress): Promise<boolean> {
  if (address.kind === 'sqlite' && !fs.existsSync(lockFileOf(address.file))) return false;
  try {
    // Heard of no loss: the hold is given back as soon as it is had.
    const taken = await kindOf(address).act(() => {}, SILENT_FOR_S);
    if (!taken) return true;
    await taken.release();
    return false;
  } catch {
    // Not asked: a failure of the database's own, which the test of an address says otherwise.
    return false;
  }
}

/**
 * Takes a database alone, for a copy into it (`jukecord db copy`), until release: refused, with the database named,
 * while a running jukecord holds it or acts on it.
 */
export async function takeDatabase(address: DatabaseAddress): Promise<DatabaseHold> {
  const taken = await kindOf(address).alone();
  if (!taken) throw held(address);
  return taken;
}

// The holds' way for each kind of database.
function kindOf(address: DatabaseAddress): Kind {
  if (address.kind === 'sqlite') return sqliteKind(address.file);
  return address.kind === 'postgres' ? postgresKind(address) : mysqlKind(address);
}

// SQLite: the locks of the file beside the database (see the module comment).
function sqliteKind(file: string): Kind {
  const lock = lockFileOf(file);
  // Opens the lock file, made empty for this user alone when it is not there (it holds nothing, but sits beside the
  // data, which is this user's alone).
  const open = (): DatabaseSync => {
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
      // The system's locks are this process's: no session of a server to tell apart, nor left behind.
      session: null,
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
  };
}

// Says something on a kept connection every few seconds, until it stops: a server's idle timeout (MySQL's wait_timeout
// is eight hours by default; a host may set PostgreSQL's idle_session_timeout) would otherwise end it, hold and all.
function keepAlive(say: () => Promise<unknown>, silentForS: number): () => void {
  const timer = setInterval(
    () => {
      // A word that fails is the connection's going, which it says itself (its 'error' or 'end').
      say().catch(() => {});
    },
    // Well within the time the server waits for a word (four words in it), and every few seconds at most.
    Math.min(KEEP_ALIVE_MS, (silentForS * 1000) / 4),
  );
  // Never what keeps a process from ending.
  timer.unref();
  return () => clearInterval(timer);
}

// PostgreSQL: advisory locks of the session, on connections of the holds' own.
function postgresKind(address: ServerAddress): Kind {
  // Its keys (see holdLocks): the running hold's one, and the acting one's.
  const locks = holdLocks(address);
  const running = locks.running[0] ?? '';
  const acting = locks.acting;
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
    });
    try {
      await client.connect();
    } catch (error) {
      throw connectionFailure(error, address) ?? error;
    }
    return client;
  };
  type Client = Awaited<ReturnType<typeof connect>>;
  // A lock of the session for a service, asked with `ask` (true: had): kept on its connection, which says something
  // every few seconds, whose loss is heard (`lost`), and which the server ends after `silentForS` without a word (a
  // server that does not know the setting, older than PostgreSQL 14, keeps it as before). Had, it names its session.
  const kept = async (ask: string, key: string, lost: () => void, silentForS: number): Promise<Try> => {
    const client = await connect();
    // Heard at once, and the hold taken again; an 'error' nobody listens to would end the process.
    let gone = false;
    let quiet = (): void => {};
    const went = () => {
      if (gone) return;
      gone = true;
      quiet();
      lost();
    };
    client.on('error', went);
    client.on('end', went);
    let answer: { rows: { got?: unknown; id?: unknown; since?: unknown }[] };
    try {
      await client.query(`SET idle_session_timeout = '${Math.round(silentForS)}s'`).catch(() => {});
      // The lock, and the session it is had on: its backend's number and when that backend started.
      answer = await client.query(
        `SELECT ${ask}(hashtextextended($1, 0)) AS got, pg_backend_pid() AS id,
                (SELECT backend_start::text FROM pg_stat_activity WHERE pid = pg_backend_pid()) AS since`,
        [key],
      );
    } catch (error) {
      // Asked of a connection that failed on the way: not held, and said as the database's failure.
      gone = true;
      await client.end().catch(() => {});
      throw connectionFailure(error, address) ?? error;
    }
    if (answer.rows[0]?.got !== true) {
      gone = true;
      await client.end().catch(() => {});
      return null;
    }
    quiet = keepAlive(() => client.query('SELECT 1'), silentForS);
    const row = answer.rows[0];
    return {
      release: async () => {
        gone = true;
        quiet();
        await client.end().catch(() => {});
      },
      session: { id: Number(row?.id), since: typeof row?.since === 'string' ? row.since : null },
    };
  };
  // A question on a connection of its own, closed after it: who holds a lock, or ending a session.
  const ask = async <T>(question: (client: Client) => Promise<T>): Promise<T> => {
    const client = await connect();
    client.on('error', () => {});
    try {
      return await question(client);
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
    share: (lost, silentForS) => kept('pg_try_advisory_lock_shared', running, lost, silentForS),
    act: (lost, silentForS) => kept('pg_try_advisory_lock', acting, lost, silentForS),
    // The session that holds the acting lock: the database's own list of locks, by its key (a 64-bit key is a lock's
    // class and object numbers together), with when that backend started.
    holder: () =>
      ask(async (client) => {
        const answer = await client.query(
          `SELECT l.pid AS id, a.backend_start::text AS since
             FROM pg_locks l LEFT JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
              AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended($1, 0)
            LIMIT 1`,
          [acting],
        );
        const row = answer.rows[0] as { id?: unknown; since?: unknown } | undefined;
        return row ? { id: Number(row.id), since: typeof row.since === 'string' ? row.since : null } : null;
      }),
    // Ended only if that backend still is the one that started then (a number is given again once its backend ended).
    end: (session) =>
      ask(async (client) => {
        await client.query(
          'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid = $1 AND backend_start::text = $2',
          [session.id, session.since],
        );
      }),
    alone: async () => {
      const client = await connect();
      client.on('error', () => {});
      try {
        // Both, or none: a lock had so far goes back with the session.
        if (
          (await take(client, 'pg_try_advisory_lock', running)) &&
          (await take(client, 'pg_try_advisory_lock', acting))
        )
          // Closing the session gives the locks back.
          return { release: () => client.end().catch(() => {}), session: null };
      } catch (error) {
        await client.end().catch(() => {});
        throw connectionFailure(error, address) ?? error;
      }
      await client.end().catch(() => {});
      return null;
    },
  };
}

// MySQL and MariaDB: HOLDERS named locks of the database for the running hold, and one more for the acting one.
function mysqlKind(address: ServerAddress): Kind {
  // Its names (see holdLocks): the running hold's HOLDERS ones, and the acting one's.
  const locks = holdLocks(address);
  const names = locks.running;
  const acting = locks.acting;
  // A connection of its own, outside the pool: the locks are its session's, and last as long as it does.
  const connect = async () => {
    const { default: mysql } = await import('mysql2/promise');
    const tls = tlsOptions(address);
    try {
      return await mysql.createConnection({
        ...(address.socket === null ? { host: address.host, port: address.port } : { socketPath: address.socket }),
        user: address.user,
        ...(address.password === null ? {} : { password: address.password }),
        database: address.database,
        ...(tls === null ? {} : { ssl: mysqlSsl(tls) }),
        connectTimeout: address.connectTimeoutMs,
        enableKeepAlive: true,
        keepAliveInitialDelay: 10_000,
      });
    } catch (error) {
      throw connectionFailure(error, address) ?? error;
    }
  };
  // Takes one named lock without waiting: whether it was had.
  type Connection = Awaited<ReturnType<typeof connect>>;
  const take = async (connection: Connection, name: string): Promise<boolean> => {
    const [rows] = await connection.query('SELECT GET_LOCK(?, 0) AS got', [name]);
    return Number((rows as { got?: unknown }[])[0]?.got) === 1;
  };
  // A hold of a service: the first of `choices` that is free, kept on its connection, which says something every few
  // seconds, whose loss is heard (`lost`), and which the server ends after `silentForS` without a word. Had, it names
  // its session: the connection's id.
  const kept = async (choices: readonly string[], lost: () => void, silentForS: number): Promise<Try> => {
    const connection = await connect();
    let gone = false;
    let quiet = (): void => {};
    const went = () => {
      if (gone) return;
      gone = true;
      quiet();
      lost();
    };
    connection.on('error', went);
    connection.on('end', went);
    try {
      await connection.query(`SET SESSION wait_timeout = ${Math.round(silentForS)}`);
      const [ids] = await connection.query('SELECT CONNECTION_ID() AS id');
      const id = Number((ids as { id?: unknown }[])[0]?.id);
      for (const name of choices) {
        if (await take(connection, name)) {
          quiet = keepAlive(() => connection.query('SELECT 1'), silentForS);
          return {
            release: async () => {
              gone = true;
              quiet();
              await connection.end().catch(() => connection.destroy());
            },
            session: { id, since: null },
          };
        }
      }
    } catch (error) {
      // Asked of a connection that failed on the way: not held, and said as the database's failure.
      gone = true;
      connection.destroy();
      throw connectionFailure(error, address) ?? error;
    }
    // None free: a copy holds them all (or HOLDERS services do), or another jukecord acts.
    gone = true;
    await connection.end().catch(() => connection.destroy());
    return null;
  };
  // A question on a connection of its own, closed after it: who holds the acting name, or ending a connection.
  const ask = async <T>(question: (connection: Connection) => Promise<T>): Promise<T> => {
    const connection = await connect();
    connection.on('error', () => {});
    try {
      return await question(connection);
    } finally {
      await connection.end().catch(() => connection.destroy());
    }
  };
  // The connection that holds the acting name now, by its id, or null.
  const holderOn = async (connection: Connection): Promise<Session | null> => {
    const [rows] = await connection.query('SELECT IS_USED_LOCK(?) AS id', [acting]);
    const id = Number((rows as { id?: unknown }[])[0]?.id);
    return id > 0 ? { id, since: null } : null;
  };
  return {
    // The first name free: one service's share.
    share: (lost, silentForS) => kept(names, lost, silentForS),
    act: (lost, silentForS) => kept([acting], lost, silentForS),
    holder: () => ask(holderOn),
    // Ended only while it still holds the acting name (an id is never given again while the server runs).
    end: (session) =>
      ask(async (connection) => {
        if (sameSession(await holderOn(connection), session)) await connection.query(`KILL ${Math.floor(session.id)}`);
      }),
    alone: async () => {
      const connection = await connect();
      connection.on('error', () => {});
      // Every name and the acting one, or none: a name a service holds refuses the copy, and the names had so far go
      // back with the session.
      for (const name of [...names, acting]) {
        if (!(await take(connection, name))) {
          await connection.end().catch(() => connection.destroy());
          return null;
        }
      }
      return { release: () => connection.end().catch(() => connection.destroy()), session: null };
    },
  };
}

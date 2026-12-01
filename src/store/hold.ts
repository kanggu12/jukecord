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
 * connections say something every few seconds, so a server's idle timeout never closes them; and the acting one asks
 * the server to end it once it has heard nothing for a minute, so a jukecord that vanished without closing it (its
 * machine gone, the network cut, its process frozen) lets the next one act within a minute, where the server would keep
 * it for hours.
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

// One try at a lock: it was had (and is kept until `release`), or someone else holds it (null).
type Try = { readonly release: () => Promise<void> } | null;

// A database's holds, by its kind, each tried once.
interface Kind {
  // A service's share of the running hold, or null while a copy holds it alone; `lost` hears that its connection went.
  share(lost: () => void): Promise<Try>;
  // The acting hold, or null while another jukecord has it; `lost` hears that its connection went.
  act(lost: () => void): Promise<Try>;
  // Both alone, for a copy, or null while a service holds or acts on the database.
  alone(): Promise<Try>;
}

/** What a kept hold tells the service that holds it while it runs. */
export interface HoldEvents {
  /**
   * The hold was lost with its connection, and found taken by someone else when it was taken again: a copy into the
   * database (the running hold), or another jukecord acting on it (the acting hold). Said once; the service stops.
   */
  readonly taken?: () => void;
}

// What a kept hold says in the log as it is lost, held again, and found taken.
interface Words {
  readonly lost: string;
  readonly back: string;
  readonly taken: string;
}

// A hold kept for as long as the service runs (see the module comment): taken again when its connection is lost, at
// once and then a little later each time while it cannot be, until it is had again, found taken (told), or given back.
class Kept implements DatabaseHold {
  private current: Try = null;
  private stopped = false;
  private retrying = false;
  private readonly take: (lost: () => void) => Promise<Try>;
  private readonly log: Logger;
  private readonly words: Words;
  private readonly events: HoldEvents;

  constructor(take: (lost: () => void) => Promise<Try>, log: Logger, words: Words, events: HoldEvents) {
    this.take = take;
    this.log = log;
    this.words = words;
    this.events = events;
  }

  /** Tries it once: had, someone else's (null), or a failure of the database's (thrown). */
  async first(): Promise<Try> {
    const taken = await this.take(this.lost);
    this.current = taken;
    return taken;
  }

  /** Tried again in the background: it could not be had at the start (the database did not answer it). */
  later(): void {
    this.again();
  }

  // Heard when the hold's connection went away: said, and taken again.
  readonly lost = (): void => {
    if (this.stopped) return;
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
          const taken = await this.take(this.lost);
          if (this.stopped) {
            await taken?.release().catch(() => {});
            break;
          }
          if (taken) {
            this.current = taken;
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
    await holding?.release().catch(() => {});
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
  const kept = new Kept((lost) => kind.share(lost), log, RUNNING, events);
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
 * cannot be had at all (the database does not answer it) is tried again in the background, said once.
 */
export async function holdActing(
  address: DatabaseAddress,
  log: Logger,
  options: { readonly wait: boolean; readonly retryMs?: number; readonly events?: HoldEvents },
): Promise<DatabaseHold> {
  const kind = kindOf(address);
  const kept = new Kept((lost) => kind.act(lost), log, ACTING, options.events ?? {});
  let toldAt = Number.NEGATIVE_INFINITY;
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
    if (!options.wait) throw new ActingElsewhere(address);
    if (Date.now() - toldAt >= 30_000) {
      toldAt = Date.now();
      log.warn('another jukecord acts on this database; this core waits until it stops (only one may act on it)');
    }
    await pause(options.retryMs ?? 2000);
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
    const taken = await kindOf(address).act(() => {});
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
  };
}

// Says something on a kept connection every few seconds, until it stops: a server's idle timeout (MySQL's wait_timeout
// is eight hours by default; a host may set PostgreSQL's idle_session_timeout) would otherwise end it, hold and all.
function keepAlive(say: () => Promise<unknown>): () => void {
  const timer = setInterval(() => {
    // A word that fails is the connection's going, which it says itself (its 'error' or 'end').
    say().catch(() => {});
  }, KEEP_ALIVE_MS);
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
  // every few seconds, and whose loss is heard (`lost`); `before` is said to the server first.
  const kept = async (ask: string, key: string, lost: () => void, before?: string): Promise<Try> => {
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
    let answer: { rows: { got?: unknown }[] };
    try {
      if (before) await client.query(before).catch(() => {});
      answer = await client.query(`SELECT ${ask}(hashtextextended($1, 0)) AS got`, [key]);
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
    quiet = keepAlive(() => client.query('SELECT 1'));
    return {
      release: async () => {
        gone = true;
        quiet();
        await client.end().catch(() => {});
      },
    };
  };
  // Asks for a lock without waiting on a copy's connection: whether it was had.
  const take = async (client: Client, ask: string, key: string): Promise<boolean> => {
    const answer = await client.query(`SELECT ${ask}(hashtextextended($1, 0)) AS got`, [key]);
    return (answer.rows[0] as { got?: unknown } | undefined)?.got === true;
  };
  return {
    share: (lost) => kept('pg_try_advisory_lock_shared', running, lost),
    // The server ends the session once it has heard nothing on it for a minute (see the module comment); a server
    // that does not know the setting (older than PostgreSQL 14) keeps it as before.
    act: (lost) => kept('pg_try_advisory_lock', acting, lost, `SET idle_session_timeout = '${SILENT_FOR_S}s'`),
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
          return { release: () => client.end().catch(() => {}) };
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
  // seconds and whose loss is heard (`lost`); `before` is said to the server first.
  const kept = async (choices: readonly string[], lost: () => void, before?: string): Promise<Try> => {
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
      if (before) await connection.query(before);
      for (const name of choices) {
        if (await take(connection, name)) {
          quiet = keepAlive(() => connection.query('SELECT 1'));
          return {
            release: async () => {
              gone = true;
              quiet();
              await connection.end().catch(() => connection.destroy());
            },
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
  return {
    // The first name free: one service's share.
    share: (lost) => kept(names, lost),
    // The server ends the connection once it has heard nothing on it for a minute (see the module comment).
    act: (lost) => kept([acting], lost, `SET SESSION wait_timeout = ${SILENT_FOR_S}`),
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
      return { release: () => connection.end().catch(() => connection.destroy()) };
    },
  };
}

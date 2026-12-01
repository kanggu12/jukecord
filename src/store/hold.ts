/**
 * A running jukecord's hold on its database, which `jukecord db copy` respects. A copy into a database a running
 * jukecord uses emptied it under that jukecord (--replace), or filled it under it; it is refused now, with the database
 * named. Every service of a split holds it at once (a core and its edges share one database); a copy takes it alone,
 * and a service that starts while a copy holds it waits for the copy to end.
 *
 * - PostgreSQL: an advisory lock of the session, on a connection of its own kept for as long as the service runs:
 *   shared by the services, taken alone by a copy. Per schema, since a schema in the address is a jukecord of its own.
 * - MySQL and MariaDB: named locks, which have no shared kind: each service takes the first free one of HOLDERS names
 *   of its database, and a copy takes them all.
 * - SQLite: a lock of the operating system's on a file beside the database (<file>.lock, empty), which SQLite takes for
 *   it: each service holds a read of it open (a shared lock), a copy begins a write of it (an exclusive one). The
 *   system lets a process's locks go when it ends, a crash included, so no mark is ever left behind to clear.
 *
 * A service whose hold's connection is lost says so once and takes the hold again when the database answers.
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

// How often a service waiting for a copy into its database tries the hold again, and how often one whose hold's
// connection was lost tries to connect again.
const WAIT_MS = 1000;
const AGAIN_MS = 10_000;

/** The file beside a SQLite database whose lock is the hold (see the module comment). */
export function lockFileOf(file: string): string {
  return `${file}.lock`;
}

// What a copy into a held database is told: which database, and what to do.
function held(address: DatabaseAddress): StoreError {
  return new StoreError(`a running jukecord uses ${describeAddress(address)}: stop it before copying into it`);
}

// One try at a lock: it was had (and is kept until `release`), or someone else holds it (null).
type Try = { readonly release: () => Promise<void> } | null;

// A database's hold, by its kind: a service's (shared) or a copy's (alone), tried once.
interface Kind {
  // A service's share of the hold, or null while a copy holds it alone; `lost` hears that its connection went away.
  share(lost: () => void): Promise<Try>;
  // The hold alone, for a copy, or null while a service holds it.
  alone(): Promise<Try>;
}

/**
 * Holds a database for a service that runs on it, until release. A copy into it under way is waited for (said once in
 * the log): the service starts on the database the copy leaves. A hold that cannot be had at all (the database does
 * not answer it) is tried again in the background, said once; so is one whose connection is lost later.
 */
export async function holdDatabase(address: DatabaseAddress, log: Logger): Promise<DatabaseHold> {
  const kind = kindOf(address);
  let current: Try = null;
  let stopped = false;
  let retrying = false;
  // The hold taken again a while after its connection went away (or could not be made), until it is.
  const again = (): void => {
    if (stopped || retrying) return;
    retrying = true;
    void (async () => {
      while (!stopped) {
        await pause(AGAIN_MS);
        if (stopped) break;
        try {
          const taken = await kind.share(lost);
          if (taken) {
            current = taken;
            log.info('the database is held again for jukecord db copy');
            break;
          }
        } catch {
          // Not yet: tried again in a while.
        }
      }
      retrying = false;
    })();
  };
  const lost = (): void => {
    if (stopped) return;
    current = null;
    log.warn(
      'the hold on the database that keeps jukecord db copy out was lost with its connection; taken again later',
    );
    again();
  };
  let waitedSaid = false;
  for (;;) {
    let taken: Try;
    try {
      taken = await kind.share(lost);
    } catch (error) {
      // The database answered the store but not the hold's own connection: started without it, held once it can be.
      log.warn('could not hold the database to keep jukecord db copy out; trying again in the background', {
        reason: error instanceof Error ? error.message : String(error),
      });
      again();
      break;
    }
    if (taken) {
      current = taken;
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
  return {
    release: async () => {
      stopped = true;
      const holding = current;
      current = null;
      await holding?.release().catch(() => {});
    },
  };
}

/**
 * Takes a database alone, for a copy into it (`jukecord db copy`), until release: refused, with the database named,
 * while a running jukecord holds it.
 */
export async function takeDatabase(address: DatabaseAddress): Promise<DatabaseHold> {
  const taken = await kindOf(address).alone();
  if (!taken) throw held(address);
  return taken;
}

// The hold's way for each kind of database.
function kindOf(address: DatabaseAddress): Kind {
  if (address.kind === 'sqlite') return sqliteKind(address.file);
  return address.kind === 'postgres' ? postgresKind(address) : mysqlKind(address);
}

// SQLite: the lock of the file beside the database (see the module comment).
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
    // A write begun: the exclusive lock, which no running service may share.
    alone: async () => attempt((db) => db.exec('BEGIN EXCLUSIVE')),
  };
}

// PostgreSQL: an advisory lock of the session, on a connection of the hold's own.
function postgresKind(address: ServerAddress): Kind {
  // One key per database and schema (the lock is the database's own; the schema is in the key).
  const key = `jukecord:running:${address.schema ?? ''}`;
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
  return {
    share: async (lost) => {
      const client = await connect();
      // Heard at once, and the hold taken again later; an 'error' nobody listens to would end the process.
      let gone = false;
      const went = () => {
        if (gone) return;
        gone = true;
        lost();
      };
      client.on('error', went);
      client.on('end', went);
      let answer: { rows: { held?: unknown; taken?: unknown }[] };
      try {
        answer = await client.query('SELECT pg_try_advisory_lock_shared(hashtextextended($1, 0)) AS held', [key]);
      } catch (error) {
        // Asked of a connection that failed on the way: not held, and said as the database's failure.
        gone = true;
        await client.end().catch(() => {});
        throw connectionFailure(error, address) ?? error;
      }
      if (answer.rows[0]?.held !== true) {
        gone = true;
        await client.end().catch(() => {});
        return null;
      }
      return {
        release: async () => {
          gone = true;
          await client.end().catch(() => {});
        },
      };
    },
    alone: async () => {
      const client = await connect();
      client.on('error', () => {});
      let answer: { rows: { held?: unknown; taken?: unknown }[] };
      try {
        answer = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS taken', [key]);
      } catch (error) {
        await client.end().catch(() => {});
        throw connectionFailure(error, address) ?? error;
      }
      if (answer.rows[0]?.taken !== true) {
        await client.end().catch(() => {});
        return null;
      }
      // Closing the session gives the lock back.
      return { release: () => client.end().catch(() => {}) };
    },
  };
}

// MySQL and MariaDB: HOLDERS named locks of the database (see the module comment).
function mysqlKind(address: ServerAddress): Kind {
  // A named lock is the server's, whichever database: the database's name is in each, hashed to fit 64 characters.
  const base = `jukecord.run.${createHash('sha256').update(address.database).digest('hex').slice(0, 24)}`;
  const names = Array.from({ length: HOLDERS }, (_, index) => `${base}.${index}`);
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
  return {
    share: async (lost) => {
      const connection = await connect();
      let gone = false;
      const went = () => {
        if (gone) return;
        gone = true;
        lost();
      };
      connection.on('error', went);
      connection.on('end', went);
      // The first name free: one service's share. None free: a copy holds them all (or HOLDERS services do).
      for (const name of names) {
        if (await take(connection, name)) {
          return {
            release: async () => {
              gone = true;
              await connection.end().catch(() => connection.destroy());
            },
          };
        }
      }
      gone = true;
      await connection.end().catch(() => connection.destroy());
      return null;
    },
    alone: async () => {
      const connection = await connect();
      connection.on('error', () => {});
      // Every name, or none: a name a service holds refuses the copy, and the names had so far go back with the
      // session.
      for (const name of names) {
        if (!(await take(connection, name))) {
          await connection.end().catch(() => connection.destroy());
          return null;
        }
      }
      return { release: () => connection.end().catch(() => connection.destroy()) };
    },
  };
}

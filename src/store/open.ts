/**
 * Opening the database an address names (JUKECORD_DATABASE_URL): the executor of its kind, the store over it with
 * its schema brought up to date.
 *
 * A database server that does not answer yet is waited for, up to a minute by default, a little longer between each
 * try: a database container started beside jukecord takes a few seconds to take connections, and a name in a
 * cluster's DNS may come a moment after the pod. Each failed try is said with its reason; a failure that waiting does
 * not mend (a wrong password, no such database, a certificate refused) ends the wait at once. The executors of the
 * network databases, and their drivers, are loaded only for an address of theirs.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from '../log.ts';
import { type DatabaseAddress, describeAddress, realFile } from './address.ts';
import { ConnectionError, pause } from './network.ts';
import { clearCopiedOut, copiedOut, noteOf } from './note.ts';
import type { PoolOptions } from './pooled.ts';
import { databaseRefusal } from './refusals.ts';
import { type SqlExecutor, StoreError } from './sql.ts';
import { removeCopy, SqliteExecutor } from './sqlite.ts';
import { Store } from './store.ts';

/** How a database is opened. */
export interface OpenOptions extends PoolOptions {
  /** How long to wait for a server that does not answer yet (a minute by default; 0 tries once). */
  readonly waitMs?: number;
  /** Where each failed try is said, and where the executors say a connection lost while idle. */
  readonly log?: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** The store's clock (tests fix it). */
  readonly now?: () => number;
  /**
   * Waited for before the schema is brought up to date (openStore): a server's once it answers, a SQLite file's before
   * it is opened, or made, at all. Where a start holds its database (store/hold.ts), so a copy into it under way is
   * waited for before anything is made or changed in it.
   */
  readonly beforeSchema?: () => Promise<void>;
  /**
   * Where a SQLite database jukecord ran on is copied before it moves to a newer schema (see beforeMigrating): the
   * backups folder beside the file by default, which for the data folder's own file is the data folder's backups.
   */
  readonly backupDir?: string;
}

/** How long a start waits for a database server by default. */
export const WAIT_MS = 60_000;

// The pause before the next try: half a second, then twice as long each time, five seconds at most.
function delay(attempt: number): number {
  return Math.min(5_000, 500 * 2 ** (attempt - 1));
}

/**
 * The executor of an address's database (a SQLite file is opened at once; a server is waited for while waiting may
 * help). A failure is a ConnectionError that names the database (never its password) and says why.
 */
export async function openExecutor(address: DatabaseAddress, options: OpenOptions = {}): Promise<SqlExecutor> {
  const executor = {
    ...(options.report ? { report: options.report } : {}),
    ...(options.log ? { log: options.log } : {}),
  };
  if (address.kind === 'sqlite') {
    return SqliteExecutor.open(address.file, options.readOnly === true ? { ...executor, readOnly: true } : executor);
  }
  const waitMs = options.waitMs ?? WAIT_MS;
  const started = Date.now();
  for (let attempt = 1; ; attempt += 1) {
    try {
      // The executor's module (and with it its driver) loaded on the first try only, and only for its kind.
      if (address.kind === 'postgres') {
        const { PostgresExecutor } = await import('./postgres.ts');
        return await PostgresExecutor.open(address, options);
      }
      const { MysqlExecutor } = await import('./mysql.ts');
      return await MysqlExecutor.open(address, options);
    } catch (error) {
      if (!(error instanceof ConnectionError)) throw error;
      const pauseMs = delay(attempt);
      // Waiting may not help, or has gone on long enough: the reason, with the database it is about, and still of its
      // kind (a server that did not answer stays one, so `jukecord db` tells it from a refusal: 3, not 1).
      if (!error.transient || Date.now() - started + pauseMs > waitMs) {
        const waited =
          Date.now() - started >= 1000 ? ` (tried for ${Math.round((Date.now() - started) / 1000)} s)` : '';
        throw new ConnectionError(`${describeAddress(address)}: ${error.message}${waited}`, error.transient, {
          cause: error,
        });
      }
      options.log?.warn('the database does not answer yet; trying again', {
        database: describeAddress(address),
        reason: error.message,
        inSeconds: pauseMs / 1000,
      });
      await pause(pauseMs);
    }
  }
}

/**
 * The store of an address's database: its executor (see openExecutor), what `beforeSchema` waits for, and the schema
 * brought up to date. A database that cannot be used (a SQLite file that is no database, a full disk, a server's user
 * that may not make tables) is a StoreError that says why and what to do (store/refusals.ts).
 */
export async function openStore(address: DatabaseAddress, options: OpenOptions = {}): Promise<Store> {
  // A copy into the database under way, waited for before the schema is touched: a start that brought it up to date
  // first made its tables beside the copy's transaction (a duplicate in PostgreSQL's catalog), or waited for the copy's
  // write on SQLite and failed on it, both on a stack trace. A SQLite file before it is even opened: its hold is a file
  // beside it, with no server to wait for, and a copy into a file not made yet removes the file if it fails (a start
  // that had opened it meanwhile went on with a file that was gone).
  if (address.kind === 'sqlite') await options.beforeSchema?.();
  // No database there: someone removed it to start afresh, so the note that its data went elsewhere is of data that is
  // no longer here (the new, empty database was said to be "as it was then").
  if (address.kind === 'sqlite' && !fs.existsSync(address.file)) clearCopiedOut(address.file);
  // A SQLite file whose data was copied to another database to be used there (store/note.ts): started on all the same
  // (its address may be the one meant), and said, with where the data went, which went unsaid.
  const left = address.kind === 'sqlite' ? copiedOut(address.file) : null;
  if (left && address.kind === 'sqlite')
    options.log?.warn(
      `this database's data was copied to another one to be used there; jukecord starts on it as it was then (set JUKECORD_DATABASE_URL to that one, or remove ${noteOf(address.file)} once this one is meant)`,
      { to: left.to, at: new Date(left.at).toISOString() },
    );
  let sql: SqlExecutor;
  try {
    sql = await openExecutor(address, options);
  } catch (error) {
    throw databaseRefusal(error, address) ?? error;
  }
  // A server's once it answers: tried before, the hold could not be had while the server came up (a database started
  // beside jukecord), and every such start would say so in its log.
  if (address.kind !== 'sqlite') {
    try {
      await options.beforeSchema?.();
    } catch (error) {
      // The connection is not left open behind the failure.
      await sql.close();
      throw error;
    }
  }
  try {
    return await Store.open(sql, {
      ...(options.now ? { now: options.now } : {}),
      // A database jukecord ran on, moving to a newer schema: copied aside first, or said (beforeMigrating).
      beforeMigrating: (from, to) => beforeMigrating(sql, address, from, to, options),
    });
  } catch (error) {
    throw databaseRefusal(error, address) ?? error;
  }
}

/**
 * Before a database jukecord ran on moves to a newer schema, which no older jukecord can use (it says to restore a
 * backup made before the update, and there was none: the move was made without a copy or a word). A SQLite file is
 * copied as it is (VACUUM INTO: one consistent file) into the backups folder, named for the schema it is about to move
 * to, and said; one that cannot be copied (a full disk) keeps the database as it was, and the start says why. A
 * server's is said, with how to keep a copy: jukecord does not copy a whole server database at a start.
 */
async function beforeMigrating(
  sql: SqlExecutor,
  address: DatabaseAddress,
  from: number,
  to: number,
  options: OpenOptions,
): Promise<void> {
  const log = options.log;
  if (address.kind !== 'sqlite' || !(sql instanceof SqliteExecutor) || sql.file === ':memory:') {
    log?.warn(
      'the database moves to a newer schema now, which an older jukecord cannot use; jukecord copies no server database itself: keep a dump of it before an update (its own pg_dump or mysqldump, or jukecord db copy into a SQLite file)',
      { from, to, database: describeAddress(address) },
    );
    return;
  }
  const dir = options.backupDir ?? path.join(path.dirname(sql.file), 'backups');
  // Named by the schema it moves to and the time, as the daily backups are by their time (each its own file).
  const stamp = new Date(options.now?.() ?? Date.now()).toISOString().replace(/[:.]/g, '-');
  const copy = path.join(dir, `jukecord-before-schema-${to}-${stamp}.db`);
  // Written under another name first, and given its own once whole: a start ended in the middle left half a copy that
  // looked like a whole one. Named for the database's file, without a time, so the next start on this database (which
  // alone holds it) finds what such an end left, and no other database's copy under way in the same folder.
  const partial = path.join(dir, `jukecord-before-schema-${path.basename(realFile(sql.file))}.partial`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    // What a start that was ended in the middle left, cleared first: the room it takes is this copy's.
    removeCopy(partial);
    await sql.vacuumInto(partial);
    fs.renameSync(partial, copy);
  } catch (error) {
    // Nothing moved: the start ends on this, the database as it was.
    const why = error instanceof Error ? error.message : String(error);
    throw new StoreError(
      `the database could not be copied before it moves from schema ${from} to ${to}, which an older jukecord cannot use (${why}); make room in ${dir}, then start jukecord again`,
    );
  }
  log?.warn(
    'the database moves to a newer schema, which an older jukecord cannot use; a copy of it as it was is kept',
    {
      from,
      to,
      copy,
    },
  );
}

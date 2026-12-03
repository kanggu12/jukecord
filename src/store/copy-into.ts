/**
 * Copying every row of a database into another: the one way jukecord copies into a database, for `jukecord db copy`,
 * `jukecord restore` into a server (cli/db.ts, cli/restore.ts) and a move from the panel, its first copy and its last
 * (settings/move.ts), by the copy engine (store/copy.ts).
 *
 * The target is taken alone before anything is opened or made in it, and kept until the copy is over (store/hold.ts):
 * refused, with the database named, while a running jukecord holds it or acts on it, so nothing is emptied or filled
 * under one; and none starts on it meanwhile. A move copied without taking it, and emptied a database a running
 * jukecord used, where `jukecord db copy` refused the same copy. A SQLite file not made yet is taken too, before it is
 * made: a jukecord starting on it holds it before it makes it.
 *
 * What each server says it is (store/identity.ts) is asked before anything is made in the target: a copy onto the
 * database it reads would empty it first. A SQLite target the copy made is removed again when the copy fails, with its
 * log files and the hold's file: no half-made database is left behind (one that was there stays as it was, since the
 * copy is one transaction).
 *
 * A target that will be refused for what it holds is refused before anything of it changes: opened to be copied into, an
 * older jukecord's database moved to the newer schema first, one way, and was refused after. And a copy whose hold went
 * with its connection ends with nothing kept, since a jukecord may have started on the target.
 *
 * The target is named as its server says it is once it answers (address.ts namedByServer: a MariaDB reached by
 * mysql:// is MariaDB), in what a failure says and in what the copy reports. A SQLite file copied into holds the data
 * again: the note that its data went elsewhere is taken away (store/note.ts). And whoever copies hears of a copy that
 * went through, with the target named so (`copied`): `jukecord db copy` of the database in use leaves the note beside
 * the file it copied from.
 */
import fs from 'node:fs';
import { type DatabaseAddress, describeAddress, namedByServer, realFile } from './address.ts';
import { type CopyOptions, type CopyReport, copyStore, holdsData, tablesWithRows } from './copy.ts';
import { lockFileOf, takeDatabase } from './hold.ts';
import { identityOf } from './identity.ts';
import { ConnectionError, pause } from './network.ts';
import { clearCopiedOut } from './note.ts';
import { openExecutor } from './open.ts';
import { databaseRefusal } from './refusals.ts';
import { TABLES } from './schema.ts';
import { type SqlExecutor, StoreError } from './sql.ts';
import { LATEST_SCHEMA, Store, schemaVersionOf, tablesIn } from './store.ts';

/** How a copy into a database is made. */
export interface CopyIntoOptions extends CopyOptions {
  /** Connections at most to a server target. */
  readonly pool: number;
  /** How long a server that does not answer yet is waited for (a target's hold and connections alike). */
  readonly waitMs: number;
  /** Heard once the copy went through (before the target is given back), with the target named by its server. */
  readonly copied?: (to: DatabaseAddress) => void;
}

/** What a copy into a database did, and the target as its server named it. */
export interface CopyIntoReport extends CopyReport {
  readonly to: DatabaseAddress;
}

/** The store a copy reads, opened once the target is had, and what closes it after. */
export interface CopySource {
  readonly store: Store;
  readonly done: () => Promise<void>;
}

// An error met while working on one database, said with the database it is about (a SQLite error does not name its
// file); a refusal or an unreachable database names its own already.
function about(what: string, error: unknown): unknown {
  if (error instanceof ConnectionError || error instanceof StoreError) return error;
  return new Error(`${what}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
}

/**
 * Copies every row of the source `open` gives into the database `to` names (see the module comment): `open` is asked
 * once the target is had, so a copy refused there opens nothing.
 */
export async function copyInto(
  to: DatabaseAddress,
  open: () => Promise<CopySource>,
  options: CopyIntoOptions,
): Promise<CopyIntoReport> {
  // The file this copy makes, if it makes one: behind a link, the file it leads to. A failed copy removes that one, and
  // leaves the link (removed itself, it left the half-made database where it led, and the next copy went elsewhere).
  const made = to.kind === 'sqlite' && !fs.existsSync(to.file) ? realFile(to.file) : null;
  const hold = await takeTarget(to, options.waitMs);
  try {
    const source = await open();
    try {
      // Stopped by whoever copies, or by its hold lost on the way.
      const signal = options.signal ? AbortSignal.any([options.signal, hold.lost]) : hold.lost;
      return await copyHeld(source.store, to, made, { ...options, signal });
    } finally {
      await source.done();
    }
  } finally {
    // The hold's file of a file this copy made, removed while still held alone, so nobody holds it then: whoever comes
    // next makes it again. No file of the hold's is left beside a copy written somewhere (an export, a backup), nor
    // beside a target a failed copy removed.
    if (made !== null) {
      try {
        fs.rmSync(lockFileOf(made), { force: true });
      } catch {
        // Not removed while it is open (Windows): an empty file, which the next hold takes as it is.
      }
    }
    await hold.release();
  }
}

// Takes the target alone (see copyInto), waiting for a server that does not answer yet as the copy's connections do. A
// failure names the database, as the copy's own do.
async function takeTarget(to: DatabaseAddress, waitMs: number) {
  const started = Date.now();
  for (;;) {
    try {
      return await takeDatabase(to);
    } catch (error) {
      if (!(error instanceof ConnectionError)) throw about(`the target, ${describeAddress(to)}`, error);
      if (!error.transient || Date.now() - started + 1000 > waitMs)
        throw new ConnectionError(`${describeAddress(to)}: ${error.message}`, error.transient, { cause: error });
      await pause(1000);
    }
  }
}

// Refuses a target for what it holds, read before anything in it is changed: jukecord's own rows, unless the copy is to
// replace them, and tables of the names jukecord gives its own in a database it never made.
async function refuseHeld(sql: SqlExecutor, replace: boolean): Promise<void> {
  const version = await schemaVersionOf(sql);
  // An older schema has not every table: only those there are asked.
  const there = new Set(await tablesIn(sql));
  const ours = TABLES.map((table) => table.name).filter((name) => there.has(name));
  // A newer jukecord's is refused for that as it is opened, whatever it holds: nothing is changed there either.
  if (version > LATEST_SCHEMA) return;
  if (version > 0 && !replace) {
    const held = await tablesWithRows(sql, ours);
    if (held.length > 0) throw holdsData(held);
  }
  // A server's is refused as its tables are made, where a start stopped halfway is told from another program's.
  if (version === 0 && sql.dialect === 'sqlite' && ours.length > 0)
    throw new StoreError(
      `the database already has tables jukecord did not make (${ours.join(', ')}); give jukecord an empty database`,
    );
}

// The copy itself, once the target is had (see copyInto).
async function copyHeld(
  source: Store,
  asked: DatabaseAddress,
  made: string | null,
  options: CopyIntoOptions,
): Promise<CopyIntoReport> {
  // The target as the address names it, then as its server says it is once it answers.
  let to = asked;
  // A SQLite target this copy made, with its log files: removed when the copy fails.
  const unmake = () => {
    if (made !== null)
      for (const part of ['', '-wal', '-shm', '-journal']) fs.rmSync(`${made}${part}`, { force: true });
  };
  let opened: Store | null = null;
  try {
    // A SQLite file that is there is looked at through a connection that only reads: opened to be written, its journal
    // and its mode are set before anything could refuse it.
    if (to.kind === 'sqlite' && made === null) {
      const reading = await openExecutor(to, { readOnly: true });
      try {
        await refuseHeld(reading, options.replace === true);
      } finally {
        await reading.close();
      }
    }
    const sql = await openExecutor(to, { waitMs: options.waitMs, pool: options.pool });
    // Named from here on as its server says it is (see namedByServer).
    to = namedByServer(to, sql.server);
    // What each server says it is, before anything is made in the target: emptying it for the copy would empty the
    // source. (A SQLite file is told apart by the caller before this, by its device and inode.)
    const theirs = to.kind === 'sqlite' || sql.dialect !== source.sql.dialect ? null : await identityOf(sql);
    if (theirs !== null && theirs === (await identityOf(source.sql))) await sql.close();
    else {
      if (to.kind !== 'sqlite') {
        try {
          await refuseHeld(sql, options.replace === true);
        } catch (error) {
          // Its connections are not left open behind the refusal.
          await sql.close();
          throw error;
        }
      }
      opened = await Store.open(sql);
    }
  } catch (error) {
    unmake();
    // A user that may not make jukecord's tables there, a full disk: said with what to do, as jukecord's start says it.
    throw about(`the target, ${describeAddress(to)}`, databaseRefusal(error, to) ?? error);
  }
  if (!opened) throw new StoreError('the source and the target are the same database');
  const target = opened;
  try {
    // Every row, in the target's one transaction; what it held is emptied first only when it is to be replaced.
    const report = await copyStore(source, target, options).catch(async (error: unknown) => {
      await target.close();
      unmake();
      throw about(`copying into ${describeAddress(to)}`, error);
    });
    // A SQLite file copied into holds the data again: a note of its data gone elsewhere is no longer so.
    if (to.kind === 'sqlite') clearCopiedOut(to.file);
    // What the caller does once a copy went through, with the target as its server says it is (a note of leaving).
    options.copied?.(to);
    return { ...report, to };
  } finally {
    await target.close();
  }
}

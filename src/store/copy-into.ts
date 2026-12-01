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
 */
import fs from 'node:fs';
import type { DatabaseAddress } from './address.ts';
import { describeAddress } from './address.ts';
import { type CopyOptions, type CopyReport, copyStore } from './copy.ts';
import { lockFileOf, takeDatabase } from './hold.ts';
import { identityOf } from './identity.ts';
import { ConnectionError, pause } from './network.ts';
import { openExecutor } from './open.ts';
import { databaseRefusal } from './refusals.ts';
import { StoreError } from './sql.ts';
import { Store } from './store.ts';

/** How a copy into a database is made. */
export interface CopyIntoOptions extends CopyOptions {
  /** Connections at most to a server target. */
  readonly pool: number;
  /** How long a server that does not answer yet is waited for (a target's hold and connections alike). */
  readonly waitMs: number;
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
): Promise<CopyReport> {
  const made = to.kind === 'sqlite' && !fs.existsSync(to.file) ? to.file : null;
  const hold = await takeTarget(to, options.waitMs);
  try {
    const source = await open();
    try {
      return await copyHeld(source.store, to, made, options);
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

// The copy itself, once the target is had (see copyInto).
async function copyHeld(
  source: Store,
  to: DatabaseAddress,
  made: string | null,
  options: CopyIntoOptions,
): Promise<CopyReport> {
  // A SQLite target this copy made, with its log files: removed when the copy fails.
  const unmake = () => {
    if (made !== null)
      for (const part of ['', '-wal', '-shm', '-journal']) fs.rmSync(`${made}${part}`, { force: true });
  };
  let opened: Store | null = null;
  try {
    const sql = await openExecutor(to, { waitMs: options.waitMs, pool: options.pool });
    // What each server says it is, before anything is made in the target: emptying it for the copy would empty the
    // source. (A SQLite file is told apart by the caller before this, by its device and inode.)
    const theirs = to.kind === 'sqlite' || sql.dialect !== source.sql.dialect ? null : await identityOf(sql);
    if (theirs !== null && theirs === (await identityOf(source.sql))) await sql.close();
    else opened = await Store.open(sql);
  } catch (error) {
    unmake();
    // A user that may not make jukecord's tables there, a full disk: said with what to do, as jukecord's start says it.
    throw about(`the target, ${describeAddress(to)}`, databaseRefusal(error, to) ?? error);
  }
  if (!opened) throw new StoreError('the source and the target are the same database');
  const target = opened;
  try {
    // Every row, in the target's one transaction; what it held is emptied first only when it is to be replaced.
    return await copyStore(source, target, options).catch(async (error: unknown) => {
      await target.close();
      unmake();
      throw about(`copying into ${describeAddress(to)}`, error);
    });
  } finally {
    await target.close();
  }
}

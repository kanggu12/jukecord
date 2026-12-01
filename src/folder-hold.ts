/**
 * One jukecord per data folder. Two on one folder (a second copy unpacked beside the first, started on another port)
 * both ran: each restored and drove the same queues, evicted the other's cache files and wrote the daily backup twice.
 * The second is refused now, naming the folder and the one that runs there; `jukecord restore` holds the folder the
 * same way while it puts a backup back, and a jukecord that starts meanwhile waits for it.
 *
 * The hold is a lock of the operating system's on a small SQLite file in the data folder (jukecord.lock), which SQLite
 * takes for it, as store/hold.ts does for a database: the holder keeps a write begun on it (a reserved lock: nobody
 * else may begin one, everyone may still read), after writing in it which process holds it and why. The system lets a
 * process's locks go when it ends, a crash included, so a hold is never left behind to clear by hand.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** The hold's file in the data folder. */
export const HOLD_FILE = 'jukecord.lock';

/** Who holds a data folder: a running jukecord, or a restore putting a backup back. */
export interface Holder {
  readonly pid: number;
  readonly what: 'jukecord' | 'restore';
  /** Where that jukecord listens ("127.0.0.1:8795"), or null. */
  readonly listen: string | null;
  /** When it took the folder (milliseconds since the epoch), or null when its row does not say. */
  readonly since: number | null;
}

/** A data folder held by this process, until release (or until the process ends). */
export interface FolderHold {
  release(): void;
}

/** The folder is held by another process (or its hold could not be read: then `holder` is null). */
export class FolderHeld extends Error {
  override name = 'FolderHeld';
  readonly holder: Holder | null;
  readonly folder: string;
  constructor(folder: string, holder: Holder | null) {
    super(heldMessage(folder, holder));
    this.folder = folder;
    this.holder = holder;
  }
}

// Whether a process of this number runs (a hold's row may name one that ended since: its lock went with it).
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Not allowed to signal it (another user's): it runs all the same.
    return (error as { code?: unknown }).code === 'EPERM';
  }
}

/** What a second jukecord, or a restore, is told about a data folder another holds. */
export function heldMessage(folder: string, holder: Holder | null): string {
  // Its number when it still runs (a row of a process that ended says nothing), and where it listens.
  const who =
    holder && running(holder.pid)
      ? holder.what === 'restore'
        ? `a restore (pid ${holder.pid})`
        : `another jukecord (pid ${holder.pid}${holder.listen ? `, on ${holder.listen}` : ''})`
      : 'another jukecord';
  return `${who} runs on the data folder ${folder}: stop it, or give this one a data folder of its own (JUKECORD_DATA_DIR) and a port of its own (JUKECORD_PORT)`;
}

// Whether SQLite said the lock is someone else's (SQLITE_BUSY).
function busy(error: unknown): boolean {
  return (error as { errcode?: unknown } | null)?.errcode === 5 || /database is locked/i.test(String(error));
}

// The row the holder wrote, read while it holds the file (a reserved lock lets others read).
function readHolder(db: DatabaseSync): Holder | null {
  try {
    const row = db.prepare('SELECT * FROM holder LIMIT 1').get() as
      | { pid?: unknown; what?: unknown; listen?: unknown; since?: unknown }
      | undefined;
    if (!row || typeof row.pid !== 'number') return null;
    return {
      pid: row.pid,
      what: row.what === 'restore' ? 'restore' : 'jukecord',
      listen: typeof row.listen === 'string' && row.listen ? row.listen : null,
      since: typeof row.since === 'number' ? row.since : null,
    };
  } catch {
    // No row yet (the holder is between taking the file and writing it), or no table: nothing known of it.
    return null;
  }
}

/**
 * Who holds a data folder now, without taking or waiting for anything (a read, which the holder's lock lets through):
 * the process that holds it while it runs, or null when none does (no file, no row, or the process named has ended).
 * What the command asks to tell a jukecord that is starting from one that is not running.
 */
export function holderOf(folder: string): Holder | null {
  const file = path.join(folder, HOLD_FILE);
  if (!fs.existsSync(file)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true, timeout: 0 });
    const holder = readHolder(db);
    return holder && running(holder.pid) ? holder : null;
  } catch {
    // Not readable now (a holder writing its row this very moment, a file of another user): not known.
    return null;
  } finally {
    db?.close();
  }
}

/**
 * Whether the data folder was held and is held no more: its hold's file names a process that has ended, and none runs
 * on it now. A folder nobody ever held (a first start to come, or one on a disk whose files cannot be locked, where
 * jukecord runs without a hold) is not: what runs there cannot be told from the hold. Nothing is taken or waited for.
 */
export function heldBefore(folder: string): boolean {
  const file = path.join(folder, HOLD_FILE);
  if (!fs.existsSync(file)) return false;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true, timeout: 0 });
    // The row its last holder wrote, which stays after that process ends (its lock goes with it, the row does not).
    const holder = readHolder(db);
    return holder !== null && !running(holder.pid);
  } catch {
    // Not readable now (a holder writing its row this very moment): not known, so not said to be over.
    return false;
  } finally {
    db?.close();
  }
}

/**
 * Holds a data folder for this process (a jukecord, or a restore), or throws FolderHeld naming who holds it. `wait`
 * waits (polling each `everyMs`) while a restore holds it, as a jukecord starting during one does; `said` hears that it
 * waits, once. A folder whose file cannot be locked at all (a network share without locks) is not held, and says why
 * through `cannot`: one jukecord per folder is then the host's to keep.
 */
export async function holdDataFolder(
  folder: string,
  me: { readonly what: Holder['what']; readonly listen?: string | null },
  options: {
    readonly wait?: boolean;
    readonly everyMs?: number;
    readonly said?: (holder: Holder | null) => void;
    readonly cannot?: (reason: string) => void;
  } = {},
): Promise<FolderHold> {
  const file = path.join(folder, HOLD_FILE);
  let waited = false;
  for (;;) {
    let db: DatabaseSync;
    try {
      const made = !fs.existsSync(file);
      // No waiting inside SQLite: a held file is said at once, and waited for here when it should be.
      db = new DatabaseSync(file, { timeout: 0 });
      // Only this user's, as everything else in the data folder (it says which process runs there).
      if (made && process.platform !== 'win32') fs.chmodSync(file, 0o600);
    } catch (error) {
      options.cannot?.(error instanceof Error ? error.message : String(error));
      return { release: () => {} };
    }
    try {
      // Taken: nobody else holds it. Then this process's row, written and committed for others to read, and the hold
      // begun again for good. Another that took it in between holds it: this one is refused (or waits) as below.
      db.exec('BEGIN IMMEDIATE');
      // Made anew each time: the row's shape is this jukecord's, whatever an older one left in the file.
      db.exec('DROP TABLE IF EXISTS holder');
      db.exec('CREATE TABLE holder (pid INTEGER NOT NULL, what TEXT NOT NULL, listen TEXT, since INTEGER)');
      db.prepare('INSERT INTO holder (pid, what, listen, since) VALUES (?, ?, ?, ?)').run(
        process.pid,
        me.what,
        me.listen ?? null,
        Date.now(),
      );
      // The commit waits a moment for a reader of the row (one being refused) to let go.
      db.exec('PRAGMA busy_timeout = 2000');
      db.exec('COMMIT');
      db.exec('PRAGMA busy_timeout = 0');
      db.exec('BEGIN IMMEDIATE');
      return {
        release: () => {
          try {
            db.exec('ROLLBACK');
          } catch {
            // Already ended.
          }
          db.close();
        },
      };
    } catch (error) {
      if (!busy(error)) {
        db.close();
        options.cannot?.(error instanceof Error ? error.message : String(error));
        return { release: () => {} };
      }
      const holder = readHolder(db);
      db.close();
      // A restore is waited for by a jukecord that starts meanwhile; anything else is refused.
      if (!options.wait || holder?.what !== 'restore') throw new FolderHeld(folder, holder);
      if (!waited) options.said?.(holder);
      waited = true;
      await new Promise((resolve) => setTimeout(resolve, options.everyMs ?? 1000));
    }
  }
}

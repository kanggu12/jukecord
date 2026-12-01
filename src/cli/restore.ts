/**
 * `jukecord restore <file>`: puts a backup back, for jukecord run without Docker (the release's programs, a checkout),
 * as the front door's `./jukecord restore` does with Compose. It works on the data folder and the database themselves,
 * not through jukecord's HTTP API, so it runs while jukecord is stopped, and it is refused while one runs there:
 *
 * 1. The file is checked first, whole (SQLite's quick check, and jukecord's tables in it): a file that is not a whole
 *    jukecord backup changes nothing.
 * 2. The data folder is made when it is not there yet (a restore before the first start, on a new machine), for this
 *    user alone, and held for the restore (folder-hold.ts): a jukecord running there refuses it, and one started
 *    meanwhile waits for the restore to end.
 * 3. The database jukecord uses gets the backup. The data folder's SQLite file: the file now there is kept beside it as
 *    jukecord.db.before-restore-<time> (its write-ahead log folded into it first), and the backup is copied in its
 *    place. A database server: what it holds is copied into jukecord-before-restore-<time>.db in the data folder
 *    first, then the backup into the database in one transaction (jukecord db copy --replace: all of it, or nothing).
 *
 * Exit codes, as the other commands': 0 done, 1 refused (a file that is not a whole backup, jukecord runs there, the
 * database refused, a full disk), 2 a typing mistake (no file named, or none there) or a data folder that cannot be
 * made or written, 3 the database did not answer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ConfigError } from '../config.ts';
import { FolderHeld, holdDataFolder } from '../folder-hold.ts';
import { commandHere, commandWord } from '../reach.ts';
import { supervisorOf } from '../settings/restart.ts';
import { dataFolderProblem } from '../start-failure.ts';
import { type DatabaseAddress, describeAddress } from '../store/address.ts';
import { takeDatabase } from '../store/hold.ts';
import { ConnectionError } from '../store/network.ts';
import { clearCopiedOut } from '../store/note.ts';
import { StoreError } from '../store/sql.ts';
import { copy, hostConfig } from './db.ts';

/**
 * The help of the command, as `jukecord help restore` prints it: `word` is the command as its host types it there
 * (commandWord: ./jukecord with the front door and the programs), where a bare jukecord was written.
 */
export function restoreHelp(word = commandWord()): string {
  return [
    `Usage: ${word} restore <file>`,
    '  Put a backup back into the database jukecord uses, while jukecord is stopped (what it held is kept beside it).',
  ].join('\n');
}

/** A mistake in the words (no file named, or none there): exit code 2. */
class Usage extends Error {
  override name = 'Usage';
}

/** A file that is not a whole backup: refused, exit code 1, as the other commands' refusals (it was said as 2). */
class NotABackup extends Error {
  override name = 'NotABackup';
}

// The first bytes of every SQLite database.
const SQLITE_HEADER = 'SQLite format 3\0';

// Whether a file is a whole jukecord backup, or why not: an SQLite database (its first bytes), whole (its quick check),
// with jukecord's tables (its tracks table).
function backupProblem(file: string): string | null {
  const head = Buffer.alloc(SQLITE_HEADER.length);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (head.toString('latin1') !== SQLITE_HEADER) return 'not an SQLite database';
  let db: DatabaseSync | null = null;
  try {
    // Only read: the backup itself is left exactly as it is.
    db = new DatabaseSync(file, { readOnly: true });
    const check = db.prepare('PRAGMA quick_check').get() as { quick_check?: unknown } | undefined;
    if (check?.quick_check !== 'ok') return String(check?.quick_check ?? 'no answer to its check');
    const tracks = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tracks'").get();
    return tracks ? null : 'it has no jukecord tables';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    db?.close();
  }
}

// The time in a saved file's name: UTC, with no characters a file name may not hold ("20261201T031000Z").
function stampOf(now: Date): string {
  return now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
}

// Puts a backup in a SQLite file's place: the file there now is kept (its write-ahead log folded in), the backup is
// copied beside it under another name and then renamed into place, so a stop halfway leaves one database or the
// other. Returns where the old one went, or null when there was none.
function swapFile(target: string, backup: string, stamp: string): string | null {
  const saved = `${target}.before-restore-${stamp}`;
  const incoming = `${target}.restoring`;
  fs.copyFileSync(backup, incoming);
  // Only jukecord's user may read it, as every database jukecord makes (it holds logins and tokens).
  if (process.platform !== 'win32') fs.chmodSync(incoming, 0o600);
  let kept: string | null = null;
  if (fs.existsSync(target)) {
    // What the write-ahead log still holds goes into the file first, so the file kept is the whole database.
    const db = new DatabaseSync(target);
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      db.close();
    }
    kept = saved;
  }
  for (const part of ['', '-wal', '-shm']) {
    if (fs.existsSync(`${target}${part}`)) fs.renameSync(`${target}${part}`, `${saved}${part}`);
  }
  fs.renameSync(incoming, target);
  // The file holds the backup's data now: a note of its data copied elsewhere is no longer so (store/note.ts).
  clearCopiedOut(target);
  return kept;
}

/** Runs `jukecord restore <file>` (the words after "restore"); returns the exit code. */
export async function runRestore(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  print: (text: string, error?: boolean) => void,
  now: () => Date = () => new Date(),
): Promise<number> {
  const failed = (message: string): void => print(`jukecord restore: ${message}`, true);
  try {
    if (args.length !== 1 || !args[0]) throw new Usage(`which backup? ${commandWord(env)} restore <file>`);
    // A relative name is taken from where the command was typed, as any program takes one.
    const file = path.resolve(args[0]);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile())
      throw new Usage(`${file} is not there; nothing was changed`);
    const problem = backupProblem(file);
    if (problem !== null)
      throw new NotABackup(`${file} is not a whole jukecord backup (${problem}); nothing was changed`);
    const config = hostConfig(env);
    const address: DatabaseAddress = config.database.address;
    // The data folder, made when it is not there yet (a backup put back before the first start) and written once, as
    // jukecord's start does: without it the folder's hold was given up without a word and the copy failed on a raw
    // ENOENT. One that cannot be made or written is said as itself, a setting's mistake but for a full disk.
    const unusable = dataFolderProblem(config.dataDir);
    if (unusable) {
      failed(`${unusable.message}; nothing was changed`);
      return unusable.setting ? 2 : 1;
    }
    // The data folder held for the restore: refused while a jukecord runs there.
    let folder: Awaited<ReturnType<typeof holdDataFolder>>;
    try {
      folder = await holdDataFolder(
        config.dataDir,
        { what: 'restore' },
        {
          // A folder whose file cannot be locked at all (a network share without locks): said, and the restore goes
          // on, as jukecord starts there all the same; keeping jukecord off it meanwhile is then the host's to do.
          cannot: (reason) =>
            print(
              `jukecord restore: the data folder cannot be held, which keeps jukecord from starting on it meanwhile (${reason}); restoring all the same`,
              true,
            ),
        },
      );
    } catch (error) {
      if (!(error instanceof FolderHeld)) throw error;
      const holder = error.holder;
      const who =
        holder?.what === 'restore' ? 'another restore runs' : `jukecord runs${holder ? ` (pid ${holder.pid})` : ''}`;
      // How it is stopped where this runs: the release's launcher has a word for it, a terminal has Ctrl+C.
      const typed = commandHere({ supervisor: supervisorOf(config.supervisor, env) });
      const how = holder?.what === 'restore' ? '' : typed.open ? ` (${typed.command} down)` : ' (Ctrl+C where it runs)';
      failed(`${who} on the data folder ${config.dataDir}: stop it first${how}, then restore; nothing was changed`);
      return 1;
    }
    try {
      const stamp = stampOf(now());
      if (address.kind === 'sqlite') {
        // The file itself, taken alone as a copy into it is: a jukecord of another data folder named it too.
        const hold = fs.existsSync(address.file) ? await takeDatabase(address) : null;
        let kept: string | null;
        try {
          kept = swapFile(address.file, file, stamp);
        } finally {
          await hold?.release();
        }
        print(`restored ${file}${kept ? ` (the database before it: ${kept})` : ''}`);
        return 0;
      }
      // A server: what it holds now, saved beside the data as a backup file, unless it holds no jukecord data yet.
      const saved = path.join(config.dataDir, `jukecord-before-restore-${stamp}.db`);
      let kept: string | null = saved;
      try {
        await copy(address, { kind: 'sqlite', file: saved }, false, config.dataDir, false);
      } catch (error) {
        if (!(error instanceof StoreError) || !/holds no jukecord data/.test(error.message)) throw error;
        kept = null;
      }
      // The backup into the database, in one transaction: all of it, or the database as it was. Named as its server
      // says it is, as db status and db copy name it (a MariaDB reached by mysql:// was said here as MySQL).
      const copied = JSON.parse(await copy({ kind: 'sqlite', file }, address, true, config.dataDir, true)) as {
        to?: string;
      };
      const into = copied.to ?? describeAddress(address);
      print(`restored ${file} into ${into}${kept ? ` (what it held before: ${kept})` : ''}`);
      return 0;
    } finally {
      folder.release();
    }
  } catch (error) {
    if (error instanceof Usage || error instanceof ConfigError) {
      failed(error.message);
      return 2;
    }
    // Refused, as a refusal is: the file was found, and it is not a backup.
    if (error instanceof NotABackup) {
      failed(error.message);
      return 1;
    }
    if (error instanceof ConnectionError) {
      failed(error.message);
      return error.transient ? 3 : 1;
    }
    failed(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

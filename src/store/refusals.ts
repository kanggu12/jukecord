/**
 * A database that cannot be used, said in one sentence with what to do: a SQLite file that is no database, is damaged,
 * cannot be opened or written, or sits on a full disk; a database server whose user may not make jukecord's tables.
 * These ended a first start on Node's stack trace; each is now a StoreError, which the start says as "jukecord cannot
 * use its database" with the reason (and `jukecord db` as a refusal), as the database's other refusals are.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formatSize } from '../util/units.ts';
import { type DatabaseAddress, realFile, type ServerAddress } from './address.ts';
import { StoreError } from './sql.ts';

// SQLite's primary result codes (an extended code carries one in its low byte: SQLITE_IOERR_WRITE is 778, 10 + 3 << 8).
const READONLY = 8;
const IOERR = 10;
const CORRUPT = 11;
const FULL = 13;
const CANTOPEN = 14;
const NOTADB = 26;

/** The room left on the disk under a path, in words ("272.0 KiB free"), or null when it cannot be read. */
export function freeSpace(where: string): string | null {
  try {
    const disk = fs.statfsSync(where);
    return `${formatSize(disk.bavail * disk.bsize)} free`;
  } catch {
    return null;
  }
}

/** The user this process runs as, by name where the system has one for it (a container's may have only a number). */
export function thisUser(): string {
  try {
    return os.userInfo().username;
  } catch {
    // No entry of the system's for this user's number: the number.
    return `with the number ${process.getuid?.() ?? '?'}`;
  }
}

// SQLite's result code of an error of Node's driver, or null for any other error.
function sqliteCode(error: unknown): number | null {
  const fields = error as { code?: unknown; errcode?: unknown } | null;
  if (fields?.code !== 'ERR_SQLITE_ERROR' || typeof fields.errcode !== 'number') return null;
  // The primary code: the extended ones keep it in their low byte.
  return fields.errcode & 0xff;
}

/**
 * What a SQLite file's error means, with what to do, or null for an error that is not one of these. `file` is the
 * database's path, which the driver's words leave out.
 */
export function sqliteRefusal(error: unknown, file: string): StoreError | null {
  const code = sqliteCode(error);
  // A disk that filled up is told by Node too (ENOSPC), from a write of jukecord's own beside SQLite's.
  const full = code === FULL || (error as { code?: unknown } | null)?.code === 'ENOSPC';
  if (full) {
    // The disk the file is really on, behind a link to it.
    const free = freeSpace(path.dirname(realFile(file)));
    return new StoreError(
      `the disk under ${file} is full${free ? ` (${free})` : ''}: free some space and start jukecord again`,
      { cause: error },
    );
  }
  if (code === NOTADB) {
    return new StoreError(
      `${file} is not a SQLite database: move it away and jukecord makes a new one, or put a backup in its place`,
      { cause: error },
    );
  }
  if (code === CORRUPT) {
    return new StoreError(`${file} is damaged (${(error as Error).message}): put a backup in its place`, {
      cause: error,
    });
  }
  if (code === CANTOPEN || code === READONLY) {
    // Who may not do what: the file itself, or its folder (SQLite writes its journal beside the file).
    const folder = path.dirname(file);
    const writable = (target: string) => {
      try {
        fs.accessSync(target, fs.constants.R_OK | fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    };
    const which = fs.existsSync(file) && !writable(file) ? file : !writable(folder) ? `the folder ${folder}` : file;
    return new StoreError(
      `the user ${thisUser()} may not write ${which}: give it to that user (chown), or run jukecord as the user that made it`,
      { cause: error },
    );
  }
  if (code === IOERR) {
    return new StoreError(`${file} cannot be read or written (${(error as Error).message}): is its disk failing?`, {
      cause: error,
    });
  }
  return null;
}

// PostgreSQL's SQLSTATE for a right the user does not have, and MySQL's and MariaDB's numbers for the same: a table
// command, a database, a command of the server's (ER_TABLEACCESS_DENIED_ERROR, ER_DBACCESS_DENIED_ERROR,
// ER_SPECIFIC_ACCESS_DENIED_ERROR).
const PG_NO_RIGHT = '42501';
const MYSQL_NO_RIGHT = new Set([1142, 1044, 1227]);

/**
 * What a server's refusal of a statement for want of a right means, with what to do, or null for another error: the
 * user may not make jukecord's tables (or its schema). Said with the user and the database, and the statement that
 * gives the right, as installing has it (a database the user owns; every right on it for MySQL and MariaDB).
 */
export function rightsRefusal(error: unknown, address: ServerAddress): StoreError | null {
  const fields = error as { code?: unknown; errno?: unknown } | null;
  if (address.kind === 'postgres') {
    if (fields?.code !== PG_NO_RIGHT) return null;
    const schema = address.schema ?? 'public';
    return new StoreError(
      `the user ${address.user} may not make jukecord's tables in schema ${schema} of database ${address.database} (${(error as Error).message}): make it the database's owner (ALTER DATABASE ${address.database} OWNER TO ${address.user})`,
      { cause: error },
    );
  }
  if (typeof fields?.errno !== 'number' || !MYSQL_NO_RIGHT.has(fields.errno)) return null;
  return new StoreError(
    `the user ${address.user} may not make jukecord's tables in database ${address.database} (${(error as Error).message}): give it every right on it (GRANT ALL PRIVILEGES ON ${address.database}.* TO '${address.user}'@'%')`,
    { cause: error },
  );
}

/** What a database's error at its opening means (see sqliteRefusal and rightsRefusal), or null for another error. */
export function databaseRefusal(error: unknown, address: DatabaseAddress): StoreError | null {
  // Already said in jukecord's words.
  if (error instanceof StoreError) return null;
  return address.kind === 'sqlite' ? sqliteRefusal(error, address.file) : rightsRefusal(error, address);
}

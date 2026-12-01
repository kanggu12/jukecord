/**
 * Which database a connection reaches, as its server says it: one answer for one database, however an address spells
 * the way to it (a host name or its address, a proxy, a schema named or left to the server, a link to a SQLite file).
 *
 * An address alone can only say whether two are written alike. `.../jk` and `.../jk?schema=public` are one schema
 * where the server's default is public, and two where a schema named after the user comes first, which only the
 * server knows; `?schema=Music` is the schema music, as PostgreSQL folds a name that is not quoted. Each place that
 * asked had an answer of its own (the holds keyed their locks by the address as written, a copy compared the
 * addresses, a move asked the servers), and they disagreed: two jukecords took one schema for two and both acted on
 * it, and a copy got in beside one of them. So every one of them asks here: the holds key their locks by what their
 * own connection is told (store/hold.ts), the acting hold's record names the database by it, and a copy and a move
 * tell the database in use from another by it (store/copy-into.ts, settings/move.ts). A SQLite file's locks are beside
 * the file it really is (address.ts realFile).
 */
import fs from 'node:fs';
import type { SqlExecutor } from './sql.ts';
import { SqliteExecutor } from './sqlite.ts';

/**
 * What PostgreSQL says a connection reaches, as the columns of a SELECT (the holds ask more in the same statement):
 * when the server started (to the microsecond: two servers' databases may have the same number), the database's
 * number, and the schema its tables are in (current_schema(): the first of the search path that is there, null while
 * none is).
 */
export const POSTGRES_IDENTITY = `pg_postmaster_start_time()::text AS started,
       (SELECT oid::text FROM pg_database WHERE datname = current_database()) AS id,
       current_schema() AS schema`;

/**
 * What MySQL and MariaDB say a connection reaches, as the columns of a SELECT: when the server started (the second, in
 * the high bits of UUID_SHORT, with the server's id), its host name, port and data folder, the database, and whether
 * the server takes a database's name without regard to case.
 */
export const MYSQL_IDENTITY = `UUID_SHORT() >> 24 AS started, @@hostname AS host, @@port AS port,
       @@datadir AS dir, DATABASE() AS db, @@lower_case_table_names AS folded`;

/** A database as its server says it (see the module comment). */
export interface ServerIdentity {
  /** The database itself, one string for one database: a copy compares it, the acting hold's record keeps it. */
  readonly id: string;
  /**
   * What the holds key their locks by, within the server: PostgreSQL's schema (its locks are the database's own
   * already), MySQL's database (its named locks are the whole server's).
   */
  readonly key: string;
  /**
   * When the server started, as it says it: a session of the server's is told apart from one of a server started
   * since (MySQL and MariaDB count their connections' ids from the start again).
   */
  readonly started: string;
}

/**
 * A server's answer to POSTGRES_IDENTITY or MYSQL_IDENTITY, as an identity. `named` is the schema the address names:
 * the key while the server says none (a schema not made yet, on a connection of a copy that makes it), folded to lower
 * case as PostgreSQL folds it.
 */
export function identityFrom(
  kind: 'postgres' | 'mysql',
  row: Readonly<Record<string, unknown>> | undefined,
  named: string | null = null,
): ServerIdentity {
  // No row is no answer at all: said as the server's failure, where the caller handles one.
  if (!row) throw new Error('the database server did not say which database this is');
  const started = String(row.started);
  if (kind === 'postgres') {
    // The schema the server says, or the one the address names while it is not there yet ('' for none at all).
    const schema = typeof row.schema === 'string' ? row.schema : (named ?? '').toLowerCase();
    return { id: `postgres ${started} ${String(row.id)} ${schema}`, key: schema, started };
  }
  // A server that takes names without regard to case (lower_case_table_names 1 or 2) has one database for "Music"
  // and "music": keyed in lower case, so both are one.
  const database = String(row.db);
  const key = Number(row.folded) > 0 ? database.toLowerCase() : database;
  return {
    id: `mysql ${started} ${String(row.host)} ${String(row.port)} ${String(row.dir)} ${key}`,
    key,
    started,
  };
}

/**
 * What the database an executor reaches is (see the module comment): a SQLite file's device and inode (a link to it
 * and the file are one, so are two hard links), a server's identity. Null when it cannot be told (a database in
 * memory, a server that would not say).
 */
export async function identityOf(sql: SqlExecutor): Promise<string | null> {
  try {
    if (sql instanceof SqliteExecutor) return fileIdentity(sql.file);
    // The same question the holds ask on their own connections, so both say one thing of one database.
    const kind = sql.dialect === 'postgres' ? 'postgres' : 'mysql';
    const row = await sql.get(`SELECT ${kind === 'postgres' ? POSTGRES_IDENTITY : MYSQL_IDENTITY}`);
    return identityFrom(kind, row).id;
  } catch {
    // Not said: taken for another database by whoever asked (a copy then goes on as between two).
    return null;
  }
}

/** A SQLite file's identity (see identityOf) without opening it, or null when it is not there or in memory. */
export function fileIdentity(file: string): string | null {
  if (file === ':memory:') return null;
  try {
    const stat = fs.statSync(file);
    return `sqlite ${stat.dev} ${stat.ino}`;
  } catch {
    return null;
  }
}

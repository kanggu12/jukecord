/**
 * The copy of a whole database into another, of the same kind or not: `jukecord db copy` (moving to PostgreSQL, back
 * to SQLite), the backups of a server database (a SQLite file, the kind SQLite's own backups are, so any backup goes
 * back into any database), and a restore into one.
 *
 * The source is read as one moment's view (a snapshot transaction: what it held when the copy began, whatever jukecord
 * writes there meanwhile), table by table in the order of their foreign keys, a page of rows at a time by the table's
 * key. The target is written in one transaction, in batches of rows: a copy that fails leaves the target as it was. A
 * target that holds data is refused unless it is to be replaced, and then emptied first, in that same transaction. Ids
 * are copied as they are, and each table's next id in the target comes after every id the source ever gave, the removed
 * rows' included (a queue item's id is never given again, see schema.ts): the source's counter (SQLite's
 * sqlite_sequence, PostgreSQL's identity, MySQL's AUTO_INCREMENT) is carried over, and the target's set past it and
 * past every id copied. Set only past the ids copied, the next queue item after a move took the id of one played just
 * before, and a panel or a script holding that id acted on another track. The rows of each table are counted in the
 * target before the commit, against those read.
 */
import { TABLES, type Table } from './schema.ts';
import { type SqlExecutor, type SqlRow, type SqlValue, StoreError } from './sql.ts';
import type { Store } from './store.ts';

export interface CopyOptions {
  /** Empty a target that holds data first; without it such a target is refused (nothing is changed). */
  readonly replace?: boolean;
  /** Rows read from the source at a time (500 by default). */
  readonly page?: number;
  /**
   * Hears how far the copy is after each page written: the rows copied of all there are (counted in the source's one
   * moment first), and the table being copied.
   */
  readonly progress?: (done: { readonly rows: number; readonly total: number; readonly table: string }) => void;
  /** Ends the copy between two pages: the target's transaction is rolled back, so it holds what it held. */
  readonly signal?: AbortSignal;
}

/** What a copy did. */
export interface CopyReport {
  /** Each table, in the order copied, with its rows. */
  readonly tables: readonly { readonly name: string; readonly rows: number }[];
  /** The rows of every table. */
  readonly rows: number;
  /** How long it took, in milliseconds. */
  readonly ms: number;
}

// Rows read at a time: a few hundred kilobytes in memory, and few enough round trips for a database of a million rows.
const PAGE = 500;

// The most a batch of rows written at once may hold, about: MariaDB takes 16 MiB in one packet by default, and a
// track's lyrics may be 64,000 characters of four bytes each.
const BATCH_BYTES = 4 * 1024 * 1024;

// The name the column that orders a table without an id is read under (SQLite's rowid, the servers' seq).
const ORDER = 'jk_order';

// The `?, ?, ?` of a row of values.
function marks(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

/** Copies every row of `from` into `to`; both are open at this jukecord's schema. */
export async function copyStore(from: Store, to: Store, options: CopyOptions = {}): Promise<CopyReport> {
  const started = performance.now();
  const page = options.page ?? PAGE;
  // The highest id each table of the source ever gave, read in the copy (see highestGiven).
  let given = new Map<string, number>();
  // One moment's view of the source for the whole copy, and one transaction of the target for all of it.
  const tables = await from.transaction(
    () =>
      to.transaction(async () => {
        await clear(to, options.replace === true);
        // Every row there is to copy, counted in the same moment's view, when someone follows the copy.
        let total = 0;
        if (options.progress) {
          for (const table of TABLES)
            total += Number((await from.sql.get(`SELECT COUNT(*) AS n FROM ${table.name}`))?.n);
        }
        let done = 0;
        const copied: { name: string; rows: number }[] = [];
        for (const table of TABLES) {
          const rows = await copyTable(from, to, table, page, (written) => {
            done += written;
            options.progress?.({ rows: done, total, table: table.name });
            // Stopped between pages: thrown inside both transactions, which roll back.
            options.signal?.throwIfAborted();
          });
          copied.push({ name: table.name, rows });
        }
        // Every row read is in the target, table by table, before anything is kept.
        for (const entry of copied) {
          const there = await to.sql.get(`SELECT COUNT(*) AS n FROM ${entry.name}`);
          if (Number(there?.n) !== entry.rows) {
            throw new StoreError(
              `${entry.name}: ${entry.rows} rows were read, but ${String(there?.n)} are in the target`,
            );
          }
        }
        // Read last, outside the moment's view as counters are: an id given while the rows were read counts too.
        given = await highestGiven(from);
        await countersPast(to, given);
        // Once more before any of it is kept: counting a large copy's rows takes a while too.
        options.signal?.throwIfAborted();
        return copied;
      }),
    { snapshot: true },
  );
  // MySQL's counters are set by statements that end a transaction by themselves: after the copy's, which is kept.
  await mysqlCountersPast(to, given);
  return {
    tables,
    rows: tables.reduce((sum, entry) => sum + entry.rows, 0),
    ms: Math.round(performance.now() - started),
  };
}

/** Which of jukecord's tables named in `tables` hold a row (the tables themselves must be there). */
export async function tablesWithRows(sql: SqlExecutor, tables: readonly string[]): Promise<string[]> {
  const held: string[] = [];
  for (const name of tables) if (await sql.get(`SELECT 1 AS found FROM ${name} LIMIT 1`)) held.push(name);
  return held;
}

/** What a copy into a database that holds data is told, unless it is to replace it. */
export function holdsData(held: readonly string[]): StoreError {
  return new StoreError(
    `the target already holds jukecord's data (${held.join(', ')}); give --replace to empty it first`,
  );
}

// A target that holds data is refused, or emptied when it is to be replaced (the tables that refer to others first).
async function clear(to: Store, replace: boolean): Promise<void> {
  const held = await tablesWithRows(
    to.sql,
    TABLES.map((table) => table.name),
  );
  if (held.length === 0) return;
  if (!replace) throw holdsData(held);
  // PostgreSQL empties them all in one statement, which the references among them allow, as part of the transaction.
  // Deleted row by row, every row of a table others refer to was checked against each of them, which took longer than
  // a statement may for a large library (300,000 tracks: over 30 s on PostgreSQL 14), and a database move's last copy,
  // which always replaces, failed on it. The counters stay as they are (set past the copy's ids after it).
  if (to.sql.dialect === 'postgres') {
    await to.sql.run(`TRUNCATE ${TABLES.map((table) => table.name).join(', ')}`);
    return;
  }
  for (const table of [...TABLES].reverse()) await to.sql.run(`DELETE FROM ${table.name}`);
}

// How a table is read in pages: by its key, or (a table without an id that keeps its rows' order) by the column
// that keeps it, read under a name of its own.
function orderOf(store: Store, table: Table): { readonly columns: readonly string[]; readonly extra: string } {
  if (table.ordered)
    return { columns: [store.dialect.insertionOrder], extra: `, ${store.dialect.insertionOrder} AS ${ORDER}` };
  return { columns: table.key.map((column) => store.dialect.column(column)), extra: '' };
}

// Copies one table, a page at a time, and says how many rows it had; `wrote` hears each page's rows once written.
async function copyTable(
  from: Store,
  to: Store,
  table: Table,
  page: number,
  wrote: (rows: number) => void = () => {},
): Promise<number> {
  const order = orderOf(from, table);
  const columns = table.columns.map((column) => from.dialect.column(column)).join(', ');
  const select = `SELECT ${columns}${order.extra} FROM ${table.name}`;
  const ordered = `ORDER BY ${order.columns.join(', ')} LIMIT ${page}`;
  // The key of the last row of a page, from which the next page starts (a row's key is above it).
  let after: SqlValue[] | null = null;
  let total = 0;
  for (;;) {
    const rows: SqlRow[] =
      after === null
        ? await from.sql.all(`${select} ${ordered}`)
        : await from.sql.all(
            `${select} WHERE (${order.columns.join(', ')}) > (${marks(after.length)}) ${ordered}`,
            after,
          );
    if (rows.length === 0) break;
    await insertRows(to, table, rows);
    total += rows.length;
    wrote(rows.length);
    if (rows.length < page) break;
    const last = rows.at(-1) ?? {};
    after = table.ordered ? [last[ORDER] ?? null] : table.key.map((column) => last[column] ?? null);
  }
  return total;
}

// Writes rows into a table, a batch of them in each statement (at most BATCH_BYTES of values, about).
async function insertRows(to: Store, table: Table, rows: readonly SqlRow[]): Promise<void> {
  const columns = table.columns.map((column) => to.dialect.column(column)).join(', ');
  const row = `(${marks(table.columns.length)})`;
  let batch: SqlValue[][] = [];
  let bytes = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    await to.sql.run(`INSERT INTO ${table.name} (${columns}) VALUES ${batch.map(() => row).join(', ')}`, batch.flat());
    batch = [];
    bytes = 0;
  };
  for (const source of rows) {
    // The values in the columns' order; a column the source has no value for is null.
    const values = table.columns.map((column) => source[column] ?? null);
    // Text counted at four bytes a character (UTF-8's most), anything else at eight.
    const size = values.reduce<number>((sum, value) => sum + (typeof value === 'string' ? value.length * 4 : 8), 0);
    if (batch.length > 0 && bytes + size > BATCH_BYTES) await flush();
    batch.push(values);
    bytes += size;
  }
  await flush();
}

// The highest id each table that makes its own ever gave in a database, its removed rows' included, by the database's
// own counter (0 where it keeps none: SQLite's tables without AUTOINCREMENT give the highest id there is and one more).
async function highestGiven(store: Store): Promise<Map<string, number>> {
  const given = new Map<string, number>();
  const sql = store.sql;
  // MySQL answers the counters from statistics it keeps for a day unless told not to (MariaDB has none such).
  if (sql.dialect === 'mysql' && sql.server.product === 'MySQL')
    await sql.run('SET SESSION information_schema_stats_expiry = 0');
  for (const table of TABLES) {
    if (!table.identity) continue;
    let highest = 0;
    if (sql.dialect === 'sqlite') {
      // Kept for the tables made with AUTOINCREMENT (a queue's items), none for the others.
      highest = Number((await sql.get('SELECT seq FROM sqlite_sequence WHERE name = ?', [table.name]))?.seq ?? 0);
    } else if (sql.dialect === 'postgres') {
      // The identity's sequence: its last value, or none while it never gave one.
      const row = await sql.get(
        `SELECT COALESCE(pg_sequence_last_value(pg_get_serial_sequence('${table.name}', 'id')::regclass), 0) AS last`,
      );
      highest = Number(row?.last ?? 0);
    } else {
      // The next id AUTO_INCREMENT gives: the highest given is the one before it.
      const row = await sql.get(
        'SELECT AUTO_INCREMENT AS next FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
        [table.name],
      );
      highest = Math.max(0, Number(row?.next ?? 1) - 1);
    }
    given.set(table.name, Number.isFinite(highest) ? highest : 0);
  }
  return given;
}

// Each table's next id in the target past every id the source gave and every id copied, in the copy's transaction:
// PostgreSQL's identity, and SQLite's counter of the tables made with AUTOINCREMENT (the others give the highest id
// there is and one more by themselves). MySQL's after the transaction (mysqlCountersPast).
async function countersPast(to: Store, given: ReadonlyMap<string, number>): Promise<void> {
  for (const table of TABLES) {
    if (!table.identity) continue;
    const highest = given.get(table.name) ?? 0;
    if (to.sql.dialect === 'postgres') {
      // setval(sequence, past both, true): the next is the one after it; with neither, it starts again at 1.
      await to.sql.get(
        `SELECT setval(pg_get_serial_sequence('${table.name}', 'id'), GREATEST(COALESCE(MAX(id), 0), ?, 1),
                GREATEST(COALESCE(MAX(id), 0), ?) > 0) AS next
           FROM ${table.name}`,
        [highest, highest],
      );
    } else if (to.sql.dialect === 'sqlite' && highest > 0) {
      // Only a table made with AUTOINCREMENT reads the counter; the rows written moved it past the ids copied already.
      const kept = await to.sql.get(
        "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ? AND sql LIKE '%AUTOINCREMENT%'",
        [table.name],
      );
      if (!kept) continue;
      await to.sql.run('UPDATE sqlite_sequence SET seq = ? WHERE name = ? AND seq < ?', [highest, table.name, highest]);
      await to.sql.run(
        'INSERT INTO sqlite_sequence (name, seq) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = ?)',
        [table.name, highest, table.name],
      );
    }
  }
}

// MySQL's and MariaDB's AUTO_INCREMENT past every id the source gave: the rows written moved it past the ids copied,
// and a counter set lower than that is taken as the highest id there is and one more. Its statement ends a transaction
// by itself, so it runs after the copy's.
async function mysqlCountersPast(to: Store, given: ReadonlyMap<string, number>): Promise<void> {
  if (to.sql.dialect !== 'mysql') return;
  for (const table of TABLES) {
    const highest = given.get(table.name) ?? 0;
    if (!table.identity || highest <= 0) continue;
    await to.sql.exec(`ALTER TABLE ${table.name} AUTO_INCREMENT = ${Math.floor(highest) + 1}`);
  }
}

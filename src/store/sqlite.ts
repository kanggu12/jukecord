/**
 * The SQLite executor: one database file in the data directory (or ":memory:" for tests), opened with Node's built-in
 * driver.
 *
 * node:sqlite needs no native add-on, so the same code runs on amd64 and arm64 without a compiler in the image. The
 * driver is still marked experimental in Node 24, which is why it stays behind this one file: if its interface
 * changes, only this file changes.
 *
 * The driver is synchronous: a statement runs to its end the moment it is called. What keeps it safe behind the
 * asynchronous executor is a lock around the one connection. SQLite has one transaction per connection, and a
 * transaction now spans awaits (a repository method writes, waits for the answer, writes again); while one is open,
 * every statement from outside it and every other transaction waits for its end, so nothing ever lands inside someone
 * else's transaction. The code inside it finds it through AsyncLocalStorage and runs on it at once.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { Lock } from '../util/lock.ts';
import { realFile } from './address.ts';
import {
  type DatabaseServer,
  type ExecutorOptions,
  type ExecutorReport,
  type RunResult,
  refuseNul,
  type SqlExecutor,
  type SqlRow,
  type SqlValue,
  StoreError,
  since,
  statementKind,
  type TransactionOptions,
} from './sql.ts';

// One open transaction or savepoint: how deep it is (1 for the outermost), whether it is still open (code it started
// can outlive it, and must not count as inside it then), and the lock its own savepoints take turns with.
interface Transaction {
  readonly depth: number;
  open: boolean;
  readonly savepoints: Lock;
}

// How many prepared statements are kept: the repositories have a hundred or so texts (the settings' few variants
// among them), so this keeps them all and still bounds a text made up at random.
const STATEMENTS_KEPT = 500;

/** What a SQLite file is opened with. */
export interface SqliteOptions extends ExecutorOptions {
  /** Only to read it, leaving the file as it is (see SqliteExecutor.open). */
  readonly readOnly?: boolean;
}

/**
 * Makes a new, empty file that only this user may read and write, unless one is there already: a database jukecord
 * makes (its own, a copy's target, a backup) holds logins and tokens. SQLite takes an empty file for a new database,
 * and VACUUM INTO writes into one. A file that cannot be made here is left to SQLite, which says why. Behind a link to a
 * file not made yet, it is the file the link leads to, as it is for SQLite (made there by SQLite, everyone could read
 * it). Returns the path of the file it made, or null.
 */
export function createPrivate(file: string): string | null {
  try {
    const real = realFile(file);
    fs.closeSync(fs.openSync(real, 'wx', 0o600));
    return real;
  } catch {
    // There already (its mode is the opener's to tighten), or not makeable: SQLite's own error says which.
    return null;
  }
}

/**
 * Removes a copy that was not finished, with the journal SQLite keeps beside it while it writes: on a full disk the
 * journal stays behind without its copy, one more for every try.
 */
export function removeCopy(file: string): void {
  for (const part of ['', '-journal']) {
    try {
      fs.rmSync(`${file}${part}`, { force: true });
    } catch {
      // Not removable here: what went wrong with the copy is the error to say, not this.
    }
  }
}

// The outcome of synchronous work as a promise: its value, or its error as a rejection, never a throw at the call.
function settled<T>(work: () => T): Promise<T> {
  try {
    return Promise.resolve(work());
  } catch (error) {
    return Promise.reject(error);
  }
}

export class SqliteExecutor implements SqlExecutor {
  readonly dialect = 'sqlite' as const;
  /** The file path, or ":memory:" for the throwaway databases tests use. */
  readonly file: string;
  /** SQLite and the version Node carries. */
  readonly server: DatabaseServer;
  // The driver's connection; named for tests, which make its COMMIT fail to see the rollback.
  private readonly db: DatabaseSync;
  // Where each statement and transaction is reported (see ExecutorReport), or nowhere: telling a statement's kind and
  // timing it cost a little on every one, so nothing is done for them without a report.
  private readonly report: ExecutorReport | null;
  // The connection itself: held by a transaction from BEGIN to COMMIT, and waited for by everyone else meanwhile.
  private readonly lock = new Lock();
  // The transaction the code running now is inside, if any.
  private readonly current = new AsyncLocalStorage<Transaction>();
  // Prepared statements by their text, oldest first: preparing is most of what a simple statement costs (a thousand
  // rows written in a reorder took six times as long, prepared one by one), and the repositories' texts repeat.
  private readonly statements = new Map<string, StatementSync>();

  private constructor(db: DatabaseSync, file: string, options: ExecutorOptions) {
    this.db = db;
    this.file = file;
    this.report = options.report ?? null;
    // One connection: busy while a transaction or a statement holds it, with those waiting for it in line.
    this.report?.connections(() => ({
      busy: this.lock.locked ? 1 : 0,
      idle: this.lock.locked || !this.db.isOpen ? 0 : 1,
      waiting: this.lock.queued,
    }));
    // The library's own version, asked once: it is the one inside this Node, the same for every database it opens.
    const version = db.prepare('SELECT sqlite_version() AS version').get()?.version;
    this.server = { product: 'SQLite', version: typeof version === 'string' ? version : 'unknown' };
  }

  /**
   * Opens (creating if needed) a database file, with the settings jukecord runs it with; or, with `readOnly`, a file
   * only to read it (a copy's source, a look at a backup), which is left exactly as it is: not made when missing, its
   * mode and its journal untouched, nothing written.
   */
  static open(file: string, options: SqliteOptions = {}): SqliteExecutor {
    if (options.readOnly === true) {
      // Read only, from the first byte: SQLite refuses any write, and a file that cannot be written (a backup kept
      // read-only, an immutable one) opens all the same.
      return new SqliteExecutor(
        new DatabaseSync(file, { readOnly: true, enableForeignKeyConstraints: true, timeout: 5000 }),
        file,
        options,
      );
    }
    // The data directory may be new; SQLite does not create parent folders.
    if (file !== ':memory:') {
      // A folder named where the file should be (`sqlite:/data`): said before anything is touched, as the modes below
      // are a file's, and a folder given one cannot be entered any more.
      if (fs.statSync(file, { throwIfNoEntry: false })?.isDirectory())
        throw new StoreError(`${file} is a folder: name the file in it (sqlite:${path.join(file, 'jukecord.db')})`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // A new database is this user's alone from its first byte, whatever the umask (the jukecord command runs with
      // the one of its shell), and so are its log files, which SQLite makes with the database's mode.
      createPrivate(file);
      // A database copied in from elsewhere (a restore, a move between machines) keeps the mode it was copied with;
      // it is made this user's alone again, with its log files.
      for (const part of [file, `${file}-wal`, `${file}-shm`]) {
        try {
          fs.chmodSync(part, 0o600);
        } catch {
          // Not there yet, or not this user's to change: nothing to tighten.
        }
      }
    }
    // Foreign keys on (the driver's default, written out so it is not lost on a change of default); wait up to 5 s
    // for a lock instead of failing at once, which covers a backup running while the bot writes.
    const db = new DatabaseSync(file, { enableForeignKeyConstraints: true, timeout: 5000 });
    try {
      // WAL lets the panel read while the player writes; NORMAL sync is safe with WAL and much faster than FULL.
      if (file !== ':memory:') {
        db.exec('PRAGMA journal_mode = WAL');
        db.exec('PRAGMA synchronous = NORMAL');
        // On macOS fsync leaves the data in the drive's own cache, which it may write in another order: a power cut
        // while the log was copied into the file could damage it, which NORMAL relies on never happening. This has a
        // checkpoint wait for the drive itself (a few milliseconds each); other systems' fsync does already.
        db.exec('PRAGMA checkpoint_fullfsync = ON');
      }
    } catch (error) {
      // Not a database SQLite can use (a damaged file): the file is not held open behind the error.
      db.close();
      throw error;
    }
    return new SqliteExecutor(db, file, options);
  }

  get isOpen(): boolean {
    return this.db.isOpen;
  }

  all(sql: string, params: readonly SqlValue[] = []): Promise<SqlRow[]> {
    // The driver's rows are plain objects of its own value types, every one of which is an SqlValue. A text value
    // with a NUL in it is refused first, as on every database (see refuseNul).
    return this.use(sql, () => {
      refuseNul(params);
      return this.prepared(sql).all(...params) as SqlRow[];
    });
  }

  get(sql: string, params: readonly SqlValue[] = []): Promise<SqlRow | undefined> {
    return this.use(sql, () => {
      refuseNul(params);
      return this.prepared(sql).get(...params) as SqlRow | undefined;
    });
  }

  run(sql: string, params: readonly SqlValue[] = []): Promise<RunResult> {
    return this.use(sql, () => {
      refuseNul(params);
      const result = this.prepared(sql).run(...params);
      // Counts and row IDs come as bigint past 2^53, which jukecord never reaches; plain numbers for the store.
      return { changes: Number(result.changes), lastId: Number(result.lastInsertRowid) };
    });
  }

  exec(sql: string): Promise<void> {
    return this.use(sql, () => {
      this.db.exec(sql);
    });
  }

  // A statement's work, reported when it ends (its kind, the seconds since `asked`, whether it threw) when there is a
  // report: timed around the work itself, so reporting adds no turn of the event loop to any statement.
  private reported<T>(sql: string, asked: number, work: () => T): T {
    const report = this.report;
    if (report === null) return work();
    try {
      const result = work();
      report.query(statementKind(sql), since(asked), false);
      return result;
    } catch (error) {
      report.query(statementKind(sql), since(asked), true);
      throw error;
    }
  }

  async transaction<T>(fn: () => Promise<T> | T, options: TransactionOptions = {}): Promise<T> {
    // Inside a transaction still open: a savepoint of it (reported as part of the whole).
    const parent = this.current.getStore();
    if (parent?.open) return this.savepoint(parent, fn);
    // Reported whole, from the moment it was asked for (its wait for the connection included).
    const asked = performance.now();
    let failed = true;
    try {
      const result = await this.outermost(fn, options);
      failed = false;
      return result;
    } finally {
      this.report?.query('transaction', since(asked), failed);
    }
  }

  // The outermost level of a transaction (see transaction()).
  private async outermost<T>(fn: () => Promise<T> | T, options: TransactionOptions): Promise<T> {
    // The whole connection, for as long as `fn` runs: everyone else waits until the end.
    const release = await this.lock.acquire();
    const transaction: Transaction = { depth: 1, open: true, savepoints: new Lock() };
    try {
      // The outermost level takes SQLite's write lock at once (IMMEDIATE), so two writers queue up instead of
      // deadlocking (the backup worker's connection, or another program on the file). A snapshot only reads: it
      // takes no lock until its first read, and then sees the database as it was then, while another connection (a
      // jukecord running on the file, when this is `jukecord db copy`) goes on writing beside it (WAL).
      this.db.exec(options.snapshot ? 'BEGIN DEFERRED' : 'BEGIN IMMEDIATE');
      let result: T;
      try {
        result = await this.current.run(transaction, fn);
      } catch (error) {
        // Nothing of it is kept. SQLite may have rolled back by itself already (a full disk, an I/O error); then
        // there is nothing to undo, and the error that happened is the one reported, not the rollback's.
        transaction.open = false;
        try {
          if (this.db.isTransaction) this.db.exec('ROLLBACK');
        } catch {
          // Nothing left to roll back.
        }
        throw error;
      }
      transaction.open = false;
      try {
        this.db.exec('COMMIT');
      } catch (error) {
        // The commit itself failed (a full disk shows up here in WAL mode): undo what is left of the transaction, so
        // the next one starts clean, and report the commit's own error.
        if (this.db.isTransaction) {
          try {
            this.db.exec('ROLLBACK');
          } catch {
            // Already rolled back by SQLite; nothing more to undo.
          }
        }
        throw error;
      }
      return result;
    } finally {
      // Whatever happened, the transaction is over and the connection is the next one's.
      transaction.open = false;
      release();
    }
  }

  // A transaction inside an open one: a savepoint, which rolls back alone and leaves the outer level to decide.
  private async savepoint<T>(parent: Transaction, fn: () => Promise<T> | T): Promise<T> {
    // Savepoints of one transaction take turns: two at once would release each other's names.
    const release = await parent.savepoints.acquire();
    // The transaction ended while this waited (its code did not wait for this one): this is a transaction of its own.
    if (!parent.open) {
      release();
      return this.transaction(fn);
    }
    const savepoint: Transaction = { depth: parent.depth + 1, open: true, savepoints: new Lock() };
    // Named by the level it is opened at, as before the executor: sp1 inside the outermost, sp2 inside that.
    const name = `sp${parent.depth}`;
    try {
      this.db.exec(`SAVEPOINT ${name}`);
      let result: T;
      try {
        result = await this.current.run(savepoint, fn);
      } catch (error) {
        // Roll back only this level; an outer level decides for itself what to do with the error. SQLite may have
        // rolled back the whole transaction by itself already; then there is nothing here to undo.
        savepoint.open = false;
        try {
          this.db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
        } catch {
          // Nothing left to roll back.
        }
        throw error;
      }
      savepoint.open = false;
      this.db.exec(`RELEASE ${name}`);
      return result;
    } finally {
      savepoint.open = false;
      release();
    }
  }

  async close(): Promise<void> {
    // Inside a transaction (a test that closes halfway): closed now, as before the executor; its next statement fails.
    if (this.inside()) {
      this.shut();
      return;
    }
    // Otherwise once no transaction holds the connection: closed under one, it would end halfway.
    const release = await this.lock.acquire();
    try {
      this.shut();
    } finally {
      release();
    }
  }

  // Closes the connection and lets its prepared statements go, so a statement after this fails as one would on a
  // closed connection (the database is not open), not on a statement the close ended.
  private shut(): void {
    this.statements.clear();
    if (this.db.isOpen) this.db.close();
  }

  // The prepared statement for a text: kept from before, or prepared now and kept (the oldest let go past the bound).
  private prepared(sql: string): StatementSync {
    const kept = this.statements.get(sql);
    if (kept) return kept;
    const statement = this.db.prepare(sql);
    this.statements.set(sql, statement);
    if (this.statements.size > STATEMENTS_KEPT) {
      const oldest = this.statements.keys().next().value;
      if (oldest !== undefined) this.statements.delete(oldest);
    }
    return statement;
  }

  /**
   * Writes a consistent copy of the database to `target` (VACUUM INTO) on this connection, once no transaction holds
   * it: VACUUM cannot run inside one.
   */
  async vacuumInto(target: string): Promise<void> {
    // The copy this user's alone from its first byte (VACUUM INTO would make it with the umask's mode), and not left
    // behind empty when the copy fails.
    const made = createPrivate(target);
    try {
      await this.run('VACUUM INTO ?', [target]);
    } catch (error) {
      if (made !== null) removeCopy(made);
      throw error;
    }
  }

  /**
   * vacuumInto(), written by a worker thread with a connection of its own: a copy of a large database takes seconds, and
   * made on this thread it held it all that time (the voices' audio stood still, the panel waited, and past thirty
   * seconds the watchdog ended jukecord). The copy is the same consistent snapshot: the database is in WAL mode, where
   * a reader and this connection's writes do not wait for each other. Only for a file: an in-memory database has none
   * for another connection to open.
   */
  vacuumIntoAside(target: string): Promise<void> {
    if (this.file === ':memory:') return Promise.reject(new StoreError('an in-memory database has no file to copy'));
    // The copy this user's alone from its first byte, and not left behind empty when it fails, as vacuumInto()'s.
    const made = createPrivate(target);
    return vacuumInto(this.file, target).catch((error: unknown) => {
      if (made !== null) removeCopy(made);
      throw error;
    });
  }

  // Whether the code running now is inside a transaction (or savepoint) of this connection that is still open.
  private inside(): boolean {
    return this.current.getStore()?.open === true;
  }

  // Runs one statement: at once inside the caller's open transaction, otherwise once the connection is free.
  private use<T>(sql: string, work: () => T): Promise<T> {
    // When it was asked for: its report counts from here, a wait in line included.
    const asked = this.report === null ? 0 : performance.now();
    const statement = () => this.reported(sql, asked, work);
    // Inside a transaction still open: it holds the connection, and its own statements run on it.
    if (this.inside()) return settled(statement);
    // Free: the statement runs to its end now (the driver is synchronous), so nothing can come between.
    if (!this.lock.locked) return settled(statement);
    // Held by a transaction, or wanted by ones waiting already: in line behind them, in the order asked.
    return this.lock.acquire().then((release) => {
      try {
        return statement();
      } finally {
        release();
      }
    });
  }
}

// The worker's own code (plain JavaScript, run as it is): a read-only connection to the database file, VACUUM INTO
// the target, and the outcome posted back. Waits up to five seconds for a lock, as the main connection does.
const VACUUM_WORKER = `
const { workerData, parentPort } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
let db = null;
try {
  db = new DatabaseSync(workerData.source, { readOnly: true, timeout: 5000 });
  db.prepare('VACUUM INTO ?').run(workerData.target);
  parentPort.postMessage({ ok: true });
} catch (error) {
  parentPort.postMessage({ ok: false, message: String((error && error.message) || error) });
} finally {
  if (db) db.close();
}
`;

// Copies the database file `source` into `target` in a worker thread; rejects with the worker's reason.
function vacuumInto(source: string, target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(VACUUM_WORKER, { eval: true, workerData: { source, target } });
    // The worker's answer: done, or why not.
    worker.once('message', (answer: { ok: boolean; message?: string }) => {
      if (answer.ok) resolve();
      else reject(new StoreError(`could not write the backup: ${answer.message ?? 'no reason given'}`));
    });
    // A worker that could not start, or ended without an answer (out of memory).
    worker.once('error', (error) => reject(error));
    worker.once('exit', (code) => {
      if (code !== 0) reject(new StoreError(`the backup's worker ended with code ${code}`));
    });
  });
}

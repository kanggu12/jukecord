/**
 * A database jukecord ran on, opened by a newer jukecord: it moves to the newer schema, one way (an older jukecord
 * refuses it, and says to restore a backup made before the update). The move was made without a copy or a word; a
 * SQLite file is now copied aside first, as it was, and the copy and the move are said.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { createLogger, MemorySink } from '../../src/log.ts';
import { openStore } from '../../src/store/open.ts';
import { MIGRATIONS } from '../../src/store/schema.ts';
import { SqliteExecutor } from '../../src/store/sqlite.ts';

// Folders of this test's own, removed at the end.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-schema-copy-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

// This jukecord's schema, and the one before it.
const LATEST = MIGRATIONS.at(-1)?.version ?? 0;
const OLDER = LATEST - 1;

// A database as the release before this schema left it (in WAL mode, as jukecord keeps one), with a row in it.
function olderDatabase(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const old = new DatabaseSync(file);
  old.exec('PRAGMA journal_mode = WAL');
  for (const migration of MIGRATIONS.filter((entry) => entry.version <= OLDER)) old.exec(migration.sql);
  old.exec(`PRAGMA user_version = ${OLDER}`);
  old.exec("INSERT INTO guild_settings (guild_id, updated_at) VALUES ('100000000000000001', 1)");
  old.close();
}

// The schema a SQLite database is at, read without changing it.
function schemaOf(file: string): number {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return Number(db.prepare('PRAGMA user_version').get()?.user_version);
  } finally {
    db.close();
  }
}

describe('a SQLite database that moves to a newer schema', () => {
  it('is copied aside first, as it was, and the copy is said', async () => {
    const file = path.join(root, 'older', 'jukecord.db');
    olderDatabase(file);
    const logs = new MemorySink();
    const store = await openStore({ kind: 'sqlite', file }, { log: createLogger({ level: 'debug', sinks: [logs] }) });
    await store.close();
    // Moved, and the copy beside it in backups/, named for the schema it moved to, holding the database as it was.
    assert.equal(schemaOf(file), LATEST);
    const copies = fs.readdirSync(path.join(root, 'older', 'backups'));
    assert.equal(copies.length, 1);
    assert.match(copies[0] ?? '', new RegExp(`^jukecord-before-schema-${LATEST}-\\d{4}-\\d{2}-\\d{2}T[\\d-]+Z\\.db$`));
    const copy = path.join(root, 'older', 'backups', copies[0] ?? '');
    assert.equal(schemaOf(copy), OLDER);
    const kept = new DatabaseSync(copy, { readOnly: true });
    // (Rows come without a prototype: compared by their one field.)
    assert.deepEqual(
      kept
        .prepare('SELECT guild_id FROM guild_settings')
        .all()
        .map((row) => row.guild_id),
      ['100000000000000001'],
    );
    kept.close();
    const said = logs.records.find((record) => record.msg.startsWith('the database moves to a newer schema'));
    assert.deepEqual(said?.fields, { from: OLDER, to: LATEST, copy });
    assert.equal(said?.level, 'warn');
  });

  it('is not copied when it is new, or at this schema already', async () => {
    const file = path.join(root, 'new', 'jukecord.db');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (let start = 0; start < 2; start += 1) await (await openStore({ kind: 'sqlite', file })).close();
    assert.equal(fs.existsSync(path.join(root, 'new', 'backups')), false);
  });

  it('has its copy under its own name only once whole, and what an ended start left is cleared', async () => {
    const file = path.join(root, 'ended', 'jukecord.db');
    olderDatabase(file);
    const backups = path.join(root, 'ended', 'backups');
    fs.mkdirSync(backups);
    // Half a copy with its journal, as a start killed in the middle leaves them, and files that are not its own.
    const left = path.join(backups, 'jukecord-before-schema-jukecord.db.partial');
    const others = ['jukecord-before-schema-other.db.partial', 'jukecord-mine.db.partial'];
    for (const name of [left, `${left}-journal`, ...others.map((other) => path.join(backups, other))])
      fs.writeFileSync(name, 'half');
    await (await openStore({ kind: 'sqlite', file })).close();
    const names = fs.readdirSync(backups).filter((name) => !others.includes(name));
    assert.equal(names.length, 1, names.join(', '));
    assert.equal(schemaOf(path.join(backups, names[0] ?? '')), OLDER);
    assert.equal(fs.readdirSync(backups).length, 1 + others.length);
  });

  it('leaves nothing of a copy that failed, its journal neither', async () => {
    const file = path.join(root, 'failed', 'source.db');
    olderDatabase(file);
    const target = path.join(root, 'failed', 'copy.db');
    const sql = SqliteExecutor.open(file);
    try {
      // SQLite makes no copy inside a transaction, so this one fails after its file was made; the journal beside it is
      // put there as a full disk leaves it.
      await assert.rejects(
        sql.transaction(async () => {
          fs.writeFileSync(`${target}-journal`, 'half');
          await sql.vacuumInto(target);
        }),
      );
    } finally {
      await sql.close();
    }
    assert.deepEqual(
      fs.readdirSync(path.dirname(target)).filter((name) => name.startsWith('copy.db')),
      [],
    );
  });

  it('stays as it was when it cannot be copied, the start saying why', async () => {
    const file = path.join(root, 'full', 'jukecord.db');
    olderDatabase(file);
    // A file where the backups folder would be: no copy can be made there, as on a full disk.
    const blocked = path.join(root, 'full', 'blocked');
    fs.writeFileSync(blocked, 'a file');
    await assert.rejects(openStore({ kind: 'sqlite', file }, { backupDir: path.join(blocked, 'backups') }), {
      message: new RegExp(
        `^the database could not be copied before it moves from schema ${OLDER} to ${LATEST}, which an older jukecord cannot use \\(.+\\); make room in `,
      ),
    });
    assert.equal(schemaOf(file), OLDER);
  });
});

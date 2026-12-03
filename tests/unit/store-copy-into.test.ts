/**
 * Copying into a database the one way every copy goes (src/store/copy-into.ts: `jukecord db copy`, a restore into a
 * server, a move from the panel), on SQLite and each server of JUKECORD_TEST_DATABASES: the target named as its server
 * says it is (a MariaDB reached by mysql:// is MariaDB), a SQLite target's note of its data gone elsewhere taken away
 * (it holds the data again), and whoever copies told once the copy went through, with the target named so. A copy that
 * is refused for what the target holds changes nothing there, its schema neither, and one whose hold on the target goes
 * on the way ends with nothing kept.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { describeAddress, type ServerAddress } from '../../src/store/address.ts';
import { copyInto } from '../../src/store/copy-into.ts';
import { takeDatabase } from '../../src/store/hold.ts';
import { copiedOut, noteCopiedOut } from '../../src/store/note.ts';
import { StoreError } from '../../src/store/sql.ts';
import { Store, schemaVersionOf } from '../../src/store/store.ts';
import { eachDatabase } from '../support/databases.ts';
import { everyRow, fill } from '../support/fill.ts';
import { cut } from '../support/holds.ts';
import { quickIdleDatabase } from '../support/idle.ts';

const folders: string[] = [];
after(() => {
  for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true });
});

// A SQLite file of the test's own, filled with every kind of row: what a copy reads.
async function source(): Promise<string> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-copy-into-'));
  folders.push(folder);
  const file = path.join(folder, 'source.db');
  const store = await Store.open(file);
  await fill(store);
  await store.close();
  return file;
}

// The source opened for a copy, closed after it.
function opening(file: string) {
  return async () => {
    const store = await Store.open(file);
    return { store, done: () => store.close() };
  };
}

eachDatabase('copying into a database', (db) => {
  it('names the target as its server says it is, takes a SQLite target’s note away, and says the copy went through', async () => {
    const from = await source();
    const address = await db.address();
    // A SQLite target whose data went elsewhere before (its note beside it): copied into, it holds the data again.
    if (address.kind === 'sqlite') noteCopiedOut(address.file, 'PostgreSQL (db.example.internal:5432, database j)');
    const heard: string[] = [];
    const report = await copyInto(address, opening(from), {
      pool: 2,
      waitMs: 10_000,
      replace: true,
      copied: (to) => heard.push(describeAddress(to)),
    });
    // The rows, as in the source.
    const target = await db.open();
    const reading = await Store.open(from);
    try {
      assert.deepEqual(await everyRow(target), await everyRow(reading));
      // Named as the server says it is, in the report and to the caller, once.
      const product = target.sql.server.product;
      if (address.kind !== 'sqlite') assert.equal(report.to.kind !== 'sqlite' && report.to.product, product);
      assert.deepEqual(heard, [describeAddress(report.to)]);
      // No note of its data gone elsewhere: it holds the data now.
      if (address.kind === 'sqlite') assert.equal(copiedOut(address.file), null);
    } finally {
      await reading.close();
    }
  });

  it('leaves an older target that holds data as it was when it is refused, its schema too', async () => {
    const from = await source();
    // A database an older jukecord left, with its rows: the version it says is what a start brings it up from.
    const held = await db.open();
    await fill(held);
    const rows = await everyRow(held);
    const older = 10;
    if (db.kind === 'sqlite') await held.sql.exec(`PRAGMA user_version = ${older}`);
    else await held.sql.run('UPDATE jukecord_schema SET version = ?', [older]);
    const address = await db.address();
    if (address.kind === 'sqlite') await held.close();
    const before = address.kind === 'sqlite' ? fs.readFileSync(address.file) : null;
    await assert.rejects(copyInto(address, opening(from), { pool: 2, waitMs: 10_000 }), {
      message: /the target already holds jukecord's data \(.+\); give --replace to empty it first/,
    });
    if (address.kind === 'sqlite') assert.ok(before?.equals(fs.readFileSync(address.file)), 'the file was changed');
    const sql = await db.executor();
    assert.equal(await schemaVersionOf(sql), older);
    if (address.kind !== 'sqlite') assert.deepEqual(await everyRow(held), rows);
  });

  it('ends with nothing kept when its hold on the target is lost on the way, saying so', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no connection to lose',
  }, async () => {
    const from = await source();
    const target = await db.open();
    const address = (await db.address()) as ServerAddress;
    const open = opening(from);
    await assert.rejects(
      copyInto(
        address,
        async () => {
          // The target is had by now: its hold's session is ended by the server, as an idle limit ends it.
          await cut(address, 'acting', false);
          // Heard as the connection closes, long before the first row.
          await new Promise((resolve) => setTimeout(resolve, 500));
          return open();
        },
        { pool: 2, waitMs: 10_000 },
      ),
      { message: /the hold on .+ was lost with its connection, .+; the copy was stopped, try again/ },
    );
    for (const [table, rows] of Object.entries(await everyRow(target)))
      assert.equal((rows as unknown[]).length, 0, table);
  });

  it('keeps its hold past the server’s limit for a silent session', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no session',
  }, async (t) => {
    await db.open();
    const quick = await quickIdleDatabase((await db.address()) as ServerAddress, await db.url(), 3);
    if (!quick) return t.skip('the test server’s user may not make a database of its own');
    try {
      const hold = await takeDatabase(quick.address);
      try {
        // Longer than the server lets a session say nothing.
        await new Promise((resolve) => setTimeout(resolve, 6000));
        assert.ok(hold.sure(), 'the hold was lost');
        // Still had: another copy is refused.
        await assert.rejects(takeDatabase(quick.address), StoreError);
      } finally {
        await hold.release();
      }
    } finally {
      await quick.drop();
    }
  });
});

describe('copying into a link whose file is not made yet', () => {
  it('makes the file it leads to, this user’s alone, and leaves the link when the copy fails', async (t) => {
    const from = await source();
    const folder = path.dirname(from);
    const disk = path.join(folder, 'disk');
    fs.mkdirSync(disk);
    const file = path.join(disk, 'music.db');
    const link = path.join(folder, 'jukecord.db');
    try {
      fs.symlinkSync(file, link, 'file');
    } catch {
      return t.skip('this user may not make links (Windows)');
    }
    const copy = (signal?: AbortSignal) =>
      copyInto({ kind: 'sqlite', file: link }, opening(from), { pool: 1, waitMs: 1000, ...(signal ? { signal } : {}) });
    // Stopped on the way: nothing is left where the link leads, and the link is still there for the next try.
    await assert.rejects(copy(AbortSignal.abort(new Error('stopped'))), /stopped/);
    // Windows keeps the hold's empty file, which is open as it would go: the next hold takes it as it is.
    const left = fs.readdirSync(disk).filter((name) => process.platform !== 'win32' || !name.endsWith('.lock'));
    assert.deepEqual(left, []);
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    await copy();
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    // It holds logins and tokens: nobody else on the machine may read it.
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  });
});

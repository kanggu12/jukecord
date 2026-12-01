/**
 * Copying into a database the one way every copy goes (src/store/copy-into.ts: `jukecord db copy`, a restore into a
 * server, a move from the panel), on SQLite and each server of JUKECORD_TEST_DATABASES: the target named as its server
 * says it is (a MariaDB reached by mysql:// is MariaDB), a SQLite target's note of its data gone elsewhere taken away
 * (it holds the data again), and whoever copies told once the copy went through, with the target named so.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, it } from 'node:test';
import { describeAddress } from '../../src/store/address.ts';
import { copyInto } from '../../src/store/copy-into.ts';
import { copiedOut, noteCopiedOut } from '../../src/store/note.ts';
import { Store } from '../../src/store/store.ts';
import { eachDatabase } from '../support/databases.ts';
import { everyRow, fill } from '../support/fill.ts';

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
});

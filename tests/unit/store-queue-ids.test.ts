/**
 * Queue items' ids (migration 11), on every database the tests run on: an id is never given again, so a panel or a
 * script holding the id of a track played or removed cannot remove or move another one; and a database as 0.4.0 left
 * it (schema 10) is brought up to date with its queue as it was. SQLite gave the largest id and one more, so the id of
 * the last item, once gone, went to the next one added; PostgreSQL's and MySQL's never did.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { MIGRATIONS, VERSION_TABLE } from '../../src/store/schema.ts';
import { Store } from '../../src/store/store.ts';
import { eachDatabase } from '../support/databases.ts';
import { addTracks } from '../support/store.ts';

const GUILD = '100000000000000001';

eachDatabase('queue items’ ids', (db) => {
  it('never gives the id of an item that was played or removed to another one', async () => {
    const store = await db.open();
    const [a, b, c] = await addTracks(store, 3);
    if (!a || !b || !c) throw new Error('no tracks');
    const [first, last] = await store.queue.insert(GUILD, [a.id, b.id], Number.MAX_SAFE_INTEGER, null);
    if (!first || !last) throw new Error('no items');
    // The last one goes (removed by someone, or played), then another is added.
    assert.equal(await store.queue.remove(GUILD, last.id), true);
    const [added] = await store.queue.insert(GUILD, [c.id], Number.MAX_SAFE_INTEGER, null);
    assert.ok(added);
    assert.ok(added.id > last.id, `the new item took id ${added.id}, the gone one's was ${last.id}`);
    // A stale id finds nothing: removing it again removes no other track.
    assert.equal(await store.queue.remove(GUILD, last.id), false);
    assert.deepEqual(
      (await store.queue.list(GUILD)).map((item) => item.track.title),
      ['Track 1', 'Track 3'],
    );
    // Taken off the front by the player too.
    const shifted = await store.queue.shift(GUILD);
    const [after] = await store.queue.insert(GUILD, [a.id], Number.MAX_SAFE_INTEGER, null);
    assert.ok(shifted && after && after.id > added.id);
  });

  it('brings a database as 0.4.0 left it (schema 10) up to date, its queue as it was', async () => {
    const latest = MIGRATIONS.at(-1)?.version ?? 0;
    assert.equal(latest, 11);
    if (db.kind === 'sqlite') {
      // Made by the migrations 0.4.0 had (1 to 10), with a queue in it.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-ids-'));
      try {
        const file = path.join(dir, 'jukecord.db');
        const old = new DatabaseSync(file);
        for (const migration of MIGRATIONS.filter((entry) => entry.version <= 10)) old.exec(migration.sql);
        old.exec('PRAGMA user_version = 10');
        old.exec(`
          INSERT INTO tracks (source, url, title, created_at, updated_at) VALUES
            ('youtube:a', 'https://example.com/a', 'Track a', 1, 1), ('youtube:b', 'https://example.com/b', 'Track b', 1, 1);
          INSERT INTO queue_items (id, guild_id, position, track_id, added_by, added_at) VALUES
            (4, '${GUILD}', 0, 2, 'u1', 2), (7, '${GUILD}', 1, 1, NULL, 3);
        `);
        old.close();
        const store = await Store.open(file);
        try {
          assert.equal(await store.schemaVersion(), latest);
          const items = await store.queue.list(GUILD);
          assert.deepEqual(
            items.map((item) => [item.id, item.track.title, item.addedBy]),
            [
              [4, 'Track b', 'u1'],
              [7, 'Track a', null],
            ],
          );
          // From there on, never the id of one that went.
          await store.queue.remove(GUILD, 7);
          const [next] = await store.queue.insert(GUILD, [1], Number.MAX_SAFE_INTEGER, null);
          assert.ok(next && next.id > 7);
        } finally {
          await store.close();
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      return;
    }
    // A server's schema 10 is the same tables: the version alone says 10.
    const store = await db.open();
    const [a] = await addTracks(store, 1);
    if (!a) throw new Error('no track');
    const [item] = await store.queue.insert(GUILD, [a.id], 0, 'u1');
    await store.sql.run(`UPDATE ${VERSION_TABLE} SET version = ?`, [10]);
    const again = await Store.open(await db.executor());
    try {
      assert.equal(await again.schemaVersion(), latest);
      assert.deepEqual(
        (await again.queue.list(GUILD)).map((entry) => [entry.id, entry.track.title]),
        [[item?.id, 'Track 1']],
      );
    } finally {
      await again.close();
    }
  });
});

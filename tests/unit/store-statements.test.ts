/**
 * What two of the store's busiest reads and writes cost in statements, on each database:
 * - the names of many people, read in one statement (they were read one person at a time: 8 of the 9 statements of a
 *   queue's read, and of every live queue message);
 * - a move of one queue item, three statements whatever the queue's length (it read the whole queue and rewrote every
 *   row between the two places, a hundred to a statement), the order it leaves the same as before.
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { ExecutorReport, StatementKind } from '../../src/store/sql.ts';
import { eachDatabase } from '../support/databases.ts';
import { addTracks } from '../support/store.ts';

const GUILD = '100000000000000001';
const OTHER = '100000000000000002';

// Counts the statements a store sends, by kind, from the last reset on (a transaction's own report aside).
function counter() {
  const counts = new Map<StatementKind, number>();
  const report: ExecutorReport = {
    query: (kind) => {
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    },
    connections: () => {},
  };
  return {
    report,
    reset: () => counts.clear(),
    of: (kind: StatementKind) => counts.get(kind) ?? 0,
  };
}

// A Discord-like ID for the nth made-up person.
const personId = (n: number) => `30000000000000${String(n).padStart(4, '0')}`;

eachDatabase('statements of the names and of a move', (db) => {
  it('reads the names of many people in one statement, a hundred to a statement past that', async () => {
    const count = counter();
    const store = await db.open({ report: count.report });
    for (let n = 0; n < 150; n += 1) {
      await store.users.upsert({ id: personId(n), name: `Person ${n}`, avatar: n % 2 ? `hash${n}` : null });
    }
    // Eight people, as a queue added by a handful has: one statement, every one of them found.
    count.reset();
    const eight = await store.users.many(Array.from({ length: 8 }, (_, n) => personId(n)));
    assert.equal(count.of('select'), 1);
    assert.deepEqual(
      [...eight.values()].map((person) => person.name),
      Array.from({ length: 8 }, (_, n) => `Person ${n}`),
    );
    assert.equal(eight.get(personId(1))?.avatar, 'hash1');
    assert.equal(eight.get(personId(2))?.avatar, null);
    // Fifty, each asked twice and beside people jukecord never met: one statement, the unknown ones absent.
    count.reset();
    const asked = [
      ...Array.from({ length: 50 }, (_, n) => personId(n)),
      ...Array.from({ length: 50 }, (_, n) => personId(n)),
      '999',
      '998',
    ];
    const fifty = await store.users.many(asked);
    assert.equal(count.of('select'), 1);
    assert.equal(fifty.size, 50);
    assert.equal(fifty.has('999'), false);
    // A hundred and fifty: two statements.
    count.reset();
    const all = await store.users.many(Array.from({ length: 150 }, (_, n) => personId(n)));
    assert.equal(count.of('select'), 2);
    assert.equal(all.size, 150);
    assert.equal(all.get(personId(149))?.name, 'Person 149');
    // Nobody asked: no statement.
    count.reset();
    assert.equal((await store.users.many([])).size, 0);
    assert.equal(count.of('select'), 0);
  });

  it('moves one item in three statements whatever the queue’s length, leaving the order a move gives', async () => {
    const count = counter();
    const store = await db.open({ report: count.report });
    const tracks = await addTracks(store, 250);
    const items = await store.queue.insert(
      GUILD,
      tracks.map((track) => track.id),
      0,
      null,
    );
    // Another server's queue beside it, which no move here may touch.
    await store.queue.insert(
      OTHER,
      tracks.slice(0, 5).map((track) => track.id),
      0,
      null,
    );
    // The order a move gives, worked out on a list: the item taken out, then put back at the index.
    const model = items.map((item) => item.id);
    const move = async (from: number, to: number) => {
      const id = model[from] as number;
      model.splice(from, 1);
      model.splice(to, 0, id);
      count.reset();
      await store.queue.move(GUILD, id, to);
      return { selects: count.of('select'), updates: count.of('update') };
    };
    // From the end to the start, from the start to the end, and a few between, each in three statements.
    for (const [from, to] of [
      [249, 0],
      [0, 249],
      [10, 200],
      [200, 10],
      [124, 125],
      [125, 124],
    ] as const) {
      assert.deepEqual(await move(from, to), { selects: 1, updates: 2 }, `${from} -> ${to}`);
      const now = await store.queue.list(GUILD);
      assert.deepEqual(
        now.map((item) => item.id),
        model,
        `${from} -> ${to}`,
      );
      assert.deepEqual(
        now.map((item) => item.position),
        model.map((_, index) => index),
      );
    }
    // To where it is already: read, nothing written.
    assert.deepEqual(await move(7, 7), { selects: 1, updates: 0 });
    // Another server's queue as it was.
    assert.deepEqual(
      (await store.queue.list(OTHER)).map((item) => item.position),
      [0, 1, 2, 3, 4],
    );
  });
});

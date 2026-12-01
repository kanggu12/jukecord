/**
 * What the store's busiest reads cost in statements, on each database: the names of many people, read in one
 * statement (they were read one person at a time: 8 of the 9 statements of a queue's read, and of every live queue
 * message).
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { ExecutorReport, StatementKind } from '../../src/store/sql.ts';
import { eachDatabase } from '../support/databases.ts';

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

eachDatabase('statements of the names', (db) => {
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
});

/**
 * The queue's patches, worked out by jukecord (src/web/queue-patch.ts) and applied by the panel
 * (panel/src/queue-patch.ts): applied to the queue they are from, they give exactly the queue they stand for, after
 * any mix of adds, removals, moves and changed details; a shuffle and a clear are sent whole; and a patch that does not
 * follow the queue held is a gap.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { queuePatch } from '../../src/web/queue-patch.ts';

// The panel's module, loaded as the test runs (it is type-checked with the panel's own settings, panel/tsconfig.json).
const { applyQueuePatch } = (await import(new URL('../../panel/src/queue-patch.ts', import.meta.url).href)) as {
  applyQueuePatch: (queue: Queue, patch: unknown) => Queue | null;
};

// An item as the panels are sent it.
interface Item {
  id: number;
  position: number;
  track: { id: number; url: string; title: string; uploader: string | null; durationMs: number | null };
  addedBy: string | null;
  addedByName: string | null;
  addedAt: number;
}
interface Queue {
  items: Item[];
  version: number;
}

// An item for the nth track, at no place yet (numbered when its queue is made).
function item(id: number, title = `Track ${id}`): Item {
  return {
    id,
    position: -1,
    track: { id: 1000 + id, url: `https://example.com/${id}`, title, uploader: null, durationMs: 180_000 },
    addedBy: id % 3 === 0 ? null : `20000000000000000${id % 3}`,
    addedByName: id % 3 === 0 ? null : `Person ${id % 3}`,
    addedAt: 1_700_000_000_000 + id,
  };
}

// A queue of these items in this order, its positions numbered 0..n-1, at a version.
function queue(items: readonly Item[], version: number): Queue {
  return { items: items.map((entry, position) => ({ ...entry, position })), version };
}

// The queue a patch from `before` to `after` gives when the panel applies it (the test fails where there is none).
function patched(before: Queue, after: Queue): Queue {
  const patch = queuePatch(before, after);
  assert.ok(patch, 'a patch');
  const result = applyQueuePatch(before, JSON.parse(JSON.stringify(patch)));
  assert.ok(result, 'applied');
  return result;
}

// A fixed sequence of numbers (mulberry32), so a failure can be run again exactly.
function numbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

describe('queue patches', () => {
  it('give the queue they stand for after one move, add, removal or change of details', () => {
    const start = queue(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((id) => item(id)),
      50,
    );
    const ids = (q: Queue) => q.items.map((entry) => entry.id);
    // The last to the front: one move, not nine.
    const front = queue(
      [10, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((id) => item(id)),
      51,
    );
    const move = queuePatch(start, front);
    assert.deepEqual(move?.moved, [{ id: 10, index: 0 }]);
    assert.deepEqual([move?.removed, move?.added, move?.changed], [[], [], []]);
    assert.deepEqual(patched(start, front), front);
    // Two added in the middle, carried whole with their places.
    const added = queue(
      [1, 2, 11, 12, 3, 4, 5, 6, 7, 8, 9, 10].map((id) => item(id)),
      51,
    );
    assert.deepEqual(
      queuePatch(start, added)?.added.map((entry) => [entry.index, entry.item.id]),
      [
        [2, 11],
        [3, 12],
      ],
    );
    assert.deepEqual(patched(start, added), added);
    // The first taken out (it plays now): one removal.
    const shifted = queue(
      [2, 3, 4, 5, 6, 7, 8, 9, 10].map((id) => item(id)),
      51,
    );
    assert.deepEqual(queuePatch(start, shifted)?.removed, [1]);
    assert.deepEqual(patched(start, shifted), shifted);
    // A title found for one track: that item alone, whole.
    const renamed = queue(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((id) => item(id, id === 4 ? 'Found' : undefined)),
      51,
    );
    assert.deepEqual(
      queuePatch(start, renamed)?.changed.map((entry) => entry.track.title),
      ['Found'],
    );
    assert.deepEqual(patched(start, renamed), renamed);
    // Nothing changed but the version: an empty patch that moves the version on.
    const same = queue(start.items, 51);
    assert.deepEqual(patched(start, same), same);
    assert.deepEqual(ids(patched(start, same)), ids(start));
  });

  it('give the queue they stand for after any mix of changes held back together', () => {
    // Batches of up to five changes of a queue of 0 to 60 items, from many seeds: each patch applied to the queue it
    // is from gives exactly the queue after them (or the queue is sent whole: never a wrong one).
    let next = 1000;
    // An item no queue has had yet.
    const fresh = (): Item => {
      next += 1;
      return item(next);
    };
    let whole = 0;
    let patches = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const random = numbers(seed);
      let items = Array.from({ length: Math.floor(random() * 60) }, fresh);
      let current = queue(items, seed * 100);
      for (let round = 0; round < 6; round += 1) {
        // Up to five changes before the next message.
        for (let change = 0, count = 1 + Math.floor(random() * 5); change < count; change += 1) {
          const kind = random();
          const at = Math.floor(random() * (items.length + 1));
          if (kind < 0.3 || items.length === 0) {
            // Tracks added at a place (one or several).
            const added = Array.from({ length: 1 + Math.floor(random() * 3) }, fresh);
            items = [...items.slice(0, at), ...added, ...items.slice(at)];
          } else if (kind < 0.5) {
            // One removed.
            items = items.filter((_, index) => index !== Math.min(at, items.length - 1));
          } else if (kind < 0.8) {
            // One moved.
            const from = Math.min(at, items.length - 1);
            const [moving] = items.splice(from, 1);
            if (moving) items.splice(Math.floor(random() * (items.length + 1)), 0, moving);
          } else {
            // One's details changed (a title found, a person's name).
            const index = Math.min(at, items.length - 1);
            const old = items[index];
            if (old) items[index] = { ...old, track: { ...old.track, title: `${old.track.title}!` } };
          }
        }
        const later = queue(items, current.version + 1 + Math.floor(random() * 3));
        const patch = queuePatch(current, later);
        if (patch === null) {
          whole += 1;
        } else {
          patches += 1;
          const result = applyQueuePatch(current, JSON.parse(JSON.stringify(patch)));
          assert.deepEqual(result, later, `seed ${seed}, round ${round}`);
        }
        current = later;
      }
    }
    // Most batches are patches; the rest are short queues changed through and through, sent whole.
    assert.ok(patches > whole * 3, `${patches} patches, ${whole} whole`);
  });

  it('send a shuffle, a clear and positions that are not 0..n-1 whole', () => {
    const items = Array.from({ length: 40 }, (_, index) => item(index + 1));
    const start = queue(items, 7);
    // A shuffle: every item in another place.
    const random = numbers(3);
    const shuffled = [...items];
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j] as Item, shuffled[i] as Item];
    }
    assert.equal(queuePatch(start, queue(shuffled, 8)), null);
    // A clear.
    assert.equal(queuePatch(start, queue([], 8)), null);
    // A queue whose positions have a gap: a patch could not say them.
    const gapped = {
      items: queue(items.slice(1), 8).items.map((entry) => ({ ...entry, position: entry.position + 1 })),
      version: 8,
    };
    assert.equal(queuePatch(start, gapped), null);
  });

  it('are a gap for the panel when they do not follow its queue, and change nothing it has already', () => {
    const start = queue(
      [1, 2, 3].map((id) => item(id)),
      20,
    );
    const later = queue(
      [3, 1, 2].map((id) => item(id)),
      21,
    );
    const patch = JSON.parse(JSON.stringify(queuePatch(start, later)));
    // From another version than the one held: a gap (the panel asks for the whole state again).
    assert.equal(applyQueuePatch({ ...start, version: 19 }, patch), null);
    // Already had (a state sent after the change had it): the queue as it is.
    assert.equal(applyQueuePatch(later, patch), later);
    // A move of an item the queue does not hold, or a place past its end: not its patch, a gap too.
    assert.equal(applyQueuePatch(start, { ...patch, moved: [{ id: 99, index: 0 }] }), null);
    assert.equal(applyQueuePatch(start, { ...patch, moved: [{ id: 3, index: 7 }] }), null);
  });

  it('keep the items that did not change as they were, for whatever draws them', () => {
    const start = queue(
      [1, 2, 3, 4].map((id) => item(id)),
      5,
    );
    const later = queue(
      [1, 2, 4, 3].map((id) => item(id)),
      6,
    );
    const result = patched(start, later);
    // The first two neither moved nor changed: the same objects. The moved one is renumbered.
    assert.equal(result.items[0], start.items[0]);
    assert.equal(result.items[1], start.items[1]);
    assert.equal(result.items[3]?.id, 3);
    assert.equal(result.items[3]?.position, 3);
  });
});

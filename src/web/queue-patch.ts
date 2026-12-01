/**
 * A queue's changes as a patch: what the live connections that take patches (they ask with `patches=1`) are sent
 * instead of the whole queue each time it changes. A thousand panels each sent a thousand-track queue three times a
 * second was 126 MB a second; ten thousand tracks to two hundred panels kept more than half of two cores busy.
 *
 * A patch takes a queue from one version (`from`) to a later one (`to`): the items that left it (`removed`, by ID), the
 * items that stayed but moved (`moved`: ID and new index), the new ones (`added`: index and the item), and those whose
 * fields changed (`changed`: the item as it is now). Applying one (panel/src/queue-patch.ts) takes the removed and the
 * moved items out, puts the moved and the added ones in at their indexes from the lowest up, puts the changed ones in
 * place of their old selves, and numbers the positions 0..n-1: the queue the whole message would have sent.
 *
 * It is worked out from the two queues themselves, not from the changes asked for, so a burst of changes held back
 * together (four messages a second at most) is one patch, and a track's details that changed meanwhile (its title
 * found, a person's name) are in it too. The items that keep their order are the longest run of them in the same order
 * in both, so a move of one track to the front is one move, not every track after it moved one place. A change that
 * touches more than half the queue (a shuffle, a clear) is sent whole instead, as are queues whose positions are not
 * 0..n-1 (which a patch could not say).
 */

/** An item of a queue as the panels are sent it (src/web/present.ts): its ID and place, and its other fields. */
export interface ShownItem {
  readonly id: number;
  readonly position: number;
}

/** A queue as the panels are sent it: its items in order and its version. */
export interface ShownQueue<Item extends ShownItem = ShownItem> {
  readonly items: readonly Item[];
  readonly version: number;
}

/** The changes from one version of a queue to a later one (see the module comment). */
export interface QueuePatch<Item extends ShownItem = ShownItem> {
  readonly from: number;
  readonly to: number;
  readonly removed: readonly number[];
  readonly moved: readonly { readonly id: number; readonly index: number }[];
  readonly added: readonly { readonly index: number; readonly item: Item }[];
  readonly changed: readonly Item[];
}

// Below this many changes a patch is always worth sending, however short the queue: a few changes of a short queue
// are no bigger as a patch than the queue itself.
const ALWAYS_UNDER = 8;

/**
 * The patch from `before` to `after`, or null when `after` is better sent whole: more changes than half its items (a
 * shuffle), nothing left of a queue that had items (a clear), or positions that are not its indexes.
 */
export function queuePatch<Item extends ShownItem>(
  before: ShownQueue<Item>,
  after: ShownQueue<Item>,
): QueuePatch<Item> | null {
  const items = after.items;
  // A patch numbers the positions 0..n-1 as it applies; a queue that has others is sent as it is.
  if (items.some((item, index) => item.position !== index)) return null;
  // A clear: the whole (empty) queue is smaller than the IDs of everything that left.
  if (items.length === 0 && before.items.length > 0) return null;
  // Where each item of the earlier queue was.
  const was = new Map<number, number>();
  for (const [index, item] of before.items.entries()) was.set(item.id, index);
  // The items in both, in the later order, with their earlier index; the new ones with their place.
  const kept: { item: Item; index: number; earlier: number }[] = [];
  const added: { index: number; item: Item }[] = [];
  for (const [index, item] of items.entries()) {
    const earlier = was.get(item.id);
    if (earlier === undefined) added.push({ index, item });
    else kept.push({ item, index, earlier });
  }
  // The ones that left: in the earlier queue and not in the later one.
  const present = new Set(items.map((item) => item.id));
  const removed = before.items.filter((item) => !present.has(item.id)).map((item) => item.id);
  // The items that keep their order are the longest run in the same order in both; every other one moved.
  const staying = longestRising(kept.map((entry) => entry.earlier));
  const moved = kept.filter((_, at) => !staying.has(at)).map((entry) => ({ id: entry.item.id, index: entry.index }));
  // Those whose fields changed (their place aside, which the order says), sent whole.
  const changed = kept
    .filter((entry) => !sameBesidesPlace(before.items[entry.earlier], entry.item))
    .map((entry) => entry.item);
  // More changes than half the queue: the queue itself is the smaller message, and the simpler one to take.
  const changes = removed.length + moved.length + added.length + changed.length;
  if (changes > Math.max(ALWAYS_UNDER, items.length / 2)) return null;
  return { from: before.version, to: after.version, removed, moved, added, changed };
}

// The indexes (into `values`) of a longest strictly rising run of them, in O(n log n): the patience method, each
// value placed on the first pile whose top is not below it, remembering the top of the pile before it.
function longestRising(values: readonly number[]): Set<number> {
  // The index of the value on top of each pile, and for each value the one on top of the pile before it then.
  const tops: number[] = [];
  const before = new Array<number>(values.length).fill(-1);
  for (const [at, value] of values.entries()) {
    // The first pile whose top is not below the value (binary search: the tops rise from pile to pile).
    let low = 0;
    let high = tops.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((values[tops[middle] as number] as number) < value) low = middle + 1;
      else high = middle;
    }
    if (low > 0) before[at] = tops[low - 1] as number;
    tops[low] = at;
  }
  // The run, followed back from the top of the last pile.
  const run = new Set<number>();
  for (let at = tops.at(-1) ?? -1; at >= 0; at = before[at] as number) run.add(at);
  return run;
}

// Whether two items are the same but for their position (the order says it): field by field, nested ones too, as the
// JSON they are sent as would compare.
function sameBesidesPlace(a: unknown, b: unknown): boolean {
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return a === b;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left).filter((key) => key !== 'position' && left[key] !== undefined);
  const others = Object.keys(right).filter((key) => key !== 'position' && right[key] !== undefined);
  if (keys.length !== others.length) return false;
  return keys.every((key) => same(left[key], right[key]));
}

// Whether two values sent as JSON are the same: the same plain value, or arrays and objects of the same ones.
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, at) => same(value, b[at]));
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left).filter((key) => left[key] !== undefined);
  const others = Object.keys(right).filter((key) => right[key] !== undefined);
  return keys.length === others.length && keys.every((key) => same(left[key], right[key]));
}

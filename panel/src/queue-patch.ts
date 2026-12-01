/**
 * The queue's patches (`queue-patch`, src/web/queue-patch.ts), applied to the queue the panel holds: jukecord sends the
 * whole queue once (in the state) and then only what changed, where it sent the whole queue at every change.
 *
 * A patch says which version it applies to (`from`) and which it makes (`to`). One from another version than the
 * panel's is a gap: nothing is applied (null), and the panel asks for the whole state again. One that brings nothing
 * newer than what the panel has (it came after a state that had it) changes nothing. Items that did not change are
 * kept as they were (the same objects), so whatever draws the queue can tell them apart from the changed ones.
 */
import type { Queue, QueueItem } from './api.ts';

/** A queue-patch message's changes (see src/web/queue-patch.ts). */
export interface QueuePatchMessage {
  readonly from: number;
  readonly to: number;
  readonly removed: readonly number[];
  readonly moved: readonly { readonly id: number; readonly index: number }[];
  readonly added: readonly { readonly index: number; readonly item: QueueItem }[];
  readonly changed: readonly QueueItem[];
}

/**
 * The queue after the patch: the same queue when the patch brings nothing newer, null for a gap (or a patch that does
 * not fit the queue, which is one too).
 */
export function applyQueuePatch(queue: Queue, patch: QueuePatchMessage): Queue | null {
  // Already had: a state sent after the change holds it.
  if (patch.to <= queue.version) return queue;
  // Made for another version than this one: a gap.
  if (patch.from !== queue.version) return null;
  const removed = new Set(patch.removed);
  const moving = new Set(patch.moved.map((move) => move.id));
  const byId = new Map(queue.items.map((item) => [item.id, item]));
  // The items that stay in their order: everything but the removed and the moved ones.
  const staying = queue.items.filter((item) => !removed.has(item.id) && !moving.has(item.id));
  // The moved and the added items with their new indexes, from the lowest up.
  const placed: { index: number; item: QueueItem }[] = [];
  for (const move of patch.moved) {
    const item = byId.get(move.id);
    // A move of an item this queue does not hold: the patch is not for this queue.
    if (!item || removed.has(move.id)) return null;
    placed.push({ index: move.index, item });
  }
  placed.push(...patch.added);
  placed.sort((a, b) => a.index - b.index);
  // The new queue, slot by slot: a placed item at its index, the staying ones in order in the slots between.
  const length = staying.length + placed.length;
  const items: QueueItem[] = [];
  let next = 0;
  let stay = 0;
  for (let index = 0; index < length; index += 1) {
    const at = placed[next];
    if (at && at.index === index) {
      items.push(at.item);
      next += 1;
    } else {
      const item = staying[stay];
      // No staying item left for this slot: the indexes do not fit this queue.
      if (!item) return null;
      items.push(item);
      stay += 1;
    }
  }
  // An index past the end, or two at one place: not this queue's patch either.
  if (next !== placed.length) return null;
  // The changed items in place of their old selves.
  const changed = new Map(patch.changed.map((item) => [item.id, item]));
  // Each item numbered by its place (a new object only where the place or the fields changed).
  const numbered = items.map((item, index) => {
    const now = changed.get(item.id) ?? item;
    return now.position === index ? now : { ...now, position: index };
  });
  return { items: numbered, version: patch.to };
}

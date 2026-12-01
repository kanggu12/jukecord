/**
 * The queue service: every change to a server's queue goes through here, whichever way it was asked for.
 *
 * The panel, the slash commands, the API and the CLI all call these methods, so they behave the same and each
 * change is announced once on the bus with a new version number. Every change takes its server's turn (see
 * core/lanes.ts), so two changes of one queue never interleave, whoever asks; reads do not wait. A change is made only
 * while this jukecord may still act (core/fence.ts); one asked of a jukecord that may not is refused (Halted).
 */
import type { QueueRepository } from '../store/store.ts';
import type { Bus } from './bus.ts';
import { firstVersion } from './clock.ts';
import { Fence } from './fence.ts';
import type { GuildLanes } from './lanes.ts';
import { addInTurns, inTurns, type Playing } from './turns.ts';
import { AUTOPLAY, type QueueItem } from './types.ts';

/** Where new tracks go: after the last one, right after the one playing, or at a position. */
export type InsertAt = 'end' | 'next' | number;

/** A random number in [0, 1); passed in so tests can shuffle predictably. */
export type Random = () => number;

export class QueueService {
  private readonly repo: QueueRepository;
  private readonly bus: Bus;
  private readonly lanes: GuildLanes;
  // The change counter of each server, starting from the clock when jukecord starts (see firstVersion), so it only
  // grows, across restarts too. Every live message carries the whole queue with its counter, so a client keeps the
  // newest it has seen; changes close together can arrive as one message, and the counter then jumps (see
  // web/events.ts).
  private readonly versions = new Map<string, number>();
  // Whether this jukecord may still act (core/fence.ts): one that may not writes nothing into a queue.
  private readonly fence: Fence;
  // Where every server's counter starts.
  private readonly start: number;

  constructor(
    repo: QueueRepository,
    bus: Bus,
    lanes: GuildLanes,
    fence: Fence = new Fence(),
    start: number = firstVersion(),
  ) {
    this.repo = repo;
    this.bus = bus;
    this.lanes = lanes;
    this.fence = fence;
    this.start = start;
  }

  /** A server's queue in play order. */
  list(guildId: string): Promise<QueueItem[]> {
    return this.repo.list(guildId);
  }

  /** How many tracks wait. */
  size(guildId: string): Promise<number> {
    return this.repo.count(guildId);
  }

  /** Whether a track waits in a server's queue (the audio route asks on every request, so the queue is not read). */
  contains(guildId: string, trackId: number): Promise<boolean> {
    return this.repo.has(guildId, trackId);
  }

  /** The current change counter of a server's queue. */
  version(guildId: string): number {
    return this.versions.get(guildId) ?? this.start;
  }

  /** Adds tracks (already stored as tracks) and returns the new queue items. */
  add(guildId: string, trackIds: readonly number[], at: InsertAt, addedBy: string | null): Promise<QueueItem[]> {
    // Every change of a queue takes the server's turn (see core/lanes.ts); a caller holding it already goes on in it.
    return this.change(guildId, async () => {
      // Nothing to add is not an error (an empty playlist), but it is not a change either.
      if (trackIds.length === 0) return [];
      const index = at === 'end' ? Number.MAX_SAFE_INTEGER : at === 'next' ? 0 : at;
      const items = await this.repo.insert(guildId, trackIds, index, addedBy);
      this.changed(guildId);
      return items;
    });
  }

  /** Removes one item; false when it was not there (someone else removed it or it started playing). */
  remove(guildId: string, itemId: number): Promise<boolean> {
    return this.change(guildId, async () => {
      const removed = await this.repo.remove(guildId, itemId);
      if (removed) this.changed(guildId);
      return removed;
    });
  }

  /** Moves one item to a position in the queue. */
  move(guildId: string, itemId: number, index: number): Promise<void> {
    return this.change(guildId, async () => {
      await this.repo.move(guildId, itemId, index);
      this.changed(guildId);
    });
  }

  /** Puts the queue in a given order (drag and drop of several rows, or a client that reorders locally). */
  reorder(guildId: string, itemIds: readonly number[]): Promise<void> {
    return this.change(guildId, async () => {
      await this.repo.reorder(guildId, itemIds);
      this.changed(guildId);
    });
  }

  /**
   * Shuffles the queue with Fisher-Yates, so every order is equally likely.
   *
   * The common shortcut, sorting by a random key, favours some orders; people notice when the same songs keep
   * landing first.
   */
  shuffle(guildId: string, random: Random = Math.random): Promise<void> {
    return this.change(guildId, async () => {
      const ids = (await this.repo.list(guildId)).map((item) => item.id);
      // Fewer than two items have only one order; skip the write and the event.
      if (ids.length < 2) return;
      for (let i = ids.length - 1; i > 0; i -= 1) {
        // Pick a place from 0..i and swap it into place i.
        const j = Math.floor(random() * (i + 1));
        const a = ids[i];
        const b = ids[j];
        if (a === undefined || b === undefined) continue;
        ids[i] = b;
        ids[j] = a;
      }
      await this.repo.reorder(guildId, ids);
      this.changed(guildId);
    });
  }

  /** Removes later copies of tracks that are queued more than once, keeping the first; returns how many went. */
  dedupe(guildId: string): Promise<number> {
    return this.change(guildId, async () => {
      const seen = new Set<number>();
      const extra: number[] = [];
      // The first copy keeps its place, which is what someone pressing "remove duplicates" expects.
      for (const item of await this.repo.list(guildId)) {
        if (seen.has(item.track.id)) extra.push(item.id);
        else seen.add(item.track.id);
      }
      if (extra.length === 0) return 0;
      // All of them in one transaction with one renumbering (see QueueRepository.removeMany), and one event.
      const removed = await this.repo.removeMany(guildId, extra);
      if (removed > 0) this.changed(guildId);
      return removed;
    });
  }

  /** Empties a server's queue and returns how many tracks were in it. */
  clear(guildId: string): Promise<number> {
    return this.change(guildId, async () => {
      const count = await this.repo.clear(guildId);
      if (count > 0) this.changed(guildId);
      return count;
    });
  }

  /** Takes the next item out of the queue for the player, or null when the queue is empty. */
  shift(guildId: string): Promise<QueueItem | null> {
    return this.change(guildId, async () => {
      const item = await this.repo.shift(guildId);
      if (item) this.changed(guildId);
      return item;
    });
  }

  // A change of a server's queue, in the server's turn (see core/lanes.ts; a caller holding it goes on in it), made
  // only while this jukecord may still act (core/fence.ts): a core that lost its lease takes nothing out of a queue,
  // nor puts anything in, over the next core's.
  private change<T>(guildId: string, task: () => Promise<T>): Promise<T> {
    return this.lanes.run(guildId, () => {
      this.fence.check();
      return task();
    });
  }

  // Bumps the server's counter and tells listeners.
  private changed(guildId: string): void {
    const version = this.version(guildId) + 1;
    this.versions.set(guildId, version);
    this.bus.emit('queue', { guildId, version });
  }

  /**
   * Adds tracks of one person in turns (see core/turns.ts), one after another: each goes after the last track of the
   * first round in which the person has none yet. `playing` says whose track plays (their turn under way). Returns the
   * new items with the places they ended up in; one change for all of them.
   *
   * Autoplay's tracks are nobody's turn: the rounds are people's tracks alone, and a track autoplay queued stays where
   * it is among them, after the people's tracks before it and before a new track placed after those (people's tracks go
   * before autoplay's, which only fill a queue that ran out).
   */
  addInTurns(
    guildId: string,
    trackIds: readonly number[],
    addedBy: string | null,
    playing: Playing,
  ): Promise<QueueItem[]> {
    return this.change(guildId, async () => {
      if (trackIds.length === 0) return [];
      const before = await this.repo.owners(guildId);
      // People's items, in order, and autoplay's by the people's item they follow (-1: before them all).
      const people: { id: number; addedBy: string | null }[] = [];
      const fillers = new Map<number, number[]>();
      for (const item of before) {
        if (item.addedBy !== AUTOPLAY) {
          people.push(item);
          continue;
        }
        const after = people.length - 1;
        fillers.set(after, [...(fillers.get(after) ?? []), item.id]);
      }
      // In at the end first (one insert), then the whole order written once with each new item in its turn.
      const items = await this.repo.insert(guildId, trackIds, Number.MAX_SAFE_INTEGER, addedBy);
      const order: number[] = [];
      // The people's item last written: the autoplay items after it come before the next people's item.
      let last = -1;
      const flush = () => {
        for (const id of fillers.get(last) ?? []) order.push(id);
        fillers.delete(last);
      };
      for (const index of addInTurns(
        people.map((item) => item.addedBy),
        playing,
        addedBy,
        items.length,
      )) {
        // An item already there by its index, a new one as -(its place among the new ones + 1).
        if (index >= 0) {
          flush();
          const id = people[index]?.id;
          if (id !== undefined) order.push(id);
          last = index;
        } else {
          const id = items[-index - 1]?.id;
          if (id !== undefined) order.push(id);
        }
      }
      flush();
      await this.repo.reorder(guildId, order);
      this.changed(guildId);
      const places = new Map(order.map((id, index) => [id, index]));
      return items.map((item) => ({ ...item, position: places.get(item.id) ?? item.position }));
    });
  }

  /**
   * Puts the whole queue in turns once (see core/turns.ts) and returns how many tracks changed place. Autoplay's tracks
   * are nobody's turn: they go after people's, in their order.
   */
  takeTurns(guildId: string, playing: Playing): Promise<number> {
    return this.change(guildId, async () => {
      const items = await this.repo.owners(guildId);
      const people = items.filter((item) => item.addedBy !== AUTOPLAY);
      const order = [
        ...inTurns(
          people.map((item) => item.addedBy),
          playing,
        ).flatMap((index) => (people[index] ? [people[index].id] : [])),
        ...items.filter((item) => item.addedBy === AUTOPLAY).map((item) => item.id),
      ];
      const moved = order.filter((id, index) => items[index]?.id !== id).length;
      // Already in turns: nothing written, and no change for the panels.
      if (moved === 0) return 0;
      await this.repo.reorder(guildId, order);
      this.changed(guildId);
      return moved;
    });
  }

  /** How many tracks one person has waiting in a server's queue (null: the host's). */
  countBy(guildId: string, addedBy: string | null): Promise<number> {
    return this.repo.countBy(guildId, addedBy);
  }
}

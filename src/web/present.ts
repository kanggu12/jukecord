/**
 * Turns jukecord's own objects into what the API sends: tracks without their internal fields, and people's names
 * beside their Discord IDs.
 *
 * The response schemas drop anything they do not list, so these functions are about adding (names) and shaping
 * (mutable arrays for the schema types), not about hiding; hiding is the schemas' job.
 */
import type { StatsView, WrappedView } from '../app/actions.ts';
import type { PlayerSnapshot } from '../core/player.ts';
import {
  AUTOPLAY,
  type HistoryEntry,
  type LikedTrack,
  type Playlist,
  type QueueItem,
  type Track,
} from '../core/types.ts';
import type { ListenLinkRow, Person, UserRepository } from '../store/store.ts';

/** A track as the API shows it. */
export function track(value: Track) {
  return {
    id: value.id,
    url: value.url,
    title: value.title,
    uploader: value.uploader,
    durationMs: value.durationMs,
    thumbnail: value.thumbnail,
  };
}

/**
 * What stands for a person in `addedBy` where a guest of a listening link is shown who added a track: a word no ID is,
 * as "autoplay" is. A guest gets the name alone (`addedByName`), never the Discord user ID or a member's key: the link
 * is posted for people without Discord, and gives them the least that listening needs.
 */
export const SOMEONE = 'someone';

/** Who added something, as a guest sees it: the host (null) and autoplay as they are, anyone else as SOMEONE. */
export function guestAddedBy(addedBy: string | null): string | null {
  return addedBy === null || addedBy === AUTOPLAY ? addedBy : SOMEONE;
}

/** A queue's items or a player as a guest of a listening link sees them: who added each by name only. */
export function forGuest<T extends { readonly addedBy: string | null }>(value: T): T {
  return { ...value, addedBy: guestAddedBy(value.addedBy) };
}

/** A whole queue as a guest sees it (see forGuest). */
export function queueForGuest<T extends { readonly items: readonly { readonly addedBy: string | null }[] }>(
  value: T,
): T {
  return { ...value, items: value.items.map((item) => forGuest(item)) };
}

/** Looks up names for the IDs in a response, once per response (read from the database, so each answers later). */
export class Presenter {
  private readonly users: UserRepository;

  constructor(users: UserRepository) {
    this.users = users;
  }

  // The display name of an ID, or null for the host (no ID) and people jukecord has not met. Autoplay is named as it
  // is (the panel and the bot say it in the reader's language).
  private nameOf(people: Map<string, Person>, id: string | null): string | null {
    if (id === AUTOPLAY) return 'Autoplay';
    return id === null ? null : (people.get(id)?.name ?? null);
  }

  async items(values: readonly QueueItem[]) {
    const people = await this.users.many(values.flatMap((item) => (item.addedBy ? [item.addedBy] : [])));
    return values.map((item) => ({
      id: item.id,
      position: item.position,
      track: track(item.track),
      addedBy: item.addedBy,
      addedByName: this.nameOf(people, item.addedBy),
      addedAt: item.addedAt,
    }));
  }

  async queue(value: { items: readonly QueueItem[]; version: number }) {
    return { items: await this.items(value.items), version: value.version };
  }

  async player(snapshot: PlayerSnapshot) {
    const people = await this.users.many(snapshot.addedBy ? [snapshot.addedBy] : []);
    return {
      guildId: snapshot.guildId,
      status: snapshot.status,
      track: snapshot.track ? track(snapshot.track) : null,
      addedBy: snapshot.addedBy,
      addedByName: this.nameOf(people, snapshot.addedBy),
      positionMs: snapshot.positionMs,
      at: snapshot.at,
      durationMs: snapshot.durationMs,
      error: snapshot.error,
      repeat: snapshot.repeat,
      progress: snapshot.progress,
      version: snapshot.version,
      notice: snapshot.notice,
      waiting: snapshot.waiting,
      stopAfter: snapshot.stopAfter,
      autoplay: snapshot.autoplay,
    };
  }

  async history(entries: readonly HistoryEntry[]) {
    const people = await this.users.many(entries.flatMap((entry) => (entry.addedBy ? [entry.addedBy] : [])));
    return entries.map((entry) => ({
      id: entry.id,
      track: track(entry.track),
      addedBy: entry.addedBy,
      addedByName: this.nameOf(people, entry.addedBy),
      playedAt: entry.playedAt,
      playedMs: entry.playedMs,
    }));
  }

  playlist(value: Playlist) {
    return {
      id: value.id,
      name: value.name,
      createdBy: value.createdBy,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
      size: value.size,
    };
  }

  /** Listening links with their makers' names. */
  async listenLinks(links: readonly ListenLinkRow[]) {
    const people = await this.users.many(links.flatMap((link) => (link.createdBy ? [link.createdBy] : [])));
    return links.map((link) => ({
      id: link.id,
      createdBy: link.createdBy,
      createdByName: this.nameOf(people, link.createdBy),
      createdAt: link.createdAt,
      expiresAt: link.expiresAt,
      guests: link.guests,
      maxGuests: link.maxGuests,
    }));
  }

  liked(entry: LikedTrack) {
    return { track: track(entry.track), likedAt: entry.likedAt };
  }

  async stats(view: StatsView) {
    const people = await this.users.many(view.topPeople.flatMap((entry) => (entry.userId ? [entry.userId] : [])));
    return {
      span: view.span,
      from: view.from,
      plays: view.plays,
      playedMs: view.playedMs,
      tracks: view.tracks,
      people: view.people,
      days: view.days.map((day) => ({ ...day })),
      hours: [...view.hours],
      topTracks: view.topTracks.map((entry) => ({
        track: track(entry.track),
        plays: entry.plays,
        playedMs: entry.playedMs,
      })),
      topPeople: view.topPeople.map((entry) => ({
        userId: entry.userId,
        name: this.nameOf(people, entry.userId),
        avatar: entry.userId ? (people.get(entry.userId)?.avatar ?? null) : null,
        plays: entry.plays,
        playedMs: entry.playedMs,
      })),
    };
  }

  async wrapped(view: WrappedView) {
    // The names of the top people and of whoever added the first track, looked up once.
    const ids = [...view.topPeople.map((entry) => entry.userId), view.firstPlay?.addedBy ?? null];
    const people = await this.users.many(ids.flatMap((id) => (id ? [id] : [])));
    const first = view.firstPlay;
    return {
      period: { ...view.period },
      plays: view.plays,
      playedMs: view.playedMs,
      tracks: view.tracks,
      people: view.people,
      days: view.days,
      topTracks: view.topTracks.map((entry) => ({
        track: track(entry.track),
        plays: entry.plays,
        playedMs: entry.playedMs,
      })),
      topPeople: view.topPeople.map((entry) => ({
        userId: entry.userId,
        name: this.nameOf(people, entry.userId),
        avatar: entry.userId ? (people.get(entry.userId)?.avatar ?? null) : null,
        plays: entry.plays,
        playedMs: entry.playedMs,
      })),
      weekdays: [...view.weekdays],
      hours: [...view.hours],
      longestDay: view.longestDay ? { ...view.longestDay } : null,
      firstTrack: first
        ? {
            track: track(first.track),
            playedAt: first.playedAt,
            addedBy: first.addedBy,
            addedByName: this.nameOf(people, first.addedBy),
          }
        : null,
      song: view.song
        ? { track: track(view.song.track), plays: view.song.plays, playedMs: view.song.playedMs, days: view.song.days }
        : null,
      keptFrom: view.keptFrom,
      years: [...view.years],
      months: [...view.months],
    };
  }
}

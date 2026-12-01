/**
 * The things jukecord keeps and passes around: tracks, queue items, history entries and playlists.
 *
 * These are plain data, the same shape whether they come from the database, go out over the API or appear in the
 * panel, so every part of jukecord agrees on what a track is.
 */

/** Something that can be played: one video or sound page that yt-dlp can fetch. */
export interface Track {
  /** The database row ID; stable for the life of the data directory. */
  readonly id: number;
  /** The normalised address used as the cache key, so two spellings of one video share one cached file. */
  readonly source: string;
  /** The address of the page itself, for people to open. */
  readonly url: string;
  readonly title: string;
  /** The channel or account that published it, when the site says. */
  readonly uploader: string | null;
  /** Length in milliseconds; null for live streams and sites that do not say. */
  readonly durationMs: number | null;
  /** A picture for the queue and the disc in the panel, when the site has one. */
  readonly thumbnail: string | null;
  /** Integrated loudness in LUFS, measured once when the track is first prepared, so later plays skip measuring. */
  readonly loudness: number | null;
}

// The start of the source of a track a playlist file described (see describedSource): no address starts so.
const DESCRIBED = 'described ';

/**
 * The source of a track a playlist file described for one server (jukecord's JSON, an M3U's #EXTINF): the file's
 * title, uploader, picture and length are kept for that server's playlists alone, apart from the address's own track,
 * which only a lookup on its site makes. A file made the address's own track before: whoever added the address
 * afterwards, in any server, got the file's words and length, and a length made up let a longer track past the limit.
 * Such a track is looked up for real when it is got ready to play (the media preparer's realize).
 */
export function describedSource(guildId: string, source: string): string {
  return `${DESCRIBED}${guildId} ${source}`;
}

/** Whether a track is one a playlist file described (see describedSource), not one looked up on its site. */
export function isDescribed(track: { readonly source: string }): boolean {
  return track.source.startsWith(DESCRIBED);
}

/** What is known about a track before it has a row: what metadata lookup returns. */
export interface NewTrack {
  readonly source: string;
  readonly url: string;
  readonly title: string;
  readonly uploader: string | null;
  readonly durationMs: number | null;
  readonly thumbnail: string | null;
  /** What the site says the recording is, when it says (YouTube Music's song, artist and album): for its lyrics. */
  readonly music?: { readonly artist: string; readonly title: string; readonly album: string | null } | null;
}

/** One place in a server's queue. The same track can be queued twice; each gets its own item. */
export interface QueueItem {
  readonly id: number;
  /** The Discord server (guild) whose queue this is. */
  readonly guildId: string;
  /** Zero-based place in the queue, kept dense (0, 1, 2, ...) after every change. */
  readonly position: number;
  readonly track: Track;
  /** The Discord user who added it, or null when it came from the CLI or a panel without a login. */
  readonly addedBy: string | null;
  /** When it was added, in milliseconds since the epoch. */
  readonly addedAt: number;
}

/** A track that was played, for the history list, "play again" and the statistics. */
export interface HistoryEntry {
  readonly id: number;
  readonly guildId: string;
  readonly track: Track;
  readonly addedBy: string | null;
  /** When it started playing. */
  readonly playedAt: number;
  /** How long it actually played, so a skip after five seconds does not count as a full listen. */
  readonly playedMs: number;
}

/** A saved list of tracks that can be loaded back into a queue. */
export interface Playlist {
  readonly id: number;
  readonly guildId: string;
  readonly name: string;
  readonly createdBy: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** How many tracks it holds. */
  readonly size: number;
}

/**
 * Who added the tracks autoplay queues, in the place of a Discord user ID: a word no Discord ID can be (IDs are
 * digits), so the queue, the history and the player carry it as they carry a person, and every place that names who
 * added a track can say "Autoplay" instead.
 */
export const AUTOPLAY = 'autoplay';

/**
 * A person's ID when it is a Discord user's (17 to 20 digits); null for anyone else's: a member of the host's identity
 * provider or directory has a key of their own (`oidc:…`, `ldap:…`), the host and autoplay none that Discord knows.
 */
export function discordUserId(id: string | null): string | null {
  return id !== null && /^\d{17,20}$/.test(id) ? id : null;
}

/** A track someone liked, with when. */
export interface LikedTrack {
  readonly track: Track;
  readonly likedAt: number;
}

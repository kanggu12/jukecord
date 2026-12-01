/**
 * yt-dlp: looking tracks up (title, length, picture) and downloading their audio.
 *
 * yt-dlp needs a JavaScript runtime for YouTube's player code. The image has Node (jukecord runs on it), so yt-dlp is
 * told to use Node instead of Deno, which it would look for by default and which the image does not carry. Only a
 * yt-dlp that takes the option is told (2025.11.12 and newer): a distribution's older one (Debian's 2025.04.30, Ubuntu's
 * 2022.04.08) refused it, so nothing ever played from source; such a one still plays direct links and other sites, and
 * is said to be too old for YouTube (the doctor, the start, and a YouTube lookup that fails).
 * User and system yt-dlp config files are ignored, so a stray ~/.config/yt-dlp/config cannot change what jukecord does.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
// YouTube's bot check is shared with the reasons people are shown (core/reasons.ts).
import { BOT_CHECK } from '../core/reasons.ts';
import type { NewTrack } from '../core/types.ts';
import type { ToolMeter, ToolTask, ToolWatch } from '../metrics/media.ts';
import type { FileTags } from './ffmpeg.ts';
import { childEnv, lastLines, ProcessError, type RunOptions, type RunResult, run, watch } from './process.ts';
import { canonicalSource, type Input, isPlaylistAddress, youtubeVideoId } from './source.ts';

// Whether an address is YouTube's (a video's, a playlist's, a channel's), whose lookups need its scripts run.
function isYouTube(url: URL): boolean {
  return /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i.test(url.hostname);
}

// Whether a track's address, as text, is YouTube's: its download needs the scripts run as its lookup did.
function youtubeAddress(address: string): boolean {
  try {
    return isYouTube(new URL(address));
  } catch {
    // Not an address at all: nothing of YouTube's.
    return false;
  }
}

/** The first yt-dlp that takes --js-runtimes, and runs YouTube's scripts with a JavaScript runtime it is given. */
export const JS_RUNTIMES_SINCE = '2025.11.12';

// A yt-dlp version's date as numbers ("2025.04.30", a nightly's "2025.11.12.232850" too), or null for words that are
// not a version of yt-dlp's (a fork's own): compared as dates, part by part.
function versionParts(version: string): number[] | null {
  const match = /^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:\.(\d+))?/.exec(version.trim());
  if (!match) return null;
  return match.slice(1).map((part) => Number(part ?? 0));
}

/** Whether a yt-dlp version is older than another (false when either cannot be read as one). */
export function olderThan(version: string, than: string): boolean {
  const a = versionParts(version);
  const b = versionParts(than);
  if (!a || !b) return false;
  for (let index = 0; index < 4; index += 1) {
    const x = a[index] ?? 0;
    const y = b[index] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

/**
 * Why a yt-dlp of this version cannot play YouTube, with what to do, or null when it can: one older than
 * JS_RUNTIMES_SINCE cannot run YouTube's scripts. It plays the other sites and direct links all the same.
 */
export function tooOldForYouTube(version: string): string | null {
  if (!olderThan(version, JS_RUNTIMES_SINCE)) return null;
  return `yt-dlp ${version.trim()} is too old for YouTube, which needs ${JS_RUNTIMES_SINCE} or newer (other sites and direct links play): update it the way it was installed (yt-dlp -U for yt-dlp's own program, pipx upgrade yt-dlp, the system's package), or name a newer one in JUKECORD_YTDLP`;
}

// WebM/Opus is what YouTube serves best and ffmpeg reads it from a pipe; anything else as a fallback.
const AUDIO_FORMAT = 'bestaudio[ext=webm]/bestaudio/best';
// The largest file fetched whole (see audioToFile): three hours of audio at 320 kbit/s is about 430 MB.
const WHOLE_FILE_MAX = '512M';

export interface YtDlpOptions {
  /** The yt-dlp program. */
  readonly binary: string;
  /** The JavaScript runtime yt-dlp uses for YouTube ("node", or "node:/path/to/node"). */
  readonly jsRuntime: string;
  /** How long a lookup may take. */
  readonly timeoutMs: number;
  /** The most tracks one playlist adds; a 5,000-track playlist would bury the queue. */
  readonly maxPlaylist: number;
  /** A Netscape cookies file passed to yt-dlp (needed when YouTube asks the server to sign in), or null. */
  readonly cookies?: string | null;
  /**
   * Where yt-dlp keeps what it learns between runs (YouTube's player code and its solved challenges). Without it
   * yt-dlp looks under the home directory, which the image's user does not have, and fetches it all again each time.
   */
  readonly cacheDir?: string | null;
  /** The proxy every connection of yt-dlp goes through (the address guard, egress.ts), or null for none. */
  readonly proxy?: string | null;
  /**
   * What the proxy the environment names said when it did not carry yt-dlp's connections since a time (the address
   * guard's troubleSince), or null: a run cut off at its time limit is said by it (see proxied).
   */
  readonly proxyTrouble?: (since: number) => string | null;
  /** Counts the runs (the metrics, and whether yt-dlp is there at all); none in tests that do not look. */
  readonly tools?: ToolWatch;
  /**
   * Reads a file's own tags and length at an address (FFmpeg, src/media/ffmpeg.ts), for a direct link to a file: yt-dlp
   * names such a track by the file's name and says no length. None: a direct link keeps what yt-dlp says.
   */
  readonly probe?: (url: string, signal?: AbortSignal) => Promise<FileTags>;
}

// Titles YouTube gives entries that cannot be played; they are left out of an added playlist.
const UNPLAYABLE_TITLE = /^\[(private|deleted) video\]$/i;

// Narrowing helpers for yt-dlp's JSON, whose fields vary by site and by version.
function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}
function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// The largest thumbnail of a flat playlist entry (they come as a list, smallest first).
function lastThumbnail(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  for (let index = value.length - 1; index >= 0; index -= 1) {
    const url = text(record(value[index])?.url);
    if (url) return url;
  }
  return null;
}

/**
 * Turns one entry of yt-dlp's JSON (a video, or a flat playlist entry) into a track, or null when it cannot be
 * played: private or deleted, live or upcoming (a stream with no end would hold the queue), or without an address.
 */
export function trackFromEntry(entry: Record<string, unknown>): NewTrack | null {
  const id = text(entry.id);
  // A flat YouTube entry may have only an ID; build its address from it.
  const page =
    text(entry.webpage_url) ??
    text(entry.url) ??
    (entry.ie_key === 'Youtube' && id ? `https://www.youtube.com/watch?v=${id}` : null);
  if (!page) return null;
  const title = text(entry.title);
  if (!title || UNPLAYABLE_TITLE.test(title)) return null;
  if (entry.is_live === true || entry.live_status === 'is_live' || entry.live_status === 'is_upcoming') return null;
  let url: URL;
  try {
    url = new URL(page);
  } catch {
    return null;
  }
  // Only web pages: an entry pointing at file:, data: or javascript: is not something to fetch or to link to.
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const source = canonicalSource(url);
  const seconds = number(entry.duration);
  // What the recording is, when YouTube says (a song from its music catalogue): the song, its first artist (the
  // `artist` field joins them all with commas) and the album.
  const song = text(entry.track);
  const artist = (Array.isArray(entry.artists) ? text(entry.artists[0]) : null) ?? text(entry.artist);
  return {
    source,
    // YouTube addresses are shown in their clean form; other sites keep the page address they gave.
    url: youtubeVideoId(url) ? source : page,
    title: title.trim(),
    uploader: text(entry.uploader) ?? text(entry.channel) ?? text(entry.artist) ?? null,
    durationMs: seconds === null ? null : Math.round(seconds * 1000),
    thumbnail: text(entry.thumbnail) ?? lastThumbnail(entry.thumbnails),
    // Only when both are said: a song without its artist finds no lyrics, and the title is read instead.
    ...(song && artist
      ? { music: { artist: artist.trim(), title: song.trim(), album: text(entry.album)?.trim() ?? null } }
      : {}),
  };
}

/**
 * A track of a direct link with what its file says of itself: its title and artist in place of the file's name (yt-dlp
 * names it by its address), its length where yt-dlp says none, and the song it is, for its lyrics. What the file does
 * not say stays as yt-dlp had it.
 */
export function withFileTags(track: NewTrack, tags: FileTags): NewTrack {
  const title = tags.title?.trim() || null;
  const artist = tags.artist?.trim() || null;
  return {
    ...track,
    title: title ?? track.title,
    // The performer where a site would name its channel.
    uploader: artist ?? track.uploader,
    durationMs: tags.durationMs ?? track.durationMs,
    // Both a title and an artist name a recording; lyrics are found by them.
    ...(title && artist ? { music: { artist, title, album: tags.album?.trim() || null } } : {}),
  };
}

/** Turns yt-dlp's -J output (one video, a playlist, or search results) into tracks, at most `limit` of them. */
export function tracksFromInfo(info: unknown, limit: number): NewTrack[] {
  const root = record(info);
  if (!root) return [];
  // Playlists and searches have entries; a single video is the root itself.
  const entries = Array.isArray(root.entries) ? root.entries : [root];
  const tracks: NewTrack[] = [];
  for (const entry of entries) {
    const item = record(entry);
    const track = item ? trackFromEntry(item) : null;
    if (track) tracks.push(track);
    if (tracks.length >= limit) break;
  }
  return tracks;
}

// The progress line yt-dlp is asked to print: a marker, bytes so far, total bytes, and the estimate when the total is
// not known yet ("NA" for missing values).
export const PROGRESS_TEMPLATE =
  'download:[jukecord-progress] %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s';

/** Reads one of those lines into a fraction from 0 to 1, or null for any other line. */
export function parseProgress(line: string): number | null {
  const match = /\[jukecord-progress\] (\S+) (\S+) (\S+)/.exec(line);
  if (!match) return null;
  const done = Number(match[1]);
  // The real total when the site gave one, otherwise yt-dlp's estimate.
  const total = Number(match[2]) || Number(match[3]);
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) return null;
  return Math.min(1, done / total);
}

// What YouTube says when it wants this address to sign in before serving it.

/** The message for a failed yt-dlp run: its last lines, or what to do when YouTube is asking for a sign-in. */
export function ytdlpFailure(stderr: string, code: number | null): string {
  if (BOT_CHECK.test(stderr)) {
    return 'YouTube asks this server to sign in to prove it is not a bot; give jukecord a cookies file (JUKECORD_YTDLP_COOKIES)';
  }
  // An option this yt-dlp does not know: it is older than jukecord's (its usage and the option, not "failed").
  const unknown = /no such option: (\S+)/.exec(stderr)?.[1];
  if (unknown) {
    return `this yt-dlp does not take ${unknown}, which jukecord gives it: it is too old; update it the way it was installed, or name a newer one in JUKECORD_YTDLP`;
  }
  return `yt-dlp failed: ${lastLines(stderr) || `exit ${code}`}`;
}

// run() for yt-dlp, with its failures explained (see ytdlpFailure).
async function runExplained(binary: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
  try {
    return await run(binary, args, options);
  } catch (error) {
    if (error instanceof ProcessError && error.result && error.result.code !== 0 && error.result.signal === null) {
      throw new ProcessError(ytdlpFailure(error.result.stderr, error.result.code), error.result);
    }
    throw error;
  }
}

export class YtDlp {
  private readonly options: YtDlpOptions;
  // The installed version as last asked (what the options given to it depend on); null until it has answered. Asked
  // once, and again where it may have been updated in place since (see versionFor and version).
  private installed: Promise<string | null> | null = null;

  constructor(options: YtDlpOptions) {
    this.options = options;
  }

  /**
   * The installed version, asked of yt-dlp once and kept; null when it cannot be asked (no yt-dlp there: every run
   * fails then, with its own words), which is asked again next time.
   */
  installedVersion(): Promise<string | null> {
    this.installed ??= this.version().catch(() => {
      // Not kept: yt-dlp may be put in place later (a mount, an update), and is asked again then.
      this.installed = null;
      return null;
    });
    return this.installed;
  }

  // The version a run's options go by: the one kept, asked again first by a YouTube run while the one kept is too old
  // for YouTube. The start's warning and doctor tell the host to update it in place (yt-dlp -U, pipx, the system's
  // package); every YouTube run then went on without --js-runtimes, said to be too old, until jukecord restarted.
  private async versionFor(youtube: boolean): Promise<string | null> {
    const asked = this.installedVersion();
    const kept = await asked;
    // Another site, or a version YouTube can use (or none to go by): as it is. A yt-dlp too old is asked once per
    // YouTube run, which fails anyway with it.
    if (!youtube || kept === null || !olderThan(kept, JS_RUNTIMES_SINCE)) return kept;
    // Asked again once for the runs that found it too old together: the first starts the question, the others take
    // its answer (and a newer answer already in, from doctor, is taken as it is).
    if (this.installed === asked) this.installed = null;
    return this.installedVersion();
  }

  // Whether a failure of a YouTube lookup comes from a yt-dlp too old for YouTube: said so, in place of its own words.
  private async explainOld(error: unknown): Promise<never> {
    const version = await this.installedVersion();
    const old = version === null ? null : tooOldForYouTube(version);
    // Its own words after it, for the log; the reason people are shown is the age (core/reasons.ts).
    if (old && error instanceof ProcessError) throw new ProcessError(`${old}; ${error.message}`, error.result);
    throw error;
  }

  /** The meter of one run for `task`, started now (for a run that another part watches: the download into ffmpeg). */
  meter(task: ToolTask): ToolMeter | undefined {
    return this.options.tools?.start('yt-dlp', task);
  }

  // A run cut off at its time limit while the proxy the environment names carried none of its connections (one that
  // does not answer, one that wants a login of its own): said as the proxy's failure, in its words, which the reasons
  // name (core/reasons.ts). yt-dlp tried again and again without a word (--no-warnings), and the time limit said only
  // that getting it took too long, a minute later, with doctor finding nothing wrong.
  private proxied(error: unknown, since: number): unknown {
    if (!(error instanceof ProcessError) || !/ took longer than /.test(error.message)) return error;
    const trouble = this.options.proxyTrouble?.(since) ?? null;
    return trouble ? new ProcessError(`${error.message}, while ${trouble}`, error.result) : error;
  }

  // The options of one run: its time limit and cancellation, and its meter.
  private runOptions(task: ToolTask, timeoutMs: number, signal?: AbortSignal): RunOptions {
    const meter = this.meter(task);
    return { timeoutMs, ...(signal ? { signal } : {}), ...(meter ? { meter } : {}) };
  }

  // Arguments every run shares: no config files, no warnings in the output we parse, Node as the JS runtime for a
  // yt-dlp that takes it (an older one refuses every run that names it; one that cannot be asked gets it, as before).
  // `youtube`: the run is YouTube's, which asks again for a version too old for it (see versionFor).
  private async common(youtube: boolean): Promise<string[]> {
    const args = ['--ignore-config', '--no-warnings'];
    const version = await this.versionFor(youtube);
    if (version === null || !olderThan(version, JS_RUNTIMES_SINCE)) args.push('--js-runtimes', this.options.jsRuntime);
    if (this.options.cacheDir) args.push('--cache-dir', this.options.cacheDir);
    // Redirects, playlist entries and the media itself go through the guard, which connects to public addresses only.
    if (this.options.proxy) args.push('--proxy', this.options.proxy);
    // The cookies of a signed-in browser get past YouTube's bot check on a server it distrusts.
    if (this.options.cookies) args.push('--cookies', this.options.cookies);
    return args;
  }

  /**
   * The installed yt-dlp version, asked now, for the doctor command, the update check and /readyz; what it says is
   * what the runs go by from then on, so an update or a change doctor reads is no longer one only doctor sees.
   */
  async version(signal?: AbortSignal): Promise<string> {
    const result = await run(this.options.binary, ['--version'], this.runOptions('version', 15_000, signal));
    const version = result.stdout.trim();
    this.installed = Promise.resolve(version);
    return version;
  }

  /**
   * Looks up what an input adds: one track for a video or a search, all of them (up to the limit) for a playlist.
   * Flat listing keeps a 300-track playlist to one request instead of 300.
   */
  async lookup(input: Input, signal?: AbortSignal): Promise<NewTrack[]> {
    // A search is YouTube's, and so is a YouTube address: its options go by the version asked again while the one kept
    // is too old for YouTube, and a yt-dlp too old for it says so when it fails.
    const youtube = input.kind === 'search' || youtubeVideoId(input.url) !== null || isYouTube(input.url);
    const args = [
      ...(await this.common(youtube)),
      '-J',
      '--flat-playlist',
      '--playlist-end',
      String(this.options.maxPlaylist),
    ];
    if (input.kind === 'search') {
      // The first result only: a search that adds ten tracks surprises people.
      args.push(`ytsearch1:${input.query}`);
    } else {
      // A video address with list= is that one video; only real playlist pages add the whole list.
      if (!isPlaylistAddress(input.url)) args.push('--no-playlist');
      args.push(input.url.href);
    }
    // When it started, for what the proxy said meanwhile (see proxied).
    const since = Date.now();
    const result = await runExplained(
      this.options.binary,
      args,
      this.runOptions('lookup', this.options.timeoutMs, signal),
    ).catch((error: unknown) => {
      const said = this.proxied(error, since);
      return youtube ? this.explainOld(said) : Promise.reject(said);
    });
    let info: unknown;
    try {
      info = JSON.parse(result.stdout);
    } catch {
      throw new ProcessError('yt-dlp printed something that is not JSON', result);
    }
    const tracks = tracksFromInfo(info, this.options.maxPlaylist);
    if (tracks.length === 0) {
      throw new ProcessError(input.kind === 'search' ? 'nothing was found' : 'there is nothing playable there', result);
    }
    // A direct link to a file (yt-dlp's generic page for one, `direct`): yt-dlp names it by the file's name and says no
    // length, so the file is asked what it is.
    const [only] = tracks;
    if (only && tracks.length === 1 && record(info)?.direct === true && this.options.probe)
      return [withFileTags(only, await this.options.probe(only.url, signal))];
    return tracks;
  }

  /**
   * Downloads a track's best audio (the same choice as audio()) into a file. For the few files ffmpeg cannot read as
   * they arrive, an MP4 whose index comes at its end: ffmpeg then reads it from the disk, where it can look ahead.
   * Progress is reported as audio() reports it; a file over WHOLE_FILE_MAX (a site with only a long video, say) is
   * not fetched.
   */
  async audioToFile(
    url: string,
    file: string,
    signal: AbortSignal,
    timeoutMs: number,
    onProgress?: (fraction: number) => void,
  ): Promise<void> {
    const args = [
      // A YouTube track's by its address, as its lookup was (see versionFor).
      ...(await this.common(youtubeAddress(url))),
      '--format',
      AUDIO_FORMAT,
      '--no-playlist',
      '--max-filesize',
      WHOLE_FILE_MAX,
      // Straight into the file named, writing over a leftover, with one progress line per update.
      '--no-part',
      '--force-overwrites',
      '--progress',
      '--newline',
      '--progress-template',
      PROGRESS_TEMPLATE,
      '--output',
      file,
      url,
    ];
    // Its own process group, so a kill ends what yt-dlp started too (see process.ts).
    const child = spawn(this.options.binary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
      env: childEnv(),
    });
    // When it started, for what the proxy said meanwhile (see proxied).
    const since = Date.now();
    const watching = watch(child, 'yt-dlp', this.runOptions('download-file', timeoutMs, signal)).catch(
      (error: unknown) => Promise.reject(this.proxied(error, since)),
    );
    // Progress lines come on stdout when the audio goes to a file; both streams are read, line by line.
    if (onProgress) {
      for (const stream of [child.stdout, child.stderr]) {
        let pending = '';
        stream?.on('data', (chunk: Buffer) => {
          pending += chunk.toString('utf8');
          const lines = pending.split(/\r?\n/);
          pending = lines.pop() ?? '';
          for (const line of lines) {
            const fraction = parseProgress(line);
            if (fraction !== null) onProgress(fraction);
          }
        });
      }
    }
    // A cancel or the time limit rejects here with its own reason ("cancelled", "took longer than ..."); a failure of
    // yt-dlp's own gets the same short reason a stream gives (a removed video, YouTube's bot check ...).
    const result = await watching;
    if (result.code !== 0) throw new ProcessError(ytdlpFailure(result.stderr, result.code), result);
    // yt-dlp skips a file over --max-filesize and still ends well.
    if (!fs.existsSync(file)) {
      throw new ProcessError(`the file is larger than jukecord fetches whole (${WHOLE_FILE_MAX}B)`, result);
    }
  }

  /**
   * Starts downloading a track's best audio to stdout. The caller pipes stdout into ffmpeg and watches both
   * processes (see ffmpeg.ts); keeping the download in a pipe means no second temporary file.
   */
  async audio(url: string): Promise<ChildProcess> {
    const args = [
      // A YouTube track's by its address, as its lookup was (see versionFor).
      ...(await this.common(youtubeAddress(url))),
      '--format',
      AUDIO_FORMAT,
      '--no-playlist',
      // One progress line per update on stderr (stdout carries the audio), in a form parseProgress reads.
      '--progress',
      '--newline',
      '--progress-template',
      PROGRESS_TEMPLATE,
      '--output',
      '-',
      url,
    ];
    // Its own process group, so a kill ends what yt-dlp started too (ffmpeg, for sites that stream in pieces).
    return spawn(this.options.binary, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: childEnv() });
  }

  /**
   * What YouTube finds for some words: up to `limit` tracks in its order, from one flat listing (titles, channels,
   * lengths and pictures, nothing opened one by one). Live streams are left out, so fewer may come back; finding
   * nothing is an empty list, not a failure.
   */
  async search(words: string, limit: number, signal?: AbortSignal): Promise<NewTrack[]> {
    const count = Math.max(1, Math.min(20, Math.floor(limit)));
    const args = [
      // A search is YouTube's.
      ...(await this.common(true)),
      '-J',
      '--flat-playlist',
      '--playlist-end',
      String(count),
      `ytsearch${count}:${words}`,
    ];
    return this.listing('search', args, count, signal);
  }

  /**
   * YouTube's mix of a video: the tracks it would play after it (the video itself first), at most `limit`, from one
   * flat listing. Autoplay's "related" picks from it.
   */
  async mix(videoId: string, limit: number, signal?: AbortSignal): Promise<NewTrack[]> {
    const count = Math.max(1, Math.min(50, Math.floor(limit)));
    // A watch address with the mix's list (RD and the video's ID) is the mix itself: without --no-playlist, yt-dlp
    // lists the playlist rather than the one video.
    const page = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&list=RD${encodeURIComponent(videoId)}`;
    // A mix is YouTube's.
    const args = [...(await this.common(true)), '-J', '--flat-playlist', '--playlist-end', String(count), page];
    return this.listing('mix', args, count, signal);
  }

  // Runs one -J listing (a search, a mix) and reads its entries into tracks (none is an empty list).
  private async listing(
    task: ToolTask,
    args: readonly string[],
    count: number,
    signal?: AbortSignal,
  ): Promise<NewTrack[]> {
    // A search and a mix are YouTube's: a yt-dlp too old for it says so when it fails, and one cut off while the proxy
    // did not answer says that (see proxied).
    const since = Date.now();
    const result = await runExplained(
      this.options.binary,
      args,
      this.runOptions(task, this.options.timeoutMs, signal),
    ).catch((error: unknown) => this.explainOld(this.proxied(error, since)));
    let info: unknown;
    try {
      info = JSON.parse(result.stdout);
    } catch {
      throw new ProcessError('yt-dlp printed something that is not JSON', result);
    }
    return tracksFromInfo(info, count);
  }
}

/**
 * Getting a track ready to play: from the cache when it is there, otherwise downloaded and encoded into the cache.
 *
 * Two callers asking for the same track (the player and the prefetcher, typically) share one download. The download
 * is cancelled only when every caller has given up on it, so a skipped track that the prefetcher still wants keeps
 * downloading, and a track nobody wants any more stops at once.
 *
 * Across every server, tracks fetched ahead of time take turns within a limit, and tracks somebody waits for within a
 * larger one, ahead of them (see slots.ts), so a few servers fetching ahead, or a crowd pressing skip, cannot take a
 * small machine over.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FetchWatch } from '../app/alerts.ts';
import { steadyNow } from '../core/clock.ts';
import { fetchLimitMs, type MediaPreparer, type PreparedMedia } from '../core/player.ts';
import { isDescribed, type Track } from '../core/types.ts';
import type { Logger } from '../log.ts';
import { type FetchMetrics, failureKind, fetchMetrics } from '../metrics/media.ts';
import { type Metrics, NO_METRICS } from '../metrics/registry.ts';
import { ConnectionError } from '../store/network.ts';
import type { TrackRepository } from '../store/store.ts';
import { BusyError } from './busy.ts';
import { type CopyKind, MediaCache } from './cache.ts';
import { oggOpusToCaf } from './caf.ts';
import type { Ffmpeg } from './ffmpeg.ts';
import { oggOpusDurationMs } from './ogg.ts';
import { defaultLimit, type Priority, Slots, type Ticket } from './slots.ts';
import type { YtDlp } from './ytdlp.ts';

export interface MediaOptions {
  readonly cache: MediaCache;
  readonly ytdlp: YtDlp;
  readonly ffmpeg: Ffmpeg;
  readonly tracks: TrackRepository;
  readonly log: Logger;
  /** How long one download and encode may take. */
  readonly timeoutMs: number;
  /** How many fetches ahead of time may run at once, across every server (default: half the processors, 2 to 6). */
  readonly fetchLimit?: number;
  /** Hears how each fetch from a site went (for YouTube's check for bots, see app/alerts.ts). */
  readonly watch?: FetchWatch;
  /** Where the fetches and the cache's hits are counted; nowhere in tests that do not look. */
  readonly metrics?: Metrics;
  /**
   * The track a playlist file described (core/types.ts isDescribed), looked up for real on its site: the address's own
   * track, its real length held to the limit of tracks (app/actions.ts realize). Without it such a track is fetched by
   * its address as it is.
   */
  readonly realize?: (track: Track, signal: AbortSignal) => Promise<Track>;
}

// The labels the preparer counts under, made once (they are counted for every play and every fetch).
const HIT = { result: 'hit' } as const;
const MISS = { result: 'miss' } as const;
const FETCHED = { outcome: 'ok' } as const;
const FAILED = { outcome: 'failed' } as const;
const CANCELLED = { outcome: 'cancelled' } as const;

// A download in progress, shared by everyone waiting for the same track.
interface Job {
  promise: Promise<PreparedMedia>;
  readonly abort: AbortController;
  waiters: number;
  // Of those, the ones that need it now (a player); when none is left, the fetch stops counting as one somebody waits
  // for (see Slots), so it does not hold back the next one that somebody does.
  nowWaiters: number;
  /** Everyone who wants to hear about the download's progress. */
  readonly listeners: Set<(fraction: number) => void>;
  /** Everyone waiting for the fetch who wants to hear when it starts, after a wait for its place. */
  readonly starting: Set<(waiting: boolean) => void>;
  /** Its place among the fetches of every server. */
  readonly ticket: Ticket;
}

// How long a copy that failed is not tried again: a browser asks every couple of seconds while it listens, and a
// copy that cannot be made (a broken file, an encoder missing) would otherwise start ffmpeg for every ask.
const COPY_RETRY_MS = 60_000;
// How many copies of a kind are made at once: an MP3 takes ffmpeg and a processor for seconds, and a CAF only moves the
// packets to another file.
const COPIES_AT_ONCE: Record<CopyKind, number> = { caf: 8, mp3: 2 };

// Failures worth one more try: the network or the site stumbled, not "this video does not exist".
const TRANSIENT =
  /HTTP Error 5\d\d|timed out|Connection reset|Temporary failure|Remote end closed|IncompleteRead|Read timed out/i;

// Waits `ms` unless the download is cancelled meanwhile.
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('cancelled'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('cancelled'));
      },
      { once: true },
    );
  });
}

// A promise that rejects when `signal` aborts, so one caller can stop waiting without stopping a shared download.
function whenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(new Error('cancelled'));
    else signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
  });
}

export class Media implements MediaPreparer {
  private readonly options: MediaOptions;
  private readonly jobs = new Map<string, Job>();
  // Copies being made, by their file, so two Safari listeners do not start two conversions.
  private readonly copyJobs = new Map<string, { readonly kind: CopyKind; readonly made: Promise<string> }>();
  // Copies that failed lately, by their file: when (on the steady clock) and the error, given again until
  // COPY_RETRY_MS.
  private readonly copyFailed = new Map<string, { readonly at: number; readonly error: unknown }>();
  private readonly slots: Slots;
  private readonly counted: FetchMetrics;

  constructor(options: MediaOptions) {
    this.options = options;
    this.slots = new Slots(options.fetchLimit ?? defaultLimit(os.availableParallelism()));
    const metrics = options.metrics ?? NO_METRICS;
    this.counted = fetchMetrics(metrics);
    // Every outcome and both results named from the start, at zero, so a rate() of each starts with the first scrape.
    for (const labels of [FETCHED, FAILED, CANCELLED]) this.counted.outcomes.inc(labels, 0);
    for (const labels of [HIT, MISS]) this.counted.lookups.inc(labels, 0);
    // The fetches under way and in line, read from the slots when the metrics are written.
    const fetches = this.counted.fetches;
    metrics.collect(() => {
      const counts = this.slots.counts();
      for (const state of ['running', 'waiting'] as const) {
        for (const priority of ['now', 'ahead'] as const) fetches.set(counts[state][priority], { state, priority });
      }
    });
  }

  /** The cache this preparer fills (the web layer serves files from it). */
  get cache(): MediaCache {
    return this.options.cache;
  }

  async prepare(
    track: Track,
    signal: AbortSignal,
    onProgress?: (fraction: number) => void,
    priority: Priority = 'now',
    onWaiting?: (waiting: boolean) => void,
  ): Promise<PreparedMedia> {
    // A track a playlist file described is looked up on its site first, and the file got ready is the real track's,
    // which every server shares by its address (the description is this server's own).
    if (this.options.realize && isDescribed(track)) {
      const real = await this.options.realize(track, signal);
      const media = await this.prepare(real, signal, onProgress, priority, onWaiting);
      return { ...media, track: real };
    }
    const key = MediaCache.keyOf(track.source);
    const cached = this.options.cache.get(key);
    // A play's lookup is a hit or a miss of the cache; the prefetcher asks only for what is missing, so its asks are
    // not counted (every one would be a miss, and say nothing of how well the cache keeps what is played).
    if (priority === 'now') this.counted.lookups.inc(cached ? HIT : MISS);
    // From the cache: nothing was asked of the site (the player tells the two apart, see PreparedMedia.fromCache).
    if (cached) {
      // The file's own length goes onto a track that says another (made before 0.5, or a site's figure looked up
      // again since), once; beside the play, which does not wait for the database.
      if (track.durationMs !== Math.round(cached.durationMs)) void this.keepLength(track, cached.durationMs);
      return { file: this.options.cache.opusPath(key), durationMs: cached.durationMs, fromCache: true };
    }
    let job = this.jobs.get(key);
    // A download being stopped (everyone left it) is not joined: it can only end in "cancelled". A new one starts.
    if (!job || job.abort.signal.aborted) {
      job = this.start(track, key, priority);
      this.jobs.set(key, job);
    } else if (priority === 'now') {
      // A fetch ahead of time that somebody now waits for starts at once, if it was still waiting its turn.
      job.ticket.promote();
    }
    const shared = job;
    shared.waiters += 1;
    if (priority === 'now') shared.nowWaiters += 1;
    if (onProgress) shared.listeners.add(onProgress);
    // Still waiting for its place (a caller that joined it finds it waiting too): the caller hears so now, and hears
    // again when it starts.
    if (onWaiting && shared.ticket.waiting) {
      shared.starting.add(onWaiting);
      onWaiting(true);
    }
    // A caller that needed it now is gone: with only callers ahead of time left, it no longer counts as needed now.
    const lessNow = (): void => {
      if (priority !== 'now') return;
      shared.nowWaiters -= 1;
      if (shared.nowWaiters === 0 && shared.waiters > 0) shared.ticket.demote();
    };
    // When this caller gives up, it stops waiting; the download stops only if it was the last one waiting, and then
    // it leaves the list at once, so the next caller for the same track starts afresh instead of joining it.
    const leave = (): void => {
      shared.waiters -= 1;
      lessNow();
      if (shared.waiters > 0) return;
      shared.abort.abort();
      if (this.jobs.get(key) === shared) this.jobs.delete(key);
    };
    signal.addEventListener('abort', leave, { once: true });
    try {
      return await Promise.race([shared.promise, whenAborted(signal)]);
    } finally {
      signal.removeEventListener('abort', leave);
      if (onProgress) shared.listeners.delete(onProgress);
      if (onWaiting) shared.starting.delete(onWaiting);
      // A caller that got its answer is no longer waiting either.
      if (!signal.aborted) {
        shared.waiters -= 1;
        lessNow();
      }
    }
  }

  // Downloads and encodes one track into the cache, when its turn comes (at once for a track somebody waits for).
  // Keeps a track's measured loudness in the database, for its next fetch. The file is ready (and in the cache, with
  // its loudness beside it) either way: a database that does not answer costs this one value, which the track's next
  // fetch measures again, not the track. Before, the fetch failed then, the player skipped the track as one that could
  // not be got ready, and the site's watch counted a failure of the site's.
  private async keepLoudness(track: Track, loudness: number): Promise<void> {
    try {
      await this.options.tracks.setLoudness(track.id, loudness);
    } catch (error) {
      if (!(error instanceof ConnectionError)) throw error;
      this.options.log.warn("could not keep a track's loudness: the database does not answer", {
        title: track.title,
        reason: error.message,
      });
    }
  }

  // Keeps a track's measured length on it. As for its loudness, a database that does not answer costs this one value
  // (the next file made or found measures it again), never the track; nor does any other failure, said in the log.
  private async keepLength(track: Track, durationMs: number): Promise<void> {
    try {
      await this.options.tracks.setLength(track.id, durationMs);
    } catch (error) {
      if (error instanceof ConnectionError)
        this.options.log.warn("could not keep a track's length: the database does not answer", {
          title: track.title,
          reason: error.message,
        });
      else this.options.log.warn("could not keep a track's length", { title: track.title, error });
    }
  }

  private start(track: Track, key: string, priority: Priority): Job {
    const abort = new AbortController();
    const cache = this.options.cache;
    const tmp = cache.tmpPath(key);
    const listeners = new Set<(fraction: number) => void>();
    const starting = new Set<(waiting: boolean) => void>();
    const ticket = this.slots.request(priority, abort.signal);
    // The job exists before its work starts, so the work can tell whether the list still points at it when it ends.
    const job: Job = {
      promise: Promise.reject(new Error('not started')),
      abort,
      waiters: 0,
      nowWaiters: 0,
      listeners,
      starting,
      ticket,
    };
    job.promise.catch(() => {});
    // Progress goes to everyone waiting; a listener that throws must not break the download.
    const report = (fraction: number): void => {
      for (const listener of listeners) {
        try {
          listener(fraction);
        } catch {
          // Progress is a display; ignore.
        }
      }
    };
    const promise = (async (): Promise<PreparedMedia> => {
      let started = steadyNow();
      try {
        // Its turn among the fetches of every server; the time it took counts from here.
        await ticket.granted;
        started = steadyNow();
        // Those who were told it waits hear that it starts; one that throws must not break the fetch.
        for (const fn of starting) {
          try {
            fn(false);
          } catch {
            // A display, as progress is.
          }
        }
        starting.clear();
        // One retry after 2 s for a transient failure (see TRANSIENT); anything else fails at once.
        let loudness: number | null = null;
        for (let attempt = 1; ; attempt += 1) {
          try {
            ({ loudness } = await this.options.ffmpeg.fromYtDlp(
              this.options.ytdlp,
              track.url,
              tmp,
              abort.signal,
              // The same limit as the player's: longer for long tracks (see fetchLimitMs).
              fetchLimitMs(this.options.timeoutMs, track.durationMs),
              report,
            ));
            break;
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (attempt > 1 || abort.signal.aborted || !TRANSIENT.test(message)) throw error;
            this.options.log.info('retrying a download after a transient failure', {
              title: track.title,
              reason: message,
            });
            await pause(2000, abort.signal);
          }
        }
        // The real length comes from the file: sites round, and some say nothing.
        let durationMs = await oggOpusDurationMs(tmp);
        if (durationMs < 500) {
          // An MP4 whose index comes at its end cannot be read as it arrives: ffmpeg finds no audio and still ends
          // well. Such a file is fetched whole and read from the disk; one that is empty there too is empty.
          const source = cache.tmpPath(key, 'source');
          const limit = fetchLimitMs(this.options.timeoutMs, track.durationMs);
          try {
            // Progress starts again for the second download.
            report(0);
            await this.options.ytdlp.audioToFile(track.url, source, abort.signal, limit, report);
            ({ loudness } = await this.options.ffmpeg.fromFile(source, tmp, abort.signal, limit));
          } finally {
            // The file and anything yt-dlp left beside it (its .ytdl state, fragments), whatever happened.
            const name = path.basename(source);
            for (const entry of fs.readdirSync(path.dirname(source))) {
              if (entry.startsWith(name)) fs.rmSync(path.join(path.dirname(source), entry), { force: true });
            }
          }
          durationMs = await oggOpusDurationMs(tmp);
          if (durationMs < 500) throw new Error('the downloaded audio is empty');
          this.options.log.info('read a track from a whole file', { title: track.title });
        }
        cache.commit(key, tmp, { source: track.source, durationMs, loudness });
        // Fetched from the site just now: it answers.
        this.options.watch?.worked(track.url);
        // What the file measured goes onto the track: its loudness, and its own length in place of the site's figure
        // (or none), so the lists, the player and the command line show one length from now on. Side by side: a
        // database that is slow to answer holds the track once, not once for each.
        await Promise.all([
          loudness !== null ? this.keepLoudness(track, loudness) : null,
          track.durationMs !== Math.round(durationMs) ? this.keepLength(track, durationMs) : null,
        ]);
        this.options.log.info('cached a track', {
          title: track.title,
          seconds: Math.round(durationMs / 1000),
          took: `${((steadyNow() - started) / 1000).toFixed(1)} s`,
        });
        // Counted once everything of it is done: a failure of the last step (the loudness kept, but for a database
        // that does not answer) is a failed fetch.
        this.counted.outcomes.inc(FETCHED);
        this.counted.duration.observe((steadyNow() - started) / 1000);
        return { file: cache.opusPath(key), durationMs };
      } catch (error) {
        // A half-written file is useless and counts against the disk; remove it whatever went wrong.
        fs.rmSync(tmp, { force: true });
        // Given up by everyone who wanted it (while it waited for its turn, or while it ran) is no answer from the
        // site: cancelled, not failed.
        if (abort.signal.aborted) {
          this.counted.outcomes.inc(CANCELLED);
        } else {
          const message = error instanceof Error ? error.message : String(error);
          this.counted.outcomes.inc(FAILED);
          this.counted.failures.inc({ reason: failureKind(message) });
          this.options.watch?.failed(track.url, message);
        }
        throw error;
      } finally {
        // Its place goes to the next fetch waiting, if any.
        ticket.release();
        // Only this job's own entry: a newer download of the same track may have taken its place.
        if (this.jobs.get(key) === job) this.jobs.delete(key);
      }
    })();
    // Nobody may be waiting when it fails (everyone left); the rejection is handled here so it is not "unhandled".
    promise.catch(() => {});
    job.promise = promise;
    return job;
  }

  /**
   * The path of a cached track's copy for Safari (caf.ts, and Ffmpeg.toMp3), made on first request. Returns null when
   * the track itself is not cached (a browser asking for a track nobody prepared).
   */
  async copy(track: Track, kind: CopyKind, signal: AbortSignal): Promise<string | null> {
    const key = MediaCache.keyOf(track.source);
    const cache = this.options.cache;
    if (!cache.has(key)) return null;
    const file = cache.copyPath(key, kind);
    if (cache.hasCopy(key, kind)) return file;
    // A copy that failed a moment ago fails the same way now, without trying again.
    const failed = this.copyFailed.get(file);
    if (failed && steadyNow() - failed.at < COPY_RETRY_MS) throw failed.error;
    const job = this.copyJobs.get(file);
    if (job) return job.made;
    // A few at a time: requests for many tracks at once would start as many.
    if ([...this.copyJobs.values()].filter((one) => one.kind === kind).length >= COPIES_AT_ONCE[kind])
      throw new BusyError('jukecord is making other copies of tracks right now; try again in a moment');
    const tmp = cache.tmpPath(key, kind);
    // The same time limit as getting the track, which grows with its length (see fetchLimitMs): a three-hour track
    // takes over a minute to convert on a small machine, and a fixed limit refused its copy every time. The length is
    // the cached file's own, measured when it was made.
    const durationMs = cache.get(key)?.durationMs ?? track.durationMs;
    const convert =
      kind === 'caf'
        ? oggOpusToCaf(cache.opusPath(key), tmp, signal)
        : this.options.ffmpeg.toMp3(cache.opusPath(key), tmp, signal, fetchLimitMs(this.options.timeoutMs, durationMs));
    const made = convert
      .then(() => {
        cache.addCopy(key, kind, tmp);
        return file;
      })
      .catch((error: unknown) => {
        fs.rmSync(tmp, { force: true });
        // Said once here: the requests that asked may have stopped waiting for it (see the audio route).
        this.options.log.warn('could not make a copy for Safari', { title: track.title, kind, error });
        // Kept for a while, the old failures dropped first so the list cannot grow.
        for (const [other, entry] of this.copyFailed)
          if (steadyNow() - entry.at >= COPY_RETRY_MS) this.copyFailed.delete(other);
        this.copyFailed.set(file, { at: steadyNow(), error });
        throw error;
      })
      .finally(() => this.copyJobs.delete(file));
    this.copyJobs.set(file, { kind, made });
    return made;
  }
}

/**
 * ffmpeg: turning downloaded audio into the cached Ogg Opus file, and making streams that start in the middle.
 *
 * The cached file is what the voice connection sends as it is (Discord speaks Opus, so nothing is re-encoded while
 * playing) and what browsers that play Ogg Opus fetch. Loudness is evened out once, when the file is made.
 */
import { spawn } from 'node:child_process';
import { PRESET_STAGES, type Sound } from '../core/sound.ts';
import type { ToolMeter, ToolTask, ToolWatch } from '../metrics/media.ts';
import type { CopyKind } from './cache.ts';
import { childEnv, lastLines, ProcessError, type RunOptions, run, watch } from './process.ts';
import { parseProgress, type YtDlp, ytdlpFailure } from './ytdlp.ts';

// The sound of every cached file: loudness -14 LUFS (streaming services' level) with true peaks under -1 dB and a
// loudness range of 11 LU, a 3 s fade in at the very start, 48 kHz stereo Opus at 128 kbit/s in 20 ms frames (what
// Discord expects), "audio" mode for music rather than speech. print_format=json makes loudnorm report the measured
// loudness, which is kept for the statistics.
const ENCODE = [
  '-vn',
  '-af',
  'loudnorm=I=-14:TP=-1:LRA=11:print_format=json,afade=t=in:d=3',
  '-ar',
  '48000',
  '-ac',
  '2',
  '-c:a',
  'libopus',
  '-b:a',
  '128k',
  '-frame_duration',
  '20',
  '-application',
  'audio',
  '-f',
  'ogg',
];

/**
 * The ffmpeg filters that make a voice channel's sound from the cached track: the preset's steps (core/sound.ts) as
 * ffmpeg's own filters, which compute the same curves as the browsers' (shelves of slope 1, a peak by its Q), then the
 * volume, and above full volume a limiter that holds the peaks under -1 dB, as the cached file's are, so a louder voice
 * channel does not clip. Empty for the plain sound.
 */
export function soundFilters(sound: Sound): string[] {
  const filters = PRESET_STAGES[sound.preset].map((stage) => {
    if (stage.kind === 'gain') return `volume=${stage.db}dB`;
    // A peak by its Q (ffmpeg's equalizer, WebAudio's peaking).
    if (stage.kind === 'peaking') return `equalizer=f=${stage.hz}:t=q:w=${stage.q}:g=${stage.db}`;
    // A shelf of slope 1, the one WebAudio's shelves have.
    return `${stage.kind}=f=${stage.hz}:g=${stage.db}:t=s:w=1`;
  });
  if (sound.volume !== 100) filters.push(`volume=${(sound.volume / 100).toFixed(2)}`);
  // level=0: the limiter's own levelling, on by default, would raise everything back to 0 dB.
  if (sound.volume > 100) filters.push('alimiter=limit=0.891:level=0');
  return filters;
}

/** What making a cached file measured. */
export interface EncodeResult {
  /** The track's integrated loudness before evening out, in LUFS; null when ffmpeg did not report it. */
  readonly loudness: number | null;
}

/** Finds loudnorm's JSON report at the end of ffmpeg's log and reads the measured input loudness from it. */
export function measuredLoudness(stderr: string): number | null {
  const start = stderr.lastIndexOf('{');
  const end = stderr.lastIndexOf('}');
  if (start === -1 || end < start) return null;
  try {
    const report = JSON.parse(stderr.slice(start, end + 1)) as { input_i?: unknown };
    const value = Number(report.input_i);
    // Silence measures as -inf, which is not a loudness worth keeping.
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/** What a file says of itself in its tags, and its length, as FFmpeg reads them; null for what it does not say. */
export interface FileTags {
  readonly title: string | null;
  readonly artist: string | null;
  readonly album: string | null;
  readonly durationMs: number | null;
}

/** A file that says nothing of itself. */
export const NO_TAGS: FileTags = { title: null, artist: null, album: null, durationMs: null };

/**
 * Reads what FFmpeg printed of its input (`-i`): the tags of the file and of its first stream, the file's first (an
 * MP3's ID3 tags are the file's, an Ogg file's Vorbis comments its stream's), and the length ("Duration:", which is
 * N/A for a stream of no known end). Only the input's part: what comes after the stream mapping is the output's, which
 * repeats the tags. Keys are read in any case (Ogg's are often TITLE, ARTIST).
 */
export function readTags(stderr: string): FileTags {
  const start = stderr.indexOf('Input #0');
  if (start < 0) return NO_TAGS;
  const rest = stderr.slice(start);
  // The input's lines end where the mapping or the output begins.
  const end = rest.search(/^(Stream mapping:|Output #0)/m);
  const input = end < 0 ? rest : rest.slice(0, end);
  const tags = new Map<string, string>();
  for (const line of input.split(/\r?\n/)) {
    // "      title           : Quiet Tone": a tag is indented under a "Metadata:" line (four spaces or more); a line
    // that goes on a value before it starts with its colon, and is no tag of its own.
    const tag = /^\s{4,}([A-Za-z][\w-]*)\s*: ?(.*)$/.exec(line);
    if (!tag?.[1]) continue;
    const key = tag[1].toLowerCase();
    const value = (tag[2] ?? '').trim();
    // The first of each, the file's before its stream's; an empty one says nothing.
    if (value !== '' && !tags.has(key)) tags.set(key, value);
  }
  // "Duration: 00:03:07.92": hours, minutes and seconds with their hundredths.
  const length = /^\s*Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?)/m.exec(input);
  const ms = length ? Math.round(((Number(length[1]) * 60 + Number(length[2])) * 60 + Number(length[3])) * 1000) : 0;
  return {
    title: tags.get('title') ?? null,
    // The performer, or the album's when only that is said.
    artist: tags.get('artist') ?? tags.get('album_artist') ?? null,
    album: tags.get('album') ?? null,
    // Nothing is no length: a stream FFmpeg cannot measure says 00:00:00.00 or N/A.
    durationMs: ms > 0 ? ms : null,
  };
}

export class Ffmpeg {
  private readonly binary: string;
  // Counts the runs (the metrics, and whether ffmpeg is there at all); none in tests that do not look.
  private readonly tools: ToolWatch | null;

  constructor(binary: string, tools: ToolWatch | null = null) {
    this.binary = binary;
    this.tools = tools;
  }

  /** The meter of one run for `task`, started now (for a run that another part starts: a voice channel's stream). */
  meter(task: ToolTask): ToolMeter | undefined {
    return this.tools?.start('ffmpeg', task);
  }

  // The options of one run: its time limit, cancellation and meter.
  private runOptions(task: ToolTask, timeoutMs: number, signal?: AbortSignal): RunOptions {
    const meter = this.meter(task);
    return { timeoutMs, ...(signal ? { signal } : {}), ...(meter ? { meter } : {}) };
  }

  /** The installed ffmpeg's version line and whether it has the two encoders jukecord uses (for the doctor command). */
  async about(): Promise<{ version: string; opus: boolean; mp3: boolean }> {
    const version = await run(this.binary, ['-hide_banner', '-version'], this.runOptions('about', 15_000));
    const encoders = await run(this.binary, ['-hide_banner', '-encoders'], {
      ...this.runOptions('about', 15_000),
      maxStdout: 1024 ** 2,
    });
    return {
      // "ffmpeg version 7.1.5 Copyright ..." -> the part before "Copyright".
      version: (version.stdout.split('\n')[0] ?? '').replace(/\s+Copyright.*$/, '').trim(),
      opus: /\blibopus\b/.test(encoders.stdout),
      mp3: /\blibmp3lame\b/.test(encoders.stdout),
    };
  }

  /**
   * Downloads a track with yt-dlp and encodes it into `outFile`, both at once through a pipe.
   *
   * Both processes are watched: if yt-dlp fails halfway, ffmpeg sees the end of its input and would happily write a
   * short file, so yt-dlp's exit is checked as well and its error is the one reported.
   */
  async fromYtDlp(
    ytdlp: YtDlp,
    url: string,
    outFile: string,
    signal: AbortSignal,
    timeoutMs: number,
    onProgress?: (fraction: number) => void,
  ): Promise<EncodeResult> {
    const download = await ytdlp.audio(url);
    // yt-dlp prints a progress line per update on stderr; each one is passed on as a fraction.
    if (onProgress && download.stderr) {
      let pending = '';
      download.stderr.on('data', (chunk: Buffer) => {
        pending += chunk.toString('utf8');
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? '';
        for (const line of lines) {
          const fraction = parseProgress(line);
          if (fraction !== null) onProgress(fraction);
        }
      });
    }
    // info level (with -nostats) is needed for loudnorm's report; the progress line is left out.
    const encode = spawn(
      this.binary,
      ['-hide_banner', '-nostats', '-loglevel', 'info', '-nostdin', '-i', 'pipe:0', ...ENCODE, '-y', outFile],
      {
        stdio: ['pipe', 'ignore', 'pipe'],
        env: childEnv(),
      },
    );
    // A broken pipe when ffmpeg stops early is expected; the exit codes below say what really happened.
    encode.stdin?.on('error', () => {});
    download.stdout?.on('error', () => {});
    if (download.stdout && encode.stdin) download.stdout.pipe(encode.stdin);
    const fetched = ytdlp.meter('download');
    const [downloaded, encoded] = await Promise.allSettled([
      watch(download, 'yt-dlp', { signal, timeoutMs, ...(fetched ? { meter: fetched } : {}) }),
      watch(encode, 'ffmpeg', this.runOptions('encode', timeoutMs, signal)),
    ]);
    // Cancelled or timed out: either rejection carries the reason.
    if (downloaded.status === 'rejected') throw downloaded.reason;
    if (encoded.status === 'rejected') throw encoded.reason;
    if (downloaded.value.code !== 0) {
      throw new ProcessError(ytdlpFailure(downloaded.value.stderr, downloaded.value.code), downloaded.value);
    }
    if (encoded.value.code !== 0) {
      throw new ProcessError(
        `ffmpeg failed: ${lastLines(encoded.value.stderr) || `exit ${encoded.value.code}`}`,
        encoded.value,
      );
    }
    return { loudness: measuredLoudness(encoded.value.stderr) };
  }

  /**
   * The tags and the length of the file at an address, read by FFmpeg from the file's start (and its end, which it
   * reaches with a Range request, for an Ogg file's length), through `proxy` (the address guard, egress.ts) when there
   * is one: a direct link's title and artist are the file's own, not its name. NO_TAGS when the file says nothing or
   * cannot be read; a cancel or the time limit rejects.
   */
  async tags(
    url: string,
    options: { proxy: string | null; signal?: AbortSignal; timeoutMs: number },
  ): Promise<FileTags> {
    const result = await run(
      this.binary,
      [
        '-hide_banner',
        '-nostdin',
        // Every connection through the guard, as yt-dlp's: it connects to public addresses only. HTTPS goes through it
        // as CONNECT. (FFmpeg checks no certificate by default: what it reads here is the tags people see, no more.)
        ...(options.proxy ? ['-http_proxy', options.proxy] : []),
        // A server that stops sending is given up after 15 s, in microseconds.
        '-rw_timeout',
        '15000000',
        '-i',
        url,
        // Its first audio, decoded for no time at all: the input is read and said, and nothing is written.
        '-map',
        '0:a:0',
        '-t',
        '0',
        '-f',
        'null',
        '-',
      ],
      { ...this.runOptions('probe', options.timeoutMs, options.signal), maxStdout: 1024 },
    ).catch((error: unknown) => {
      // Stopped by its caller: passed on (the lookup it is part of stops too). Anything else (not audio, a server that
      // refuses or is slow past the limit, FFmpeg missing) is a file that says nothing of itself here: the lookup goes
      // on with what yt-dlp said.
      if (options.signal?.aborted) throw error;
      return null;
    });
    return result ? readTags(result.stderr) : NO_TAGS;
  }

  /** Encodes a local file the same way (used by tests and by imports of files people already have). */
  async fromFile(inFile: string, outFile: string, signal: AbortSignal, timeoutMs: number): Promise<EncodeResult> {
    const encode = spawn(
      this.binary,
      ['-hide_banner', '-nostats', '-loglevel', 'info', '-nostdin', '-i', inFile, ...ENCODE, '-y', outFile],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
        env: childEnv(),
      },
    );
    const result = await watch(encode, 'ffmpeg', this.runOptions('encode-file', timeoutMs, signal));
    if (result.code !== 0)
      throw new ProcessError(`ffmpeg failed: ${lastLines(result.stderr) || `exit ${result.code}`}`, result);
    return { loudness: measuredLoudness(result.stderr) };
  }

  /**
   * Arguments for a stream of `file` starting at `offsetMs`, as Ogg Opus on stdout: what the voice connection plays
   * after a seek. A 0.12 s fade in hides the click of starting in the middle of a sound.
   */
  seekArgs(file: string, offsetMs: number): string[] {
    return [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      // -ss before -i seeks in the input (fast), which is exact for Opus because ffmpeg decodes from the page before.
      '-ss',
      (offsetMs / 1000).toFixed(3),
      '-i',
      file,
      '-af',
      'afade=t=in:d=0.12',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-c:a',
      'libopus',
      '-b:a',
      '128k',
      '-frame_duration',
      '20',
      '-application',
      'audio',
      '-f',
      'ogg',
      'pipe:1',
    ];
  }

  /** The ffmpeg program, for the outputs that start their own seek streams. */
  get program(): string {
    return this.binary;
  }

  /**
   * Arguments for a stream of `file` from `offsetMs` with a voice channel's sound applied (its volume and preset), as
   * Ogg Opus on stdout: decoded, filtered and encoded again, which only a sound that is not plain needs. `fadeIn` adds
   * the seek's short fade, for a stream that starts in the middle of a sound.
   */
  soundArgs(file: string, offsetMs: number, sound: Sound, fadeIn: boolean): string[] {
    const filters = [...(fadeIn ? ['afade=t=in:d=0.12'] : []), ...soundFilters(sound)];
    return [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      // From the start, no seek at all; otherwise in the input, as seekArgs does.
      ...(offsetMs > 0 ? ['-ss', (offsetMs / 1000).toFixed(3)] : []),
      '-i',
      file,
      '-af',
      filters.join(','),
      // The same Opus as the cached file: what Discord expects.
      '-ar',
      '48000',
      '-ac',
      '2',
      '-c:a',
      'libopus',
      '-b:a',
      '128k',
      '-frame_duration',
      '20',
      '-application',
      'audio',
      '-f',
      'ogg',
      'pipe:1',
    ];
  }

  /**
   * Makes a copy of a cached track for Safari. `caf` is the same Opus, packet for packet, in Apple's own container,
   * made in an instant: Safari finds a place in an Ogg file by guessing from its size, and played 2 to 5 seconds away
   * from where it said it was; a CAF file lists its packets. `mp3` is for the versions without Opus.
   */
  async toCopy(kind: CopyKind, inFile: string, outFile: string, signal: AbortSignal, timeoutMs: number): Promise<void> {
    const convert = spawn(
      this.binary,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-i',
        inFile,
        ...(kind === 'caf' ? ['-c:a', 'copy'] : ['-c:a', 'libmp3lame', '-b:a', '192k']),
        '-f',
        kind,
        '-y',
        outFile,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], env: childEnv() },
    );
    const result = await watch(convert, 'ffmpeg', this.runOptions(kind, timeoutMs, signal));
    if (result.code !== 0)
      throw new ProcessError(`ffmpeg failed: ${lastLines(result.stderr) || `exit ${result.code}`}`, result);
  }
}

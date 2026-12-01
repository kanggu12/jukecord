/**
 * Running yt-dlp, ffmpeg and ffprobe: with a time limit, cancellation, and bounded output.
 *
 * Every external program jukecord starts goes through here, so none of them can outlive a skip (abort kills it), hang
 * forever (the time limit kills it), fill memory with output (only the first part of stdout and the last part of
 * stderr are kept, which is where the result and the error are), or outlive jukecord itself: each runs in a process
 * group of its own, which jukecord's end does not reach, so the stop ends every one still running and waits for them
 * (endPrograms). A yt-dlp left running went on writing into the cache folder of a jukecord that was gone, where the
 * next start removed its file under it (or, on Windows, could not).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import type { ToolMeter } from '../metrics/media.ts';

// The programs running now, each with how to end it (its whole group) and its end (settled once it has exited).
const running = new Set<{ readonly end: () => void; readonly ended: Promise<unknown> }>();
// Set once jukecord stops (endPrograms): a program started after that is ended at once.
let ending = false;

/**
 * Ends every program still running (its whole process group, as a cancel does), and any started from now on at once,
 * and settles once each has exited: what jukecord's stop waits for before the process ends.
 */
export async function endPrograms(): Promise<void> {
  ending = true;
  const all = [...running];
  for (const program of all) program.end();
  // Each settles at most a couple of seconds after its exit (see watch), whatever it ends with.
  await Promise.allSettled(all.map((program) => program.ended));
}

/** How a program ended and what it printed. */
export interface RunResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** A program that failed, was killed or could not start; the message ends with the last lines it printed. */
export class ProcessError extends Error {
  override name = 'ProcessError';
  readonly result: RunResult | null;

  constructor(message: string, result: RunResult | null) {
    super(message);
    this.result = result;
  }
}

export interface RunOptions {
  /** Kills the program when aborted (a skip, a stop, shutting down). */
  readonly signal?: AbortSignal;
  /** Kills the program after this long. */
  readonly timeoutMs?: number;
  /** The most stdout kept, in bytes; a playlist listing is a few MB at most. */
  readonly maxStdout?: number;
  /** The most stderr kept (its end), in bytes. */
  readonly maxStderr?: number;
  /** Hears how the run ended, for the metrics and for whether the program is there at all (src/metrics/media.ts). */
  readonly meter?: ToolMeter;
}

// Keeps the first `limit` bytes of a stream (stdout carries the JSON we parse; its start is what matters).
function head(limit: number): { push(chunk: Buffer): void; text(): string } {
  const parts: Buffer[] = [];
  let size = 0;
  return {
    push(chunk) {
      if (size >= limit) return;
      const room = limit - size;
      parts.push(room >= chunk.length ? chunk : chunk.subarray(0, room));
      size += Math.min(room, chunk.length);
    },
    text: () => Buffer.concat(parts).toString('utf8'),
  };
}

// Keeps the last `limit` bytes of a stream (stderr: the error is at the end).
function tail(limit: number): { push(chunk: Buffer): void; text(): string } {
  let kept = Buffer.alloc(0);
  return {
    push(chunk) {
      kept = Buffer.concat([kept, chunk]);
      if (kept.length > limit) kept = kept.subarray(kept.length - limit);
    },
    text: () => kept.toString('utf8'),
  };
}

/** The last few non-empty lines of a program's stderr, for error messages and logs. */
export function lastLines(text: string, count = 3): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-count)
    .join(' | ');
}

/**
 * Wires a started process to the abort signal and the time limit, and resolves when it has exited.
 *
 * SIGKILL rather than SIGTERM: yt-dlp ignores SIGTERM while a fragment is downloading, and a killed ffmpeg leaves only
 * a temporary file, which the caller deletes. A process started in its own group (`detached`, as yt-dlp is) is killed
 * with its whole group, so a program it started (ffmpeg for some sites) goes too.
 *
 * It settles when the process has exited and its output is closed; if a leftover child keeps the output open, it
 * settles anyway two seconds after the exit, so a job can never hang on a pipe nobody will close.
 */
export function watch(child: ChildProcess, name: string, options: RunOptions = {}): Promise<RunResult> {
  const stdout = head(options.maxStdout ?? 16 * 1024 ** 2);
  const stderr = tail(options.maxStderr ?? 64 * 1024);
  // stdout may already be piped into another process (yt-dlp into ffmpeg); then there is nothing to collect here,
  // and it is not this function's to close (see the grace period below).
  const ownStdout = Boolean(child.stdout && child.stdout.listenerCount('data') === 0 && !child.stdout.readableFlowing);
  if (ownStdout) child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk));
  child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));

  // How the stop ends this program (endPrograms), set once the promise below is made; kept among the running ones
  // until it settles.
  let endNow: () => void = () => {};
  const watched = new Promise<RunResult>((resolve, reject) => {
    let killedFor: string | null = null;
    // Declared first: an abort that has already happened kills at once, below, and reads them.
    let grace: NodeJS.Timeout | null = null;
    let settled = false;
    const kill = (reason: string): void => {
      if (killedFor !== null || settled) return;
      killedFor = reason;
      try {
        // The process's own group when it has one (a negative ID names the group): that also ends what it left
        // running after it exited itself, which may be what still holds its output open.
        if (child.pid === undefined) throw new Error('no pid');
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // A process that never started has no ID, and killing its handle can end jukecord itself (see VoiceOutput).
        if (child.pid !== undefined && child.exitCode === null) child.kill('SIGKILL');
      }
    };
    // Abort and time limit both end in a kill; the reason decides the error message.
    const onAbort = (): void => kill('cancelled');
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted) kill('cancelled');
    // jukecord stopping ends it as a cancel does (see endPrograms); one started while it stops, at once.
    endNow = onAbort;
    if (ending) kill('cancelled');
    const limit = options.timeoutMs;
    const timer =
      limit === undefined ? null : setTimeout(() => kill(`took longer than ${Math.round(limit / 1000)} s`), limit);

    const cleanup = (): void => {
      if (timer) clearTimeout(timer);
      if (grace) clearTimeout(grace);
      options.signal?.removeEventListener('abort', onAbort);
    };
    child.once('error', (error: NodeJS.ErrnoException) => {
      cleanup();
      // ENOENT is the common one: the program is not installed or JUKECORD_YTDLP/FFMPEG points nowhere. A program that
      // cannot be run at all (no such file, not executable) is missing; anything else (no memory, no processes left)
      // is a failure of the moment.
      options.meter?.(error.code === 'ENOENT' || error.code === 'EACCES' ? 'missing' : 'failed');
      const why = error.code === 'ENOENT' ? `${name} was not found` : `${name} could not start: ${error.message}`;
      reject(new ProcessError(why, null));
    });
    const settle = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      cleanup();
      const result: RunResult = { code, signal, stdout: stdout.text(), stderr: stderr.text() };
      if (killedFor !== null) {
        // Stopped by jukecord: at its time limit, or because nobody wanted the result any more.
        options.meter?.(killedFor === 'cancelled' ? 'cancelled' : 'timeout');
        reject(new ProcessError(`${name} ${killedFor}`, result));
        return;
      }
      // Ended by itself: well when it says so (a non-zero exit is the caller's to explain).
      options.meter?.(code === 0 ? 'ok' : 'failed');
      resolve(result);
    };
    child.once('close', (code, signal) => settle(code, signal));
    // Exited, but something still holds the output open (a child of the process): two seconds, then settle anyway.
    // Output piped into another process is left alone: closing it would cut what that process has not read yet.
    child.once('exit', (code, signal) => {
      grace = setTimeout(() => {
        if (ownStdout) child.stdout?.destroy();
        child.stderr?.destroy();
        settle(code, signal);
      }, 2000);
      grace.unref();
    });
  });
  // Among the running programs until it has ended, however it ends (the caller still hears how).
  const program = { end: () => endNow(), ended: watched.catch(() => {}) };
  running.add(program);
  void program.ended.then(() => running.delete(program));
  return watched;
}

/**
 * Says how a program ended that is not watched here (a voice channel's stream, which plays as long as its track): it
 * could not start, ended well, was stopped by jukecord (a signal), or failed.
 */
export function meterChild(child: ChildProcess, meter: ToolMeter | undefined): void {
  if (!meter) return;
  child.once('error', (error: NodeJS.ErrnoException) =>
    meter(error.code === 'ENOENT' || error.code === 'EACCES' ? 'missing' : 'failed'),
  );
  child.once('exit', (code, signal) => meter(code === 0 ? 'ok' : signal !== null ? 'cancelled' : 'failed'));
}

/**
 * The environment for a child program (yt-dlp, ffmpeg, and what yt-dlp starts in turn): the process's own, without
 * jukecord's settings. Those include the bot's token and the OAuth secret, which no child needs: kept out of their
 * environment, they are not in what a child prints or writes when it fails, nor in what it passes on to the programs it
 * starts. It is not a wall against a child that turns hostile: a child runs as jukecord's user, and that user can read
 * jukecord's own environment (/proc/<pid>/environ) and its files. Everything else (where programs are, the language,
 * the time zone, proxies, certificates) is passed on as it is, since yt-dlp and ffmpeg may need any of it.
 */
export function childEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(from)) {
    if (value !== undefined && !name.startsWith('JUKECORD_')) env[name] = value;
  }
  return env;
}

/**
 * Runs a program to the end and returns what it printed. A non-zero exit is an error whose message carries the last
 * lines of stderr ("ERROR: Video unavailable" from yt-dlp, say).
 */
export async function run(command: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  const name = command.split('/').at(-1) ?? command;
  // stdin closed: none of these programs needs input, and ffmpeg would otherwise wait for a keypress on a terminal.
  // Its own process group, so a kill ends whatever it started as well (see watch).
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: childEnv() });
  const result = await watch(child, name, options);
  if (result.code !== 0) {
    throw new ProcessError(
      `${name} failed: ${lastLines(result.stderr) || `exit ${result.code ?? result.signal}`}`,
      result,
    );
  }
  return result;
}

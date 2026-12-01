/**
 * jukecord itself (src/main.ts) as it stops while music plays, run as a host runs it: the players halt first, so a
 * database move's last copy holds everything they wrote and the restart ends as a restart (75), and every program
 * still running (a track's download, a lookup) ends with jukecord, with what it started, rather than going on writing
 * into the cache of a jukecord that is gone. Each run is a jukecord of its own on a free port and a throwaway data
 * folder, browser-only (nothing reaches Discord), with yt-dlp's stand-in and the real FFmpeg; skipped without FFmpeg.
 */
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RESTART_EXIT_CODE } from '../../src/settings/restart.ts';
import { parseDatabaseAddress } from '../../src/store/address.ts';
import { openStore } from '../../src/store/open.ts';
import type { SqlExecutor } from '../../src/store/sql.ts';
import { Store } from '../../src/store/store.ts';
import { eachDatabase } from '../support/databases.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MAIN = path.join(ROOT, 'src', 'main.ts');
const FAKE = fileURLToPath(new URL('../support/fake-yt-dlp.mjs', import.meta.url));
const FFMPEG = process.env.JUKECORD_FFMPEG ?? 'ffmpeg';
// The longest one test may take: a stop that never ends fails, not hangs.
const LIMIT = 120_000;

// Whether ffmpeg with the Opus encoder is at hand, to make the tone and to read it.
function haveFfmpeg(): boolean {
  try {
    return execFileSync(FFMPEG, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).includes('libopus');
  } catch {
    return false;
  }
}

const folders: string[] = [];
const running = new Set<ChildProcess>();
// The process groups of the stand-in's hanging runs that a failed test left behind: ended after the tests.
const groups = new Set<number>();
after(() => {
  // Whatever a failed test left running is stopped, by its own process (and the groups it started, by their IDs).
  for (const child of running) child.kill('SIGKILL');
  for (const group of groups) {
    try {
      process.kill(-group, 'SIGKILL');
    } catch {
      // Gone already, as it should be.
    }
  }
  for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true });
});

// A throwaway folder.
function folder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-stopping-'));
  folders.push(dir);
  return dir;
}

// A port nothing listens on, below the system's range for outgoing connections (see settings-start.test.ts).
async function freePort(): Promise<number> {
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 10_000);
    const free = await new Promise<boolean>((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
    });
    if (free) return port;
  }
}

// A jukecord started on a data folder and a port: its output, and how it ended.
interface Run {
  readonly child: ChildProcess;
  readonly port: number;
  readonly dataDir: string;
  readonly output: () => string;
  readonly exited: Promise<number | null>;
}
function jukecord(dataDir: string, port: number, env: Record<string, string>): Run {
  let output = '';
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], {
    // A clean environment: no Discord token, no settings of the machine running the tests, nothing reached outside
    // (no lyrics, no other services' links, yt-dlp's stand-in, which reads its answers from files).
    env: {
      PATH: process.env.PATH ?? '',
      HOME: os.tmpdir(),
      JUKECORD_DATA_DIR: dataDir,
      JUKECORD_PORT: String(port),
      JUKECORD_YTDLP: FAKE,
      JUKECORD_FFMPEG: FFMPEG,
      JUKECORD_ALLOW_PRIVATE_ADDRESSES: 'true',
      JUKECORD_LYRICS: 'off',
      JUKECORD_LINK_SERVICES: 'none',
      JUKECORD_REST_AFTER: '0',
      ...env,
    },
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.add(child);
  child.stdout?.on('data', (chunk) => {
    output += String(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    output += String(chunk);
  });
  const exited = new Promise<number | null>((resolve) =>
    child.once('exit', (code) => {
      running.delete(child);
      resolve(code);
    }),
  );
  return { child, port, dataDir, output: () => output, exited };
}

// Waits for a line in a run's output (or its end).
async function said(run: Run, text: string, ms = 30_000): Promise<void> {
  const until = Date.now() + ms;
  while (!run.output().includes(text)) {
    if (Date.now() > until || run.child.exitCode !== null) assert.fail(`never said "${text}":\n${run.output()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// Waits until a check holds.
async function until(check: () => boolean | Promise<boolean>, what: string, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// The API of a running jukecord, as the host.
async function api(run: Run, method: string, url: string, body?: unknown) {
  const token = fs.readFileSync(path.join(run.dataDir, 'host-token'), 'utf8').trim();
  const response = await fetch(`http://127.0.0.1:${run.port}/api/v1${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

// A short tone as a site's track: yt-dlp's stand-in answers a lookup with `info` and a download with the tone.
function media(dir: string, seconds: number): Record<string, string> {
  const audio = path.join(dir, 'tone.ogg');
  execFileSync(FFMPEG, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${seconds}`,
    '-c:a',
    'libopus',
    audio,
  ]);
  const info = path.join(dir, 'info.json');
  fs.writeFileSync(
    info,
    JSON.stringify({ id: 'tone', title: 'A tone', webpage_url: 'https://media.example/tone', duration: seconds }),
  );
  return { FAKE_YTDLP_AUDIO: audio, FAKE_YTDLP_INFO: info };
}

// What a database holds of the players, the queues and the history, its numbers read as numbers whatever kind of
// database it is.
async function heldBy(sql: SqlExecutor) {
  const rows = async (text: string) =>
    (await sql.all(text)).map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([name, value]) => [
          name,
          typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value,
        ]),
      ),
    );
  return {
    state: await rows('SELECT guild_id, track_id, status, position_ms, updated_at FROM player_state ORDER BY guild_id'),
    queue: await rows('SELECT id, guild_id, position, track_id, added_at FROM queue_items ORDER BY id'),
    history: await rows('SELECT id, guild_id, track_id, played_at, played_ms FROM history ORDER BY id'),
  };
}

// What a database an address names holds (see heldBy).
async function heldAt(url: string, dataDir: string) {
  const store = await openStore(parseDatabaseAddress(url, dataDir));
  try {
    return await heldBy(store.sql);
  } finally {
    await store.close();
  }
}

// Whether a process group still has a process in it.
function groupLives(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Whether a group is gone within a while: a process killed with its group is gone at once, but the system takes a moment
// to clear the entry of one whose parent went first (a busy machine, a longer one).
async function groupGone(pid: number): Promise<boolean> {
  const until = Date.now() + 10_000;
  while (groupLives(pid)) {
    if (Date.now() > until) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

eachDatabase('jukecord moving to another database while music plays', (db) => {
  // Into a server, the copy's writes wait for the network, and the players' timers ran meanwhile: what they wrote into
  // the database being left was never copied.
  it('halts the players first: the last copy holds every write, and it restarts (75)', {
    timeout: LIMIT,
    skip: !haveFfmpeg() && 'ffmpeg with libopus is not installed',
  }, async () => {
    const dataDir = folder();
    const file = path.join(dataDir, 'jukecord.db');
    // A database of many rows, so that each copy of it takes a while (a second or two): the time the players went on
    // writing into it, unseen by the last copy, before they were halted first.
    const made = await Store.open(file);
    await made.close();
    const pad = new DatabaseSync(file);
    pad.exec('BEGIN');
    const insert = pad.prepare(
      'INSERT INTO tracks (source, url, title, duration_ms, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (let index = 0; index < 300_000; index += 1) insert.run(`p${index}`, `p${index}`, 'p', 1000, 1, 1);
    pad.exec('COMMIT');
    pad.close();
    const run = jukecord(dataDir, await freePort(), { JUKECORD_SUPERVISOR: 'launcher', ...media(dataDir, 0.8) });
    // Where it moves: a new database of the test's kind.
    const target = await db.anotherUrl();
    await said(run, 'the panel and the API are up');
    // A track of under a second, played again and again: its state is saved at every new play.
    assert.equal((await api(run, 'POST', '/guilds/local/queue', { input: 'https://media.example/tone' })).status, 200);
    assert.equal((await api(run, 'PUT', '/guilds/local/player/repeat', { mode: 'track' })).status, 200);
    await until(async () => (await api(run, 'GET', '/guilds/local/player')).json.status === 'playing', 'playing');
    assert.equal((await api(run, 'POST', '/settings/database-move', { url: target })).status, 200);
    await until(async () => {
      const state = (await api(run, 'GET', '/settings/database-move')).json.state as { phase: string };
      if (state.phase === 'failed') assert.fail('the copy failed');
      return state.phase === 'copied';
    }, 'the copy');
    assert.equal((await api(run, 'POST', '/settings/database-move/switch')).status, 200);
    // A restart, not a failure: no track ended on a database closed under it; and the move finished.
    assert.equal(await run.exited, RESTART_EXIT_CODE, run.output());
    assert.doesNotMatch(run.output(), /did not expect/);
    assert.match(run.output(), /moved to another database; jukecord starts again on it/, run.output());
    // Everything the players wrote is in the new database: nothing was written into the old one after the last copy.
    const old = await Store.open(file, { migrate: false });
    try {
      assert.deepEqual(await heldAt(target, dataDir), await heldBy(old.sql));
    } finally {
      await old.close();
    }
  });
});

describe('jukecord stopping while music plays', () => {
  it('ends the download and the lookup under way, with what they started, rather than leave them running', {
    timeout: LIMIT,
    skip:
      (process.platform === 'win32' && 'Windows has no process groups') ||
      (!haveFfmpeg() && 'ffmpeg with libopus is not installed'),
  }, async () => {
    for (const on of ['download', 'lookup']) {
      const dataDir = folder();
      const pids = path.join(dataDir, 'hanging');
      const run = jukecord(dataDir, await freePort(), {
        ...media(dataDir, 2),
        FAKE_YTDLP_HANG: pids,
        FAKE_YTDLP_HANG_ON: on,
      });
      await said(run, 'the panel and the API are up');
      // An add: its lookup hangs, or it is looked up and its download hangs (the player getting it ready).
      const adding = api(run, 'POST', '/guilds/local/queue', { input: 'https://media.example/tone' }).catch(() => null);
      await until(() => fs.existsSync(pids) && fs.readFileSync(pids, 'utf8').trim() !== '', `the hanging ${on}`);
      const pid = Number(fs.readFileSync(pids, 'utf8').trim().split('\n')[0]);
      groups.add(pid);
      assert.equal(groupLives(pid), true);
      // Stopped as Ctrl+C or a service manager stops it.
      run.child.kill('SIGTERM');
      assert.equal(await run.exited, 0, run.output());
      await adding;
      // Nothing of it is left: neither the stand-in deaf to SIGTERM nor the child it started.
      const gone = await groupGone(pid);
      // Gone: nothing for the end of the tests to stop (its number may belong to another process by then).
      if (gone) groups.delete(pid);
      assert.equal(gone, true, `the ${on}'s programs outlived jukecord`);
    }
  });
});

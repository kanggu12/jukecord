/**
 * The jukecord command on the machine jukecord runs on, each as its own process, as a host runs them: what it prints
 * run from a checkout the way the guide and the login page type it (node src/cli/main.ts), and how every command finds
 * a jukecord whose port was saved from the panel, with a start refused on that port and the way out of it.
 * Each jukecord here is browser-only on a throwaway data folder (nothing reaches Discord).
 */
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SettingsFile } from '../../src/settings/file.ts';

// The checkout, the command's file in it (as `node src/cli/main.ts` names it) and jukecord's own.
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CLI = path.join(ROOT, 'src', 'cli', 'main.ts');
const MAIN = path.join(ROOT, 'src', 'main.ts');

// A folder of this test's own for data folders, removed at the end, and whatever a failed test left running.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-here-'));
const running = new Set<ChildProcess>();
after(() => {
  for (const child of running) child.kill('SIGKILL');
  fs.rmSync(root, { recursive: true, force: true });
});

// A port nothing listens on: one the system gives, let go at once.
async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** A program run as its own process: what it printed (both streams), and how it ended. */
interface Run {
  readonly child: ChildProcess;
  readonly out: () => string;
  readonly err: () => string;
  readonly exited: Promise<number | null>;
}

// Node with a file, as a host runs it from a checkout, with only what is given here in its environment (as from a
// shell with nothing of jukecord's set). `node` holds Node's own options, which the command is run without.
function launch(file: string, args: readonly string[], env: Record<string, string>, node: string[] = []): Run {
  let out = '';
  let err = '';
  const child = spawn(process.execPath, [...node, file, ...args], {
    env: { PATH: process.env.PATH ?? '', HOME: root, ...env },
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.add(child);
  child.stdout?.on('data', (chunk) => {
    out += String(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    err += String(chunk);
  });
  const exited = new Promise<number | null>((resolve) =>
    child.once('exit', (code) => {
      running.delete(child);
      resolve(code);
    }),
  );
  return { child, out: () => out, err: () => err, exited };
}

// The command, to its end: its exit code and what it printed.
async function command(args: readonly string[], env: Record<string, string>) {
  const ran = launch(CLI, args, env);
  const code = await ran.exited;
  return { code, out: ran.out(), err: ran.err() };
}

// jukecord itself, as `npm start` runs it (Node's notices left out, as npm's script does).
function jukecord(env: Record<string, string>): Run {
  return launch(MAIN, [], env, ['--disable-warning=ExperimentalWarning']);
}

// Waits until a jukecord says it is up, or fails with what it said instead.
async function up(run: Run): Promise<void> {
  const until = Date.now() + 60_000;
  while (!run.out().includes('the panel and the API are up')) {
    if (Date.now() > until || run.child.exitCode !== null) assert.fail(`never came up:\n${run.out()}${run.err()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// Stops a jukecord as Ctrl+C or a service manager would, and waits for its end.
async function stop(run: Run): Promise<void> {
  run.child.kill('SIGTERM');
  await run.exited;
}

describe('the jukecord command run from a checkout', () => {
  it("prints none of Node's notices about experimental features, as npm start does not", async () => {
    const dataDir = path.join(root, 'quiet');
    fs.mkdirSync(dataDir);
    const env = { JUKECORD_DATA_DIR: dataDir, JUKECORD_PORT: String(await freePort()) };
    // Its version, a command to a jukecord that does not run (which then looks at the data folder's hold, opened with
    // node:sqlite), the login page's own command, and the database's.
    const version = await command(['--version'], env);
    assert.equal(version.code, 0, version.err);
    assert.equal(version.err, '');
    for (const args of [['status'], ['link'], ['db', 'status', `sqlite:${path.join(dataDir, 'none.db')}`]]) {
      const ran = await command(args, env);
      // Each says why it did nothing, in jukecord's words alone.
      assert.notEqual(ran.code, 0, args.join(' '));
      assert.doesNotMatch(ran.err, /ExperimentalWarning|experimental feature/, args.join(' '));
      assert.match(ran.err, /^jukecord/, args.join(' '));
    }
  });
});

describe('a jukecord whose port was saved from the panel', () => {
  it('is found by every command, and a start refused on that port says how to get out of it', {
    timeout: 240_000,
  }, async () => {
    const dataDir = path.join(root, 'saved');
    const settings = new SettingsFile(dataDir);
    const env = { JUKECORD_DATA_DIR: dataDir };
    // The port saved as the panel's Server and network sheet and `settings set` save it, none in the environment.
    const first = await freePort();
    await settings.write([{ name: 'JUKECORD_PORT', value: String(first) }]);
    // Another program on another port, which takes connections and never answers (a request to it waits minutes).
    const silent = net.createServer(() => {});
    const blocked = await freePort();
    await new Promise<void>((resolve) => silent.listen(blocked, '127.0.0.1', () => resolve()));
    let server = jukecord(env);
    try {
      await up(server);
      // Every command finds it there: its status, and a login link for this machine (made with its host token).
      const status = await command(['status', '--json'], env);
      assert.equal(status.code, 0, status.err);
      const link = await command(['link'], env);
      assert.equal(link.code, 0, link.err);
      assert.match(link.out, new RegExp(`^http://localhost:${first}/auth/link/`));
      // A port saved for the next restart, the other program's: the jukecord that runs is still found where it runs.
      await settings.write([{ name: 'JUKECORD_PORT', value: String(blocked) }]);
      assert.equal((await command(['status'], env)).code, 0);
      await stop(server);

      // Started on it, jukecord is refused, and says that the port is the saved one and where to set another.
      server = jukecord({ ...env, JUKECORD_SUPERVISOR: 'launcher' });
      assert.equal(await server.exited, 1);
      assert.match(
        server.err(),
        new RegExp(
          `jukecord could not start: 127\\.0\\.0\\.1:${blocked} is in use by another program .+; set JUKECORD_PORT to a free port; JUKECORD_PORT is saved from the panel or settings set, which cannot change it while jukecord does not start: set it in \\.env or the environment, which wins over the saved value\\n$`,
        ),
      );
      // The command says it is not running, at once: nothing is asked of the other program on the saved port.
      const began = Date.now();
      const stopped = await command(['status'], env);
      assert.equal(stopped.code, 3, stopped.err);
      assert.match(
        stopped.err,
        new RegExp(
          `^jukecord is not running here \\(it answers at http://127\\.0\\.0\\.1:${blocked} once started, by JUKECORD_PORT as saved from the panel or settings set\\); start it with `,
        ),
      );
      assert.ok(Date.now() - began < 60_000, `took ${Date.now() - began} ms`);

      // The way out it names: a port in the environment, over the saved one; then the saved one taken away. A port
      // asked for afresh: the first one was let go minutes ago, and a test running beside this one may hold it now.
      const third = await freePort();
      server = jukecord({ ...env, JUKECORD_PORT: String(third) });
      await up(server);
      const reset = await command(['settings', 'reset', 'JUKECORD_PORT'], { ...env, JUKECORD_PORT: String(third) });
      assert.equal(reset.code, 0, reset.err);
      assert.match(reset.out, /^JUKECORD_PORT: the value saved here is removed; /);
      // And found without the port given too, where it runs.
      assert.equal((await command(['status'], env)).code, 0);
    } finally {
      server.child.kill('SIGTERM');
      await server.exited;
      silent.close();
    }
  });
});

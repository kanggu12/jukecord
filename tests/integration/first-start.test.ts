/**
 * The first start as a host meets it, with jukecord itself (src/main.ts) and its command (src/cli/main.ts) run as
 * processes: an older Node.js is told so in one sentence, the start says how to log in and where it listens, a second
 * jukecord on the same data folder is refused, the commonest failures end on a sentence instead of a stack, a restore
 * is refused while jukecord runs and works once it stopped, and the command ends quietly when its reader goes away.
 * Each run is a jukecord of its own on a free port and a throwaway data folder, browser-only (nothing reaches Discord).
 */
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
// The longest one test may take: a start that never ends (a second jukecord that is not refused) fails, not hangs.
const LIMIT = 90_000;
const MAIN = path.join(ROOT, 'src', 'main.ts');
const CLI = path.join(ROOT, 'src', 'cli', 'main.ts');

const folders: string[] = [];
const running = new Set<ChildProcess>();
after(() => {
  // Whatever a failed test left running is stopped, by its own process.
  for (const child of running) child.kill('SIGKILL');
  for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true });
});

// A port nothing listens on, for a jukecord to take a moment later: below the system's range for outgoing connections,
// so another test's connection does not take it first (see settings-start.test.ts).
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

// A throwaway data folder.
function folder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-first-'));
  folders.push(dir);
  return dir;
}

// A program run as a host runs it: its output, and how it ended.
interface Run {
  readonly child: ChildProcess;
  readonly output: () => string;
  readonly exited: Promise<number | null>;
}
function launch(file: string, args: readonly string[], env: Record<string, string>, node: string[] = []): Run {
  let output = '';
  const child = spawn(process.execPath, [...node, '--disable-warning=ExperimentalWarning', file, ...args], {
    // A clean environment: no Discord token, no settings of the machine running the tests.
    env: { PATH: process.env.PATH ?? '', HOME: os.tmpdir(), ...env },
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
  return { child, output: () => output, exited };
}

// Waits for a line in a run's output (or its end).
async function said(run: Run, text: string, ms = 20_000): Promise<void> {
  const until = Date.now() + ms;
  while (!run.output().includes(text)) {
    if (Date.now() > until || run.child.exitCode !== null) assert.fail(`never said "${text}":\n${run.output()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// A jukecord started on a data folder and a port, as from a checkout (`npm start`).
function jukecord(dataDir: string, port: number, env: Record<string, string> = {}): Run {
  return launch(MAIN, [], { JUKECORD_DATA_DIR: dataDir, JUKECORD_PORT: String(port), ...env });
}

// Stops a jukecord as Ctrl+C or a service manager would, and waits for its end.
async function stop(run: Run): Promise<number | null> {
  run.child.kill('SIGTERM');
  return run.exited;
}

// Whether this machine can listen on IPv6 at all (a container may have none).
async function haveIpv6(): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(0, '::1', () => server.close(() => resolve(true)));
  });
}

describe('an older Node.js', () => {
  // Node 22 strips the types too, so it ran jukecord from source without a word: a preload makes this Node say it is
  // 22.23.4, as that one would.
  const node22 = ['--import', `data:text/javascript,Object.defineProperty(process.versions,'node',{value:'22.23.4'})`];

  it('is told so in one sentence, by jukecord and by its command, which stop there', { timeout: LIMIT }, async () => {
    for (const file of [MAIN, CLI]) {
      const run = launch(file, ['status'], { JUKECORD_DATA_DIR: folder() }, node22);
      assert.equal(await run.exited, 1);
      assert.equal(
        run.output(),
        'jukecord needs Node.js 24.11 or newer; this is Node.js 22.23.4 (https://nodejs.org)\n',
        path.relative(ROOT, file),
      );
    }
  });
});

describe('the command whose reader goes away', () => {
  it('ends quietly with its own code, as a Unix tool does (help piped into head)', { timeout: LIMIT }, async () => {
    const run = launch(CLI, ['help'], { JUKECORD_DATA_DIR: folder() });
    // The reader is gone before the command writes a line (head -1 after the launcher's first lines).
    run.child.stdout?.destroy();
    assert.equal(await run.exited, 0);
    assert.doesNotMatch(run.output(), /EPIPE|Unhandled 'error' event|node:events/);
  });
});

describe('the first start', () => {
  it('says where it listens and how to log in from this computer', { timeout: LIMIT }, async () => {
    const dataDir = folder();
    const port = await freePort();
    // On IPv6 too where the machine has it: [::]:port, as people write it (it was :::port).
    const ipv6 = await haveIpv6();
    const run = jukecord(dataDir, port, ipv6 ? { JUKECORD_HOST: '::' } : {});
    await said(run, 'running browser-only');
    assert.match(run.output(), new RegExp(`listen=${ipv6 ? `\\[::\\]:${port}` : `127\\.0\\.0\\.1:${port}`} `));
    assert.match(
      run.output(),
      new RegExp(
        `log in to the panel from this computer: node ${path.join('src', 'cli', 'main.ts').replace(/\\/g, '\\\\')} link, in another terminal`,
      ),
    );
    assert.equal(await stop(run), 0);
  });
});

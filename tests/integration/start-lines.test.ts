/**
 * What jukecord's start says of a setting written wrong, run as a host runs it from a checkout (src/main.ts as its own
 * process, browser-only on a throwaway data folder and a free port): a TZ its clock does not take, and a JUKECORD_
 * variable that is no setting, each with what to write instead.
 */
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// The checkout and jukecord's own file in it.
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MAIN = path.join(ROOT, 'src', 'main.ts');

// Data folders of this test's own, and whatever a failed test left running, both gone at the end.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-start-lines-'));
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

// jukecord started as `npm start` starts it, with only what is given here in its environment (no Discord token), until
// it says it is up; then stopped as Ctrl+C stops it. What it said on both streams.
async function startUp(env: Record<string, string>): Promise<string> {
  let output = '';
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], {
    env: { PATH: process.env.PATH ?? '', HOME: root, ...env },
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
  const exited = new Promise<void>((resolve) =>
    child.once('exit', () => {
      running.delete(child);
      resolve();
    }),
  );
  // A minute at most: a slow machine's first start.
  const until = Date.now() + 60_000;
  while (!output.includes('the panel and the API are up')) {
    if (Date.now() > until || child.exitCode !== null) assert.fail(`never came up:\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  child.kill('SIGTERM');
  await exited;
  return output;
}

describe('the start, of a setting written wrong', () => {
  it('says a TZ the clock does not take and a misspelt setting, each with what to write', async () => {
    const output = await startUp({
      JUKECORD_DATA_DIR: path.join(root, 'words'),
      JUKECORD_PORT: String(await freePort()),
      // A city misspelt (its clock stays on UTC without a word), and an underscore left out of a setting's name.
      TZ: 'Asia/Seol',
      JUKECORD_LOGLEVEL: 'debug',
    });
    assert.match(
      output,
      / warn {2}jukecord: TZ Asia\/Seol is not a time zone this machine's clock takes, so jukecord keeps its time in UTC \(the daily backup, "today" in the statistics\); write Asia\/Seoul\n/,
    );
    assert.match(output, / warn {2}jukecord: JUKECORD_LOGLEVEL is not a jukecord setting \(JUKECORD_LOG_LEVEL is\)\n/);
  });
});

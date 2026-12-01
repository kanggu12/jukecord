/**
 * The jukecord command on the machine jukecord runs on, as its own process where it matters: what it prints run from a
 * checkout the way the guide and the login page type it (node src/cli/main.ts).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// The command's file in this checkout, as `node src/cli/main.ts` names it.
const CLI = fileURLToPath(new URL('../../src/cli/main.ts', import.meta.url));

// A folder of this test's own for data folders, removed at the end.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-here-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

// A port nothing listens on: one the system gives, let go at once.
async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// The command as its own process, run as a host types it from a checkout: Node and the file, no option of Node's.
function command(args: readonly string[], env: Record<string, string>) {
  return spawnSync(process.execPath, [CLI, ...args], {
    // Only what is given here, as from a shell with nothing of jukecord's set (a minute: a slow machine's first start).
    env: { PATH: process.env.PATH ?? '', HOME: root, ...env },
    encoding: 'utf8',
    timeout: 60_000,
  });
}

describe('the jukecord command run from a checkout', () => {
  it("prints none of Node's notices about experimental features, as npm start does not", async () => {
    const dataDir = path.join(root, 'quiet');
    fs.mkdirSync(dataDir);
    const env = { JUKECORD_DATA_DIR: dataDir, JUKECORD_PORT: String(await freePort()) };
    // Its version, a command to a jukecord that does not run (which then looks at the data folder's hold, opened with
    // node:sqlite), the login page's own command, and the database's.
    const version = command(['--version'], env);
    assert.equal(version.status, 0, version.stderr);
    assert.equal(version.stderr, '');
    for (const args of [['status'], ['link'], ['db', 'status', `sqlite:${path.join(dataDir, 'none.db')}`]]) {
      const ran = command(args, env);
      // Each says why it did nothing, in jukecord's words alone.
      assert.notEqual(ran.status, 0, args.join(' '));
      assert.doesNotMatch(ran.stderr, /ExperimentalWarning|experimental feature/, args.join(' '));
      assert.match(ran.stderr, /^jukecord/, args.join(' '));
    }
  });
});

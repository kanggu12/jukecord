/**
 * Which jukecord acts on a database, with jukecord itself (src/main.ts) run as processes, as a host runs them. A second
 * one process on a database another jukecord acts on is refused at its start, saying so and what to do, and starts once
 * the first stopped. A core frozen past its lease (stopped with SIGSTOP, as a paused machine or container is) wakes up
 * after another core took over, and steps down without writing anything over the next core's state, and without one
 * more heartbeat that would have every edge follow it again. A jukecord whose connections to the database are cut on its
 * side alone (a proxy, a load balancer, a NAT forgetting the flow) takes its hold back and plays on, where it took its
 * own earlier session for another jukecord and stopped. Each service is a process of its own on free ports, a
 * throwaway data folder each, browser-only (nothing reaches Discord); on SQLite and each server database the tests
 * have, a split with JUKECORD_TEST_BUS_URL's bus.
 */
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ServerAddress } from '../../src/store/address.ts';
import { TEST_BUS_URL } from '../support/bus.ts';
import { eachDatabase } from '../support/databases.ts';
import { halfProxy } from '../support/halfproxy.ts';
import { cut } from '../support/holds.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MAIN = path.join(ROOT, 'src', 'main.ts');
// The longest one test may take: a core waits for the lease of the one before it to run out (20 s), and more.
const LIMIT = 180_000;
// The secret a split's services share.
const SECRET = 'made-up-internal-secret-of-32-characters-and-more';

const folders: string[] = [];
const running = new Set<ChildProcess>();
after(() => {
  // Whatever a failed test left running is stopped, by its own process (a frozen one too: SIGKILL ends it as it is).
  for (const child of running) child.kill('SIGKILL');
  for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true });
});

// A throwaway data folder.
function folder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-acting-'));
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

// One service of jukecord: its output, its data folder and port, and how it ended.
interface Run {
  readonly child: ChildProcess;
  readonly dataDir: string;
  readonly port: number;
  readonly output: () => string;
  readonly exited: Promise<number | null>;
}
function service(env: Record<string, string>, dataDir = folder()): Run {
  const port = Number(env.JUKECORD_PORT);
  let output = '';
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], {
    // A clean environment: no Discord token, no settings of the machine running the tests.
    env: { PATH: process.env.PATH ?? '', HOME: os.tmpdir(), JUKECORD_DATA_DIR: dataDir, ...env },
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
  return { child, dataDir, port, output: () => output, exited };
}

// Waits for a line in a service's output (or its end).
async function said(run: Run, text: string | RegExp, ms = 60_000): Promise<void> {
  const until = Date.now() + ms;
  const found = () => (typeof text === 'string' ? run.output().includes(text) : text.test(run.output()));
  while (!found()) {
    if (Date.now() > until || run.child.exitCode !== null) assert.fail(`never said "${text}":\n${run.output()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// The API through an edge, as the host there.
async function api(edge: Run, method: string, url: string, body?: unknown) {
  const token = fs.readFileSync(path.join(edge.dataDir, 'host-token'), 'utf8').trim();
  const response = await fetch(`http://127.0.0.1:${edge.port}/api/v1${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

// Asks until the answer is 200 (the edge refuses with 503 while it has no core): a change made by the core in place.
async function made(edge: Run, method: string, url: string, body: unknown, ms = 60_000): Promise<void> {
  const until = Date.now() + ms;
  for (;;) {
    const answer = await api(edge, method, url, body);
    if (answer.status === 200) return;
    if (Date.now() > until) assert.fail(`${method} ${url} answered ${answer.status}: ${JSON.stringify(answer.json)}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

let prefixes = 0;

eachDatabase('a split jukecord whose core froze past its lease', (db) => {
  it('steps down as it wakes, writing nothing over the next core’s state, and no edge follows it again', {
    timeout: LIMIT,
    skip:
      (db.kind === 'sqlite' && 'a split needs a database every service reaches') ||
      (TEST_BUS_URL === null && 'a split needs a bus: JUKECORD_TEST_BUS_URL names none') ||
      (process.platform === 'win32' && 'Windows cannot freeze a process with a signal'),
  }, async () => {
    prefixes += 1;
    // What every service of this split is given: the database, a bus of its own on the test's server, the secret.
    const split = {
      JUKECORD_DATABASE_URL: await db.url(),
      JUKECORD_BUS_URL: TEST_BUS_URL ?? '',
      JUKECORD_KEY_PREFIX: `jkt-acting-${process.pid}-${prefixes}`,
      JUKECORD_INTERNAL_SECRET: SECRET,
    };
    const core = async () =>
      service({
        ...split,
        JUKECORD_ROLE: 'core',
        JUKECORD_PORT: String(await freePort()),
        JUKECORD_INTERNAL_PORT: String(await freePort()),
      });
    const first = await core();
    await said(first, 'the core answers its edges');
    const edge = service({
      ...split,
      JUKECORD_ROLE: 'edge',
      JUKECORD_PORT: String(await freePort()),
      JUKECORD_CORE_URL: 'http://127.0.0.1:1',
    });
    await said(edge, /the core is here core=(core-\w+)/);
    const frozen = /the core is here core=(core-\w+)/.exec(edge.output())?.[1] ?? '';
    // The first core's state: the track repeats.
    await made(edge, 'PUT', '/guilds/local/player/repeat', { mode: 'track' });
    // Frozen, as a paused machine is: its lease runs out, and the next core takes it.
    first.child.kill('SIGSTOP');
    const second = await core();
    // Its lease ran out: the next core takes it, and waits for the database while the frozen one acts on it. That
    // one's connection to the database is cut, as the database's own timeout ends the session of a process that
    // said nothing for a minute.
    await said(second, 'this core waits until it stops');
    await cut((await db.address()) as ServerAddress, 'acting', false);
    await said(second, 'the core answers its edges');
    // Through the edge, the next core's state: the queue repeats. (The frozen core hears the command too, held for it
    // on its connection to the bus until it wakes up.)
    await made(edge, 'PUT', '/guilds/local/player/repeat', { mode: 'queue' });
    const store = await db.open();
    const saved = async () => (await store.playerState.all()).find((row) => row.guildId === 'local');
    const theirs = await saved();
    assert.equal(theirs?.repeat, 'queue');
    const before = edge.output().length;
    // The first core wakes up: it steps down at once, as a core whose lease went unrenewed.
    first.child.kill('SIGCONT');
    assert.equal(await first.exited, 1, first.output());
    // As its heartbeat finds its lease gone, or its connection to the database (cut while it was frozen) taken by the
    // next core: whichever it meets first.
    assert.match(
      first.output(),
      /could not renew its lease on the bus in time; it steps down|another jukecord acts on the database: it took it/,
    );
    // It wrote nothing on its way out: neither its own old state over the next core's, nor what the commands held for
    // it would have made of it (the state is the next core's, to the millisecond it was saved).
    assert.deepEqual(await saved(), theirs);
    // And the edge never took it for the core again (its panels were not told to reconnect twice).
    assert.doesNotMatch(edge.output().slice(before), new RegExp(`another core runs now .*core=${frozen}`));
    for (const run of [edge, second]) {
      run.child.kill('SIGTERM');
      assert.equal(await run.exited, 0, run.output());
    }
  });
});

eachDatabase('two jukecords on one database', (db) => {
  it('refuses the second one process at its start, saying another acts there and what to do, until the first stops', {
    timeout: LIMIT,
  }, async () => {
    const url = await db.url();
    const first = service({ JUKECORD_DATABASE_URL: url, JUKECORD_PORT: String(await freePort()) });
    await said(first, 'the panel and the API are up');
    // A second copy started with the same address and a data folder and port of its own (a first start).
    const dataDir = path.join(folder(), 'second');
    const env = { JUKECORD_DATABASE_URL: url, JUKECORD_PORT: String(await freePort()) };
    const second = service(env, dataDir);
    // Refused with an exit its launcher does not take for a restart, in a sentence of its own, with no stack.
    assert.equal(await second.exited, 1, second.output());
    assert.match(
      second.output(),
      db.kind === 'sqlite'
        ? /\njukecord could not start: another jukecord acts on SQLite \(.+\): stop it, or give this one a database of its own \(JUKECORD_DATABASE_URL\)\n$/
        : /\njukecord could not start: another jukecord acts on (PostgreSQL|MySQL|MariaDB) \(.+\): stop it, or run this one as an edge of a split beside it \(JUKECORD_ROLE=edge\)\n$/,
    );
    assert.doesNotMatch(second.output(), /^\s+at /m);
    // Nothing of its first start left behind, and the first one plays on.
    assert.equal(fs.existsSync(dataDir), false);
    assert.equal((await api(first, 'GET', '/status')).status, 200);
    // The first stopped: the second starts.
    first.child.kill('SIGTERM');
    assert.equal(await first.exited, 0, first.output());
    const again = service(env, dataDir);
    await said(again, 'the panel and the API are up');
    again.child.kill('SIGTERM');
    assert.equal(await again.exited, 0, again.output());
  });
});

eachDatabase('a jukecord whose database connections are cut on its side alone', (db) => {
  it('takes its hold back from its own earlier session and plays on, rather than stop for another jukecord', {
    timeout: LIMIT,
    skip: db.kind === 'sqlite' && 'a file’s lock has no connection to cut',
  }, async () => {
    // Its database through something that forgets flows: the server keeps each session when the jukecord's end resets.
    const address = (await db.address()) as ServerAddress;
    const proxy = await halfProxy(address.host, address.port);
    try {
      const url = new URL(await db.url());
      url.hostname = '127.0.0.1';
      url.port = String(proxy.port);
      const run = service({ JUKECORD_DATABASE_URL: url.href, JUKECORD_PORT: String(await freePort()) });
      await said(run, 'the panel and the API are up');
      proxy.cutClients();
      await said(run, 'this jukecord acts on the database alone again');
      // Still the jukecord that plays: it answers, and stopped for nobody.
      assert.equal((await api(run, 'GET', '/status')).status, 200);
      assert.doesNotMatch(run.output(), /another jukecord acts on the database|stopping/);
      run.child.kill('SIGTERM');
      assert.equal(await run.exited, 0, run.output());
    } finally {
      await proxy.close();
    }
  });
});

/**
 * Which jukecord acts on a database, with jukecord itself (src/main.ts) run as processes, as a host runs them. A second
 * one process on a database another jukecord acts on is refused at its start, saying so and what to do, and starts once
 * the first stopped; one a supervisor runs waits instead (refused, it was only started again and again), saying so in
 * its log, on its port (/readyz) and to `jukecord status`. One whose database restarted while another waited to act
 * writes nothing more from the moment its hold is lost, and stops for the one that took the database meanwhile. One
 * started again soon after its connections were cut on its side alone waits for its own earlier session, which the
 * server ends after its own idle limit when that is short. A core frozen past its lease (stopped with SIGSTOP, as a
 * paused machine or container is) wakes up after another core took over, and steps down without writing anything over
 * the next core's state, and without one more heartbeat that would have every edge follow it again. A jukecord whose
 * connections to the database are cut on its side alone (a proxy, a load balancer, a NAT forgetting the flow) takes its
 * hold back and plays on, where it took its own earlier session for another jukecord and stopped. Each service is a
 * process of its own on free ports, a throwaway data folder each, browser-only (nothing reaches Discord); on SQLite and
 * each server database the tests have, a split with JUKECORD_TEST_BUS_URL's bus.
 */
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WAITING_WORDS } from '../../src/roles/waiting.ts';
import type { ServerAddress } from '../../src/store/address.ts';
import { TEST_BUS_URL } from '../support/bus.ts';
import { eachDatabase } from '../support/databases.ts';
import { halfProxy } from '../support/halfproxy.ts';
import { cut } from '../support/holds.ts';
import { quickIdleDatabase } from '../support/idle.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MAIN = path.join(ROOT, 'src', 'main.ts');
const CLI = path.join(ROOT, 'src', 'cli', 'main.ts');
// The longest one test may take: a core waits for the lease of the one before it to run out (20 s), and more.
const LIMIT = 180_000;
// The secret a split's services share.
const SECRET = 'made-up-internal-secret-of-32-characters-and-more';

const folders: string[] = [];
const running = new Set<ChildProcess>();
// Whatever a failed test left running is ended before the next test begins, by its own process (a frozen one too:
// SIGKILL ends it as it is): one left acting on a database would refuse the next test's jukecord on it.
afterEach(async () => {
  const left = [...running];
  for (const child of left) child.kill('SIGKILL');
  await Promise.all(
    left.map(
      (child) => new Promise((resolve) => (child.exitCode === null ? child.once('exit', resolve) : resolve(null))),
    ),
  );
});
after(() => {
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
function service(env: Record<string, string>, dataDir = folder(), channel = false): Run {
  const port = Number(env.JUKECORD_PORT);
  let output = '';
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], {
    // A clean environment: no Discord token, no settings of the machine running the tests.
    env: { PATH: process.env.PATH ?? '', HOME: os.tmpdir(), JUKECORD_DATA_DIR: dataDir, ...env },
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe', ...(channel ? (['ipc'] as const) : [])],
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

// A service run as a supervisor runs it (a container's restart policy): started again whenever it ends, until stopped.
interface Supervised {
  /** The run going now. */
  current(): Run;
  /** Everything every run said, in order. */
  output(): string;
  /** Stops it, as its supervisor's stop does (SIGTERM): resolves with how the last run ended. */
  stop(): Promise<number | null>;
}
function supervised(env: Record<string, string>, dataDir = folder()): Supervised {
  const runs: Run[] = [service(env, dataDir)];
  let stopping = false;
  void (async () => {
    for (;;) {
      await runs[runs.length - 1]?.exited;
      if (stopping) return;
      // A moment between two runs, as a restart policy has.
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (stopping) return;
      runs.push(service(env, dataDir));
    }
  })();
  const current = (): Run => runs[runs.length - 1] as Run;
  return {
    current,
    output: () => runs.map((run) => run.output()).join(''),
    stop: async () => {
      stopping = true;
      current().child.kill('SIGTERM');
      return current().exited;
    },
  };
}

// Waits for a line in what a supervised service said, whichever run said it.
async function saidBy(run: Supervised, text: string, ms = 60_000): Promise<void> {
  const until = Date.now() + ms;
  while (!run.output().includes(text)) {
    if (Date.now() > until) assert.fail(`never said "${text}":\n${run.output()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// The command a host types, run where a service's data folder is: its output and its exit code.
async function command(args: string[], env: Record<string, string>): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], {
    env: { PATH: process.env.PATH ?? '', HOME: os.tmpdir(), ...env },
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (chunk) => {
    output += String(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    output += String(chunk);
  });
  const code = await new Promise<number | null>((resolve) => child.once('exit', resolve));
  return { code, output };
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

describe('a jukecord the launcher started, waiting for another', () => {
  it('ends when its launcher is gone, rather than wait on alone', { timeout: LIMIT }, async () => {
    const dataDir = folder();
    const url = `sqlite:${path.join(dataDir, 'jukecord.db')}`;
    const first = service({ JUKECORD_DATABASE_URL: url, JUKECORD_PORT: String(await freePort()) }, dataDir);
    await said(first, 'the panel and the API are up');
    // With the channel the launcher has to it (src/launched.ts).
    const waiting = service(
      { JUKECORD_DATABASE_URL: url, JUKECORD_PORT: String(await freePort()), JUKECORD_SUPERVISOR: 'launcher' },
      folder(),
      true,
    );
    await said(waiting, /waits until it stops/);
    // What a killed launcher leaves: its end of the channel closed.
    waiting.child.disconnect();
    const ended = await Promise.race([
      waiting.exited.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(resolve, 20_000, false).unref()),
    ]);
    assert.ok(ended, `it waits on alone:\n${waiting.output()}`);
    first.child.kill('SIGTERM');
    await first.exited;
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

eachDatabase('two jukecords on one database, the second run by a supervisor', (db) => {
  it('keeps the second one process waiting, saying so in its log, on its port and to jukecord status, until the first stops', {
    timeout: LIMIT,
  }, async () => {
    const url = await db.url();
    const first = service({ JUKECORD_DATABASE_URL: url, JUKECORD_PORT: String(await freePort()) });
    await said(first, 'the panel and the API are up');
    // A second, run by a supervisor that would only start it again if it ended (a first start, its own data folder).
    const dataDir = path.join(folder(), 'second');
    const env = { JUKECORD_DATABASE_URL: url, JUKECORD_PORT: String(await freePort()), JUKECORD_SUPERVISOR: 'docker' };
    const second = service(env, dataDir);
    await said(
      second,
      'another jukecord acts on this database; this jukecord waits until it stops (only one may act on it)',
    );
    // Its port says it runs, and waits: alive, not ready, and why (never where its database is).
    const base = `http://127.0.0.1:${second.port}`;
    const until = Date.now() + 30_000;
    while ((await fetch(`${base}/healthz`).catch(() => null))?.status !== 200) {
      if (Date.now() > until) assert.fail(`its port never answered:\n${second.output()}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const ready = await fetch(`${base}/readyz`);
    assert.equal(ready.status, 503);
    assert.deepEqual(await ready.json(), { ready: false, discord: false, parts: {}, waiting: WAITING_WORDS.another });
    // jukecord status, typed where it runs: what it waits for, and to ask again later (exit code 4).
    const status = await command(['status'], { JUKECORD_DATA_DIR: dataDir, JUKECORD_PORT: env.JUKECORD_PORT });
    assert.equal(status.code, 4, status.output);
    assert.equal(status.output.trim(), WAITING_WORDS.another);
    // Still there, waiting: never ended for its supervisor to start it again.
    assert.equal(second.child.exitCode, null);
    // The first stops: the second starts, on the same port.
    first.child.kill('SIGTERM');
    assert.equal(await first.exited, 0, first.output());
    await said(second, 'the panel and the API are up');
    assert.equal((await api(second, 'GET', '/status')).status, 200);
    second.child.kill('SIGTERM');
    assert.equal(await second.exited, 0, second.output());
  });
});

eachDatabase('a jukecord whose database restarted while another waited to act on it', (db) => {
  it('writes nothing more once its hold is lost, and stops for the one that took the database meanwhile', {
    timeout: LIMIT,
    skip: db.kind === 'sqlite' && 'a file’s lock has no connection to lose',
  }, async () => {
    // The first reaches its database through something that can act out the database restarting, for it alone.
    const address = (await db.address()) as ServerAddress;
    const proxy = await halfProxy(address.host, address.port);
    let second: Supervised | null = null;
    try {
      const url = await db.url();
      const through = new URL(url);
      through.hostname = '127.0.0.1';
      through.port = String(proxy.port);
      const first = service({
        JUKECORD_DATABASE_URL: through.href,
        JUKECORD_PORT: String(await freePort()),
        JUKECORD_SUPERVISOR: 'docker',
      });
      await said(first, 'the panel and the API are up');
      await made(first, 'PUT', '/guilds/local/player/repeat', { mode: 'track' });
      // The second, run by a supervisor too (started again whenever it ends), waits to act on the database.
      second = supervised({
        JUKECORD_DATABASE_URL: url,
        JUKECORD_PORT: String(await freePort()),
        JUKECORD_SUPERVISOR: 'docker',
      });
      await saidBy(second, 'another jukecord acts on ');
      // The database restarts for the first: its sessions end, and it cannot reach the database for a while.
      proxy.down();
      const downAt = Date.now();
      // The second takes the database meanwhile, and plays on it: its state, the queue repeats.
      await saidBy(second, 'the panel and the API are up');
      await made(second.current(), 'PUT', '/guilds/local/player/repeat', { mode: 'queue' });
      const store = await db.open();
      const saved = async () => (await store.playerState.all()).find((row) => row.guildId === 'local');
      assert.equal((await saved())?.repeat, 'queue');
      // The database answers the first again, after long enough that a hold tried again ever less often (at once, then
      // after 1, 2 and 4 s) would come back only after a while. Asked for a change, it writes none of it over the
      // second's state.
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, downAt + 8000 - Date.now())));
      proxy.up();
      await api(first, 'PUT', '/guilds/local/player/repeat', { mode: 'off' }).catch(() => null);
      // It stops, for the one that acts now.
      assert.equal(await first.exited, 1, first.output());
      assert.match(
        first.output(),
        /another jukecord acts on the database: it took it while this one’s hold was lost; this one stops/,
      );
      assert.equal((await saved())?.repeat, 'queue');
      // The second plays on.
      assert.equal((await api(second.current(), 'GET', '/status')).status, 200);
      assert.equal(await second.stop(), 0, second.output());
      second = null;
    } finally {
      await second?.stop();
      await proxy.close();
    }
  });
});

eachDatabase('a jukecord started again soon after its database connections were cut on its side alone', (db) => {
  it('waits for its own earlier session, which a server with a short idle limit ends soon, and starts', {
    timeout: LIMIT,
    skip: db.kind === 'sqlite' && 'a file’s lock has no connection to cut',
  }, async (t) => {
    // A database whose server ends a session silent for 4 s (a host's short idle limit).
    const quick = await quickIdleDatabase((await db.address()) as ServerAddress, await db.url(), 4);
    if (!quick) return t.skip('the test server’s user may not make a database of its own');
    const proxy = await halfProxy(quick.address.host, quick.address.port);
    try {
      const through = new URL(quick.url);
      through.hostname = '127.0.0.1';
      through.port = String(proxy.port);
      const dataDir = folder();
      const port = String(await freePort());
      const first = service({ JUKECORD_DATABASE_URL: through.href, JUKECORD_PORT: port }, dataDir);
      await said(first, 'the panel and the API are up');
      // Cut on its side, with nothing passing any more: the server keeps its sessions, and its holds with them.
      proxy.refuse();
      proxy.cutClients();
      // It ends there (as a host may end it), and is started again at once, reaching the database directly.
      first.child.kill('SIGKILL');
      await first.exited;
      const started = Date.now();
      const again = service({ JUKECORD_DATABASE_URL: quick.url, JUKECORD_PORT: port }, dataDir);
      await said(again, 'the panel and the API are up', 90_000);
      const tookMs = Date.now() - started;
      // It waited for its own earlier session, said so, and never took it for another jukecord's.
      assert.match(again.output(), /this jukecord’s own earlier connection to the database still holds it/);
      assert.doesNotMatch(again.output(), /another jukecord acts/);
      // As soon as the server's own limit ended that session: never the minute a hold once asked for on it instead.
      assert.ok(tookMs < 40_000, `started after ${tookMs} ms:\n${again.output()}`);
      again.child.kill('SIGTERM');
      assert.equal(await again.exited, 0, again.output());
    } finally {
      await proxy.close();
      await quick.drop();
    }
  });
});

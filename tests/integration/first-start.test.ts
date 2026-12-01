/**
 * The first start as a host meets it, with jukecord itself (src/main.ts) and its command (src/cli/main.ts) run as
 * processes: an older Node.js is told so in one sentence, the start says how to log in and where it listens, a second
 * jukecord on the same data folder is refused, the commonest failures end on a sentence instead of a stack, a port
 * another program holds ends each role's start before its database is opened, a restore is refused while jukecord runs
 * and works once it stopped, and the command ends quietly when its reader goes away.
 * Each run is a jukecord of its own on a free port and a throwaway data folder, browser-only (nothing reaches Discord).
 */
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { takeDatabase } from '../../src/store/hold.ts';
import { openStore } from '../../src/store/open.ts';
import { MIGRATIONS } from '../../src/store/schema.ts';
import { TEST_BUS_URL } from '../support/bus.ts';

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
function launch(
  file: string,
  args: readonly string[],
  env: Record<string, string>,
  node: string[] = [],
  through: readonly string[] = [],
): Run {
  let output = '';
  // Run through another program first when one is given (setpriv: see closedTo), Node after it.
  const [program = process.execPath, ...before] = [...through, ...(through.length > 0 ? [process.execPath] : [])];
  const child = spawn(program, [...before, ...node, '--disable-warning=ExperimentalWarning', file, ...args], {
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

// A database as 0.4.0 left it: at schema 10 (this release's first start brings it to 11), in WAL mode as jukecord
// keeps one.
function olderDatabase(file: string): void {
  const old = new DatabaseSync(file);
  old.exec('PRAGMA journal_mode = WAL');
  for (const migration of MIGRATIONS.filter((entry) => entry.version <= 10)) old.exec(migration.sql);
  old.exec('PRAGMA user_version = 10');
  old.close();
}

// The schema a SQLite database is at, read without changing it.
function schemaOf(file: string): number {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return Number(db.prepare('PRAGMA user_version').get()?.user_version);
  } finally {
    db.close();
  }
}

// What a service of a split is given besides its role: addresses where nothing answers, which it must not reach.
async function split(role: 'core' | 'edge', bus: string | null): Promise<Record<string, string>> {
  const nobody = await freePort();
  return {
    JUKECORD_ROLE: role,
    JUKECORD_DATABASE_URL: `postgres://jukecord:jukecord@127.0.0.1:${nobody}/jukecord`,
    JUKECORD_BUS_URL: bus ?? `redis://127.0.0.1:${nobody}`,
    // A lease of its own on a bus other tests share.
    JUKECORD_KEY_PREFIX: `jkt-first-${process.pid}`,
    JUKECORD_INTERNAL_SECRET: 'made-up-internal-secret-of-32-characters',
    JUKECORD_CORE_URL: `http://127.0.0.1:${nobody}`,
  };
}

// How to run a jukecord as a user a folder of mode 000 is closed to, as a data volume another user made is (mode 700,
// someone else's): as itself unless it is root, whom no mode stops; root without the powers that let it past a mode
// (setpriv drops them). Null where that cannot be done: Windows, or root without setpriv.
function closedTo(): string[] | null {
  if (process.platform === 'win32') return null;
  if (process.getuid?.() !== 0) return [];
  try {
    execFileSync('setpriv', ['--version'], { stdio: 'ignore' });
  } catch {
    return null;
  }
  return ['setpriv', '--inh-caps=-dac_override,-dac_read_search', '--bounding-set=-dac_override,-dac_read_search'];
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

  it('says where it listens and how to log in whatever the log level, warn among them', {
    timeout: LIMIT,
  }, async () => {
    // A log level of warn (the environment's here; one saved from the settings page alike) left the start's first line
    // alone: the lines a host needs to use jukecord at all were dropped with the other info lines.
    const run = jukecord(folder(), await freePort(), { JUKECORD_LOG_LEVEL: 'warn' });
    await said(run, 'the panel and the API are up');
    await said(run, 'log in to the panel from this computer');
    // The rest of the info lines stay out, as the level says.
    assert.doesNotMatch(run.output(), /running browser-only/);
    assert.equal(await stop(run), 0);
  });

  it('refuses a second jukecord on the same data folder, naming the folder and the first one', {
    timeout: LIMIT,
  }, async () => {
    const dataDir = folder();
    const first = jukecord(dataDir, await freePort());
    await said(first, 'the panel and the API are up');
    try {
      // Another port, as a copy unpacked beside the first one would be given to dodge the clash.
      const second = jukecord(dataDir, await freePort());
      assert.equal(await second.exited, 1);
      assert.match(
        second.output(),
        new RegExp(
          `^jukecord could not start: another jukecord \\(pid ${first.child.pid}, on 127\\.0\\.0\\.1:\\d+\\) runs on the data folder .+: stop it, or give this one a data folder of its own \\(JUKECORD_DATA_DIR\\) and a port of its own \\(JUKECORD_PORT\\)\\n$`,
        ),
      );
    } finally {
      assert.equal(await stop(first), 0);
    }
    // The first stopped: the next one starts there.
    const again = jukecord(dataDir, await freePort());
    await said(again, 'the panel and the API are up');
    assert.equal(await stop(again), 0);
  });

  it('says a data folder this user may not open as the data folder, in each role, not as settings.json in it', {
    timeout: LIMIT,
    skip: closedTo() === null && 'no way to run jukecord as a user a folder is closed to',
  }, async () => {
    const dataDir = path.join(folder(), 'data');
    fs.mkdirSync(dataDir);
    // A volume another user made: not empty (its own settings.json), and closed to the one jukecord runs as.
    fs.writeFileSync(path.join(dataDir, 'settings.json'), '{"version":1,"settings":{}}');
    fs.chmodSync(dataDir, 0o000);
    try {
      for (const role of ['all', 'core', 'edge'] as const) {
        const env = role === 'all' ? {} : await split(role, null);
        const run = launch(MAIN, [], { JUKECORD_DATA_DIR: dataDir, ...env }, [], closedTo() ?? []);
        assert.equal(await run.exited, 2, role);
        // The data folder's sentence, with what to do; it was "…/settings.json cannot be read (EACCES: …)".
        assert.equal(
          run.output(),
          `jukecord cannot start with these settings:\n- the user ${os.userInfo().username} may not open the data folder ${dataDir}; give it the folder (chown), or set JUKECORD_DATA_DIR to one it can write\n`,
          role,
        );
      }
    } finally {
      // Open again, for the folder to be removed after the tests.
      fs.chmodSync(dataDir, 0o700);
    }
  });

  it('says a data folder that is a file, a file that is no database and a port in use, each in a sentence', {
    timeout: LIMIT,
  }, async () => {
    const dir = folder();
    // A file where the data folder would be: refused as a setting, exit 2.
    const file = path.join(dir, 'not-a-folder');
    fs.writeFileSync(file, 'a file');
    const notFolder = jukecord(file, await freePort());
    assert.equal(await notFolder.exited, 2);
    assert.match(notFolder.output(), /- the data folder .+not-a-folder is a file, not a folder; set JUKECORD_DATA_DIR/);
    // A jukecord.db that is no database.
    const broken = path.join(dir, 'broken');
    fs.mkdirSync(broken);
    fs.writeFileSync(path.join(broken, 'jukecord.db'), 'these bytes are no SQLite database, only text\n'.repeat(4));
    const notDatabase = jukecord(broken, await freePort());
    assert.equal(await notDatabase.exited, 1);
    assert.match(
      notDatabase.output(),
      /jukecord cannot use its database reason=.+jukecord\.db is not a SQLite database/,
    );
    // A port another program holds.
    const holder = net.createServer();
    const port = await freePort();
    await new Promise<void>((resolve) => holder.listen(port, '127.0.0.1', () => resolve()));
    try {
      const taken = jukecord(path.join(dir, 'taken'), port);
      assert.equal(await taken.exited, 1);
      assert.match(
        taken.output(),
        new RegExp(
          `jukecord could not start: 127\\.0\\.0\\.1:${port} is in use by another program \\(another jukecord\\? .+ status says\\); set JUKECORD_PORT to a free port\\n$`,
        ),
      );
      // No stack: the sentence is the whole of it.
      for (const output of [notFolder.output(), notDatabase.output(), taken.output()]) {
        assert.doesNotMatch(output, /^\s+at /m);
      }
    } finally {
      holder.close();
    }
  });
});

describe('a port another program holds', () => {
  // A port held by another program for as long as the test runs, as by a jukecord of an older release still running.
  async function held(): Promise<{ readonly port: number; readonly close: () => void }> {
    const port = await freePort();
    const holder = net.createServer();
    await new Promise<void>((resolve) => holder.listen(port, '127.0.0.1', () => resolve()));
    return { port, close: () => holder.close() };
  }
  // The sentence a taken port has, naming the setting of that port: the last line of what the start says.
  const taken = (port: number, setting = 'JUKECORD_PORT') =>
    new RegExp(
      `(^|\\n)jukecord could not start: 127\\.0\\.0\\.1:${port} is in use by another program \\(another jukecord\\? .+ status says\\); set ${setting} to a free port\\n$`,
    );
  it('ends the start before the database is opened: an older jukecord’s, running there, stays as it was', {
    timeout: LIMIT,
  }, async () => {
    const dataDir = folder();
    const file = path.join(dataDir, 'jukecord.db');
    // 0.4.0's database: that jukecord takes no hold of its data folder, so only its port is taken.
    olderDatabase(file);
    const before = fs.readFileSync(file);
    const port = await held();
    try {
      const run = jukecord(dataDir, port.port);
      assert.equal(await run.exited, 1);
      // Not a byte changed: it was brought to schema 11 first, its queue table made again under the jukecord using it.
      assert.ok(fs.readFileSync(file).equals(before), 'the database was changed');
      // Said alone, before the start's first line.
      assert.match(run.output(), taken(port.port));
      assert.ok(run.output().startsWith('jukecord could not start: '), run.output());
    } finally {
      port.close();
    }
  });

  it('says a jukecord that holds the port as one to stop first, with no other port to take', {
    timeout: LIMIT,
  }, async () => {
    // A jukecord of an older release still running on the port (0.4.0 holds no lock of its data folder): it says
    // what it is, as every jukecord's status does.
    const port = await freePort();
    const older = http.createServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(
        request.url === '/api/v1/status'
          ? JSON.stringify({ version: '0.4.0', discord: false, mode: 'browser-only', uptimeMs: 1000 })
          : '{}',
      );
    });
    await new Promise<void>((resolve) => older.listen(port, '127.0.0.1', () => resolve()));
    try {
      const run = jukecord(folder(), port);
      assert.equal(await run.exited, 1);
      // It said to set JUKECORD_PORT to a free port: followed, both ran on one data folder.
      assert.equal(
        run.output(),
        `jukecord could not start: jukecord 0.4.0 already runs at 127.0.0.1:${port}: stop it first, then start this one\n`,
      );
    } finally {
      older.close();
    }
  });

  it('leaves nothing of a first start it refused on its port', { timeout: LIMIT }, async () => {
    const port = await held();
    try {
      // A first start: its data folder not made yet.
      const dataDir = path.join(folder(), 'first');
      const run = jukecord(dataDir, port.port);
      assert.equal(await run.exited, 1);
      assert.match(run.output(), taken(port.port));
      // The folder made for it, with its jukecord.lock and logs/, was left behind.
      assert.equal(fs.existsSync(dataDir), false);
    } finally {
      port.close();
    }
  });

  it('ends an edge’s start before it reaches its bus or its database', { timeout: LIMIT }, async () => {
    const port = await held();
    try {
      const run = launch(MAIN, [], {
        JUKECORD_DATA_DIR: folder(),
        JUKECORD_PORT: String(port.port),
        ...(await split('edge', null)),
      });
      assert.equal(await run.exited, 1);
      // Said alone, before the start's first line: nothing was asked of the bus or the database (each waited for at
      // an address where nothing answers).
      assert.match(run.output(), taken(port.port));
      assert.ok(run.output().startsWith('jukecord could not start: '), run.output());
    } finally {
      port.close();
    }
  });

  it('ends a core’s start once it holds its lease, before its database is opened, naming its internal port', {
    timeout: LIMIT,
    skip: TEST_BUS_URL === null && 'a core needs a bus: JUKECORD_TEST_BUS_URL names none',
  }, async () => {
    const internal = await held();
    try {
      // A first start: the data folder is made for it.
      const dataDir = path.join(folder(), 'core');
      const run = launch(MAIN, [], {
        JUKECORD_DATA_DIR: dataDir,
        JUKECORD_PORT: String(await freePort()),
        JUKECORD_INTERNAL_PORT: String(internal.port),
        ...(await split('core', TEST_BUS_URL)),
      });
      assert.equal(await run.exited, 1);
      // Said once it holds the lease, after the start's first line: a second core waits for the first one's lease, not
      // its ports. Its database (where nothing answers) was not asked: that was waited for a minute, and said.
      assert.match(run.output(), /starting jukecord/);
      assert.match(run.output(), taken(internal.port, 'JUKECORD_INTERNAL_PORT'));
      assert.doesNotMatch(run.output(), /does not answer yet|cannot reach its database/);
      // Nothing left of the start it refused: its jukecord.lock and logs/ stayed in a folder made for it.
      assert.equal(fs.existsSync(dataDir), false);
    } finally {
      internal.close();
    }
  });
});

describe('a new database on a data folder used before', () => {
  it('is said at the start, with the newest backup and how to put it back', { timeout: LIMIT }, async () => {
    // A data folder jukecord ran on (its host token from an earlier start, its daily backups), whose database is gone:
    // a database volume removed beside a kept data volume, a jukecord.db deleted.
    const dataDir = folder();
    const token = path.join(dataDir, 'host-token');
    fs.writeFileSync(token, 'jkc_made-up-host-token-of-an-earlier-start\n');
    const earlier = new Date(Date.now() - 86_400_000);
    fs.utimesSync(token, earlier, earlier);
    fs.mkdirSync(path.join(dataDir, 'backups'));
    for (const name of ['jukecord-2026-11-29T04-30-00-000Z.db', 'jukecord-2026-11-30T04-30-00-000Z.db'])
      fs.writeFileSync(path.join(dataDir, 'backups', name), 'a backup');
    const run = jukecord(dataDir, await freePort());
    await said(run, 'the panel and the API are up');
    // It started on the empty database without a word. A warning: it starts all the same.
    const newest = path.join(dataDir, 'backups', 'jukecord-2026-11-30T04-30-00-000Z.db');
    assert.ok(
      run
        .output()
        .includes(
          `the database is new, though this data folder was used before: if its data was lost, put back the newest backup, jukecord-2026-11-30T04-30-00-000Z.db (stop jukecord, then node ${path.join('src', 'cli', 'main.ts')} restore ${newest})`,
        ),
      run.output(),
    );
    assert.equal(await stop(run), 0);
    // Started again on it, the database is not new: nothing said.
    const again = jukecord(dataDir, await freePort());
    await said(again, 'the panel and the API are up');
    assert.doesNotMatch(again.output(), /the database is new/);
    assert.equal(await stop(again), 0);
  });

  it('is not said on a first start', { timeout: LIMIT }, async () => {
    const run = jukecord(path.join(folder(), 'first'), await freePort());
    await said(run, 'the panel and the API are up');
    assert.doesNotMatch(run.output(), /the database is new/);
    assert.equal(await stop(run), 0);
  });
});

describe('a start during a copy into its database', () => {
  it('waits for the copy before it brings the database up to date', { timeout: LIMIT }, async () => {
    const dataDir = folder();
    const file = path.join(dataDir, 'jukecord.db');
    olderDatabase(file);
    // jukecord db copy … --replace into it, under way: the copy holds the database alone (store/hold.ts).
    const copying = await takeDatabase({ kind: 'sqlite', file });
    const run = jukecord(dataDir, await freePort());
    try {
      await said(run, 'jukecord db copy is copying into this database; jukecord waits for it before it starts');
      // Nothing changed in it meanwhile: the start brought it to schema 11 first, beside the copy's transaction (on
      // SQLite a write the copy's held up, on PostgreSQL tables made beside the copy's), and waited only after.
      assert.equal(schemaOf(file), 10);
    } finally {
      await copying.release();
    }
    // The copy over: brought up to date, and started.
    await said(run, 'the panel and the API are up');
    assert.equal(schemaOf(file), MIGRATIONS.at(-1)?.version);
    assert.equal(await stop(run), 0);
  });

  it('waits for a copy into a file not made yet without making it', { timeout: LIMIT }, async () => {
    const dataDir = folder();
    const file = path.join(dataDir, 'jukecord.db');
    // jukecord db copy … sqlite: into a new data folder's file, under way: it holds the file before it makes it.
    const copying = await takeDatabase({ kind: 'sqlite', file });
    const run = jukecord(dataDir, await freePort());
    try {
      await said(run, 'jukecord db copy is copying into this database; jukecord waits for it before it starts');
      // Not made, nor opened: the start made the file before it waited, and a copy that failed then removed it from
      // under the jukecord that went on with it.
      assert.equal(fs.existsSync(file), false);
    } finally {
      await copying.release();
    }
    await said(run, 'the panel and the API are up');
    assert.equal(schemaOf(file), MIGRATIONS.at(-1)?.version);
    assert.equal(await stop(run), 0);
  });
});

describe('putting a backup back without Docker', () => {
  it('is refused while jukecord runs on the data folder, and puts it back once jukecord stopped', {
    timeout: LIMIT,
  }, async () => {
    const dataDir = folder();
    const port = await freePort();
    const run = jukecord(dataDir, port);
    await said(run, 'the panel and the API are up');
    const env = { JUKECORD_DATA_DIR: dataDir, JUKECORD_PORT: String(port) };
    // A backup, through jukecord, as `jukecord backup` makes one.
    const backup = launch(CLI, ['backup'], env);
    assert.equal(await backup.exited, 0, backup.output());
    const file = backup.output().split(' (')[0]?.trim() ?? '';
    assert.ok(fs.existsSync(file), backup.output());
    try {
      const refused = launch(CLI, ['restore', file], env);
      assert.equal(await refused.exited, 1);
      assert.match(
        refused.output(),
        new RegExp(
          `^jukecord restore: jukecord runs \\(pid ${run.child.pid}\\) on the data folder .+: stop it first \\(Ctrl\\+C where it runs\\), then restore; nothing was changed\\n$`,
        ),
      );
    } finally {
      assert.equal(await stop(run), 0);
    }
    const restored = launch(CLI, ['restore', file], env);
    assert.equal(await restored.exited, 0, restored.output());
    assert.match(
      restored.output(),
      /^restored .+ \(the database before it: .+jukecord\.db\.before-restore-\d{8}T\d{6}Z\)\n$/,
    );
    // A file that is no backup changes nothing, before anything is stopped or moved.
    const other = path.join(dataDir, 'notes.txt');
    fs.writeFileSync(other, 'not a backup');
    const wrong = launch(CLI, ['restore', other], env);
    // Refused (1), as every command's refusal: it was said as a typing mistake (2).
    assert.equal(await wrong.exited, 1);
    assert.match(wrong.output(), /is not a whole jukecord backup \(not an SQLite database\); nothing was changed/);
    // jukecord starts on what was put back.
    const again = jukecord(dataDir, port);
    await said(again, 'the panel and the API are up');
    assert.equal(await stop(again), 0);
  });

  it('puts one back before the first start, making the data folder for this user alone', {
    timeout: LIMIT,
  }, async () => {
    const dir = folder();
    // A backup brought from another machine: a jukecord database at the latest schema.
    const file = path.join(dir, 'jukecord-20261201T031000Z.db');
    await (await openStore({ kind: 'sqlite', file })).close();
    // A new machine's data folder, not made yet (nothing has started there), two folders deep.
    const dataDir = path.join(dir, 'new-machine', 'jukecord');
    const restored = launch(CLI, ['restore', file], { JUKECORD_DATA_DIR: dataDir });
    assert.equal(await restored.exited, 0, restored.output());
    // Nothing was there before it to keep.
    assert.equal(restored.output(), `restored ${file}\n`);
    assert.ok(fs.existsSync(path.join(dataDir, 'jukecord.db')));
    // Made as jukecord makes it, whatever the command's umask: it will hold logins and tokens.
    if (process.platform !== 'win32') assert.equal(fs.statSync(dataDir).mode & 0o777, 0o700);
    // jukecord starts on what was put back.
    const run = jukecord(dataDir, await freePort());
    await said(run, 'the panel and the API are up');
    assert.equal(await stop(run), 0);
  });
});

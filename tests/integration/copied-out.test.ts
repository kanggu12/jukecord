/**
 * A SQLite database whose data was copied to another database to be used there: by the panel's move, or by jukecord db
 * copy of the database in use to a server, as the install guide has it. Dropping the new address (from .env, or by
 * removing settings.json) started jukecord on the old file, as it was then, without a word. The file keeps a note of
 * where its data went now, which a start on it, db status and the panel's Database tile say. jukecord run as its own
 * process where the start is what is tried, browser-only on throwaway data folders.
 */
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { words } from '../../panel/src/i18n.ts';
import { summaryOf } from '../../panel/src/views/settings-model.ts';
import { run } from '../../src/cli/main.ts';
import { RESTART_EXIT_CODE } from '../../src/settings/restart.ts';
import { copiedOut, noteOf } from '../../src/store/note.ts';
import { Store } from '../../src/store/store.ts';
import { eachDatabase } from '../support/databases.ts';

// The checkout, and jukecord's own file in it.
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MAIN = path.join(ROOT, 'src', 'main.ts');

// Data folders of this test's own, and whatever a failed test left running, both gone at the end.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-copied-out-'));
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

// jukecord on a data folder and a port, as `npm start` starts it: what it said, and how it ended.
function start(dataDir: string, port: number, env: Record<string, string> = {}) {
  let output = '';
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], {
    env: { PATH: process.env.PATH ?? '', HOME: root, JUKECORD_DATA_DIR: dataDir, JUKECORD_PORT: String(port), ...env },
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
  // Waits for a line it says (a minute at most: a slow machine's start).
  const said = async (text: string) => {
    const until = Date.now() + 60_000;
    while (!output.includes(text)) {
      if (Date.now() > until || child.exitCode !== null) assert.fail(`never said "${text}":\n${output}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  return { child, output: () => output, exited, said };
}

// The API of a running jukecord, as the host.
function client(port: number, dataDir: string) {
  return async (method: string, url: string, body?: unknown) => {
    const token = fs.readFileSync(path.join(dataDir, 'host-token'), 'utf8').trim();
    const response = await fetch(`http://127.0.0.1:${port}/api/v1${url}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, json: (await response.json()) as Record<string, unknown> };
  };
}

// The jukecord command's db words, on a data folder of its own, with what they printed.
async function db(words: readonly string[], dataDir: string, env: NodeJS.ProcessEnv = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(['db', ...words], { JUKECORD_DATA_DIR: dataDir, ...env }, (text, error) =>
    (error ? err : out).push(text),
  );
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('a SQLite database moved from with the panel', () => {
  it('keeps a note of where its data went, which a start on it and the panel say once the new address is gone', {
    timeout: 240_000,
  }, async () => {
    const dataDir = path.join(root, 'moved');
    const port = await freePort();
    const first = start(dataDir, port, { JUKECORD_SUPERVISOR: 'launcher' });
    await first.said('the panel and the API are up');
    const api = client(port, dataDir);
    assert.equal((await api('POST', '/settings/database-move', { url: 'sqlite:moved.db' })).status, 200);
    let phase = '';
    for (let tries = 0; tries < 400 && phase !== 'copied'; tries += 1) {
      phase = String(((await api('GET', '/settings/database-move')).json.state as { phase: string }).phase);
      if (phase === 'failed') assert.fail('the copy failed');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal((await api('POST', '/settings/database-move/switch')).status, 200);
    assert.equal(await first.exited, RESTART_EXIT_CODE);
    // The file it left says where its data went.
    const old = path.join(dataDir, 'jukecord.db');
    assert.match(copiedOut(old)?.to ?? '', /^SQLite \(.+moved\.db\)$/);
    // settings.json removed (or the address dropped from .env): the start went on with the old file without a word.
    fs.rmSync(path.join(dataDir, 'settings.json'));
    const second = start(dataDir, port);
    await second.said('the panel and the API are up');
    assert.match(
      second.output(),
      / warn {2}database: this database's data was copied to another one to be used there; jukecord starts on it as it was then \(set JUKECORD_DATABASE_URL to that one, or remove .+jukecord\.db\.copied-to\.json once this one is meant\) to=SQLite \(.+moved\.db\) at=\d{4}-/,
    );
    // The settings page's view, and its Database tile, say it too.
    const view = (await client(port, dataDir)('GET', '/settings')).json;
    assert.match(String((view.copiedTo as { to?: string } | null)?.to), /^SQLite \(.+moved\.db\)$/);
    const tile = summaryOf(view as never, 'database', null, words('en'), 'en');
    assert.equal(tile.lamp?.word, 'Copied elsewhere');
    assert.match(tile.sentence.replaceAll(' ', ' '), /^Its data was copied to SQLite \(.+moved\.db\) on /);
    second.child.kill('SIGTERM');
    await second.exited;
    // db status says it, and a copy back into the file takes the note away (it holds the data again).
    assert.match((await db(['status', 'sqlite:'], dataDir)).out, /\nCopied out: its data was copied to SQLite \(/);
    const back = await db(['copy', 'sqlite:moved.db', 'sqlite:jukecord.db', '--replace'], dataDir);
    assert.equal(back.code, 0, back.err);
    assert.equal(fs.existsSync(noteOf(old)), false);
  });
});

eachDatabase('a SQLite database copied out with jukecord db copy', (database) => {
  // A data folder whose own file jukecord ran on, and the target's address.
  const ready = async (name: string) => {
    const url = await database.anotherUrl();
    const dataDir = path.join(root, `${name}-${database.name.replace(/[^a-z0-9]+/gi, '-')}`);
    fs.mkdirSync(dataDir, { recursive: true });
    const live = path.join(dataDir, 'jukecord.db');
    await (await Store.open(live)).close();
    return { url, dataDir, live };
  };
  const where = /^(SQLite|PostgreSQL|MySQL|MariaDB) \(/;

  it('keeps a note when the new address was set first, as the install guide has it, and none for a backup put in', async () => {
    const { url, dataDir, live } = await ready('set-first');
    const env = { JUKECORD_DATABASE_URL: url };
    // A backup put into the database in use: that file was never left.
    const backup = path.join(dataDir, 'restore.db');
    await (await Store.open(backup)).close();
    const restored = await db(['copy', `sqlite:${backup}`], dataDir, env);
    assert.equal(restored.code, 0, restored.err);
    assert.equal(copiedOut(backup), null);
    assert.equal(copiedOut(live), null);
    // The move: the data folder's file into the database jukecord is set to use.
    const copied = await db(['copy', `sqlite:${live}`, '--replace'], dataDir, env);
    assert.equal(copied.code, 0, copied.err);
    assert.doesNotMatch(copiedOut(live)?.to ?? '', /:jukecord@|password/);
    assert.match(copiedOut(live)?.to ?? '', where);
  });

  it('keeps a note of a copy made before the address was set once jukecord starts there, and none otherwise', {
    timeout: 240_000,
  }, async () => {
    const { url, dataDir, live } = await ready('copied-first');
    const run = async (env: Record<string, string>) => {
      const jukecord = start(dataDir, await freePort(), env);
      await jukecord.said('the panel and the API are up');
      jukecord.child.kill('SIGTERM');
      await jukecord.exited;
      return jukecord.output();
    };
    const copy = async () => {
      const copied = await db(['copy', 'sqlite:', url, '--replace'], dataDir);
      assert.equal(copied.code, 0, copied.err);
    };
    // A copy kept somewhere, jukecord going on with its own database: nothing to say, then or later.
    await copy();
    assert.equal(copiedOut(live), null);
    assert.doesNotMatch(await run({}), /was copied to another one/);
    await run({ JUKECORD_DATABASE_URL: url });
    assert.equal(copiedOut(live), null);
    // The move by hand: the copy, then a start on its target.
    await copy();
    await run({ JUKECORD_DATABASE_URL: url });
    assert.match(copiedOut(live)?.to ?? '', where);
    // The address gone again: the start says where the data went.
    assert.match(await run({}), /this database's data was copied to another one to be used there/);
    // The file removed, to start afresh: the new database is not "as it was then", in the log or in db status.
    for (const part of ['', '-wal', '-shm']) fs.rmSync(`${live}${part}`, { force: true });
    assert.doesNotMatch(await run({}), /was copied to another one/);
    assert.equal(fs.existsSync(noteOf(live)), false);
    assert.doesNotMatch((await db(['status'], dataDir)).out, /Copied out/);
  });
});

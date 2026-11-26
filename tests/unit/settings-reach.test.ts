/**
 * A change of what the next start connects to, tried before it is saved (src/settings/service.ts, unreachable): a
 * shared cache that does not answer, or new authorities that would leave a server over TLS unverified, are refused in
 * the words of the page's own test, and nothing is saved. Saved, such a change stopped the next start, and under
 * Compose no page was left to mend it with.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { ActionError } from '../../src/app/actions.ts';
import { loadConfig } from '../../src/config.ts';
import { createLogger } from '../../src/log.ts';
import { SETTINGS_FILE, SettingsFile } from '../../src/settings/file.ts';
import { ONE_PROCESS } from '../../src/settings/layers.ts';
import { HostSettings } from '../../src/settings/service.ts';
import { API_PREFIX } from '../../src/web/api.ts';
import { TEST_BUS_URL } from '../support/bus.ts';
import { memoryStore } from '../support/store.ts';
import { haveOpenssl, type TestAuthority, testAuthority, tlsServer } from '../support/tls.ts';
import { asHost, testServer } from '../support/web.ts';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});

// The settings of a jukecord in one process, in a data folder of the test's own, over an environment.
async function settingsWith(env: NodeJS.ProcessEnv = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-reach-'));
  folders.push(dataDir);
  const full = { JUKECORD_DATA_DIR: dataDir, ...env };
  const settings = new HostSettings({
    env: full,
    cwd: dataDir,
    store: await memoryStore(),
    file: new SettingsFile(dataDir),
    rules: ONE_PROCESS,
    started: loadConfig(full, dataDir),
    supervisor: 'none',
    log: createLogger({ level: 'error', sinks: [] }),
    apply: () => {},
  });
  return { settings, dataDir };
}

// The refusal a change gets, or a failure when it was taken.
async function refusal(promise: Promise<unknown>): Promise<ActionError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ActionError) return error;
    throw error;
  }
  assert.fail('the change was taken');
}

describe('a change of what the next start connects to', () => {
  it('refuses a shared cache that does not answer, in the words of its test, and saves nothing', async () => {
    const { settings, dataDir } = await settingsWith();
    // Nothing listens there (the discard port): the next start would have waited a minute for it, then stopped.
    const refused = await refusal(
      settings.change({ JUKECORD_CACHE_URL: 'redis://127.0.0.1:9', JUKECORD_QUEUE_MAX: '50' }),
    );
    assert.equal(refused.code, 'invalid');
    assert.match(refused.message, /^JUKECORD_CACHE_URL: redis:\/\/127\.0\.0\.1:9: /);
    const problems = refused.problems ?? [];
    assert.deepEqual(problems[0]?.names, ['JUKECORD_CACHE_URL']);
    // All or nothing: the queue's limit beside it was not saved either.
    assert.equal(fs.existsSync(path.join(dataDir, SETTINGS_FILE)), false);
    const view = await settings.view();
    assert.equal(view.settings.find((setting) => setting.name === 'JUKECORD_QUEUE_MAX')?.source, 'default');
  });

  it('takes the cache in memory, which has nothing to reach', async () => {
    const { settings } = await settingsWith();
    const { changed } = await settings.change({ JUKECORD_CACHE_URL: 'memory' });
    assert.deepEqual(
      changed.map((entry) => entry.name),
      ['JUKECORD_CACHE_URL'],
    );
  });

  it('takes a shared cache that answers', { skip: !TEST_BUS_URL && 'JUKECORD_TEST_BUS_URL is not set' }, async () => {
    const { settings } = await settingsWith();
    const { changed } = await settings.change({ JUKECORD_CACHE_URL: TEST_BUS_URL ?? '' });
    assert.equal(changed.length, 1);
  });

  it('refuses it through the API as a problem of the setting (400)', async () => {
    const server = await testServer({ hostSettings: {} });
    try {
      const answer = await server.web.app.inject({
        method: 'PATCH',
        url: `${API_PREFIX}/settings`,
        headers: asHost,
        payload: { values: { JUKECORD_CACHE_URL: 'redis://127.0.0.1:9' } },
      });
      assert.equal(answer.statusCode, 400);
      assert.match(answer.json().error.message, /^JUKECORD_CACHE_URL: redis:\/\/127\.0\.0\.1:9: /);
    } finally {
      await server.close();
    }
  });
});

describe('new authorities, tried against what the next start reaches over TLS', {
  skip: !haveOpenssl() && 'openssl is not installed',
}, () => {
  let authority: TestAuthority;
  let other: TestAuthority;
  before(() => {
    authority = testAuthority('jukecord-test-root');
    other = testAuthority('jukecord-test-other');
  });
  after(() => {
    authority.remove();
    other.remove();
  });

  it('refuses authorities that would leave the shared cache over TLS unverified, and saves nothing', async () => {
    // A cache over TLS on a certificate the test's authority signed (nothing speaks Redis behind it: the TLS of a
    // connection is all that is tried before it).
    const front = await tlsServer(authority, (socket) => socket.on('error', () => {}));
    try {
      const { settings, dataDir } = await settingsWith({ JUKECORD_CACHE_URL: `rediss://localhost:${front.port}` });
      // The other authority's certificates in place of any: the cache's certificate leads to none of them.
      const refused = await refusal(settings.importAuthorities(other.ca));
      assert.equal(refused.code, 'invalid');
      assert.match(refused.message, /^JUKECORD_CACHE_URL: rediss:\/\/localhost:\d+: /);
      const problems = refused.problems ?? [];
      assert.deepEqual(problems[0]?.names, ['JUKECORD_CA_FILE']);
      assert.equal(fs.existsSync(path.join(dataDir, SETTINGS_FILE)), false);
    } finally {
      await front.close();
    }
  });

  it('takes authorities that let the shared cache over TLS in', {
    skip: !TEST_BUS_URL && 'JUKECORD_TEST_BUS_URL is not set',
  }, async () => {
    // TLS in front of the test's Valkey, on a certificate the test's authority signed.
    const target = new URL(TEST_BUS_URL ?? '');
    const front = await tlsServer(authority, (socket) => {
      const upstream = net.connect(Number(target.port || 6379), target.hostname);
      socket.pipe(upstream).pipe(socket);
      for (const [one, peer] of [
        [socket, upstream],
        [upstream, socket],
      ] as const) {
        one.on('error', () => peer.destroy());
        one.on('close', () => peer.destroy());
      }
    });
    try {
      const url = `rediss://${target.password ? `:${target.password}@` : ''}localhost:${front.port}`;
      const { settings } = await settingsWith({ JUKECORD_CACHE_URL: url });
      const { changed } = await settings.importAuthorities(authority.ca);
      assert.deepEqual(
        changed.map((entry) => entry.name),
        ['JUKECORD_CA_FILE'],
      );
    } finally {
      await front.close();
    }
  });
});

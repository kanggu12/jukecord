/**
 * The host's settings through the HTTP API and the jukecord command: the host alone may read and change them, a change
 * refused says each problem by its setting, a setting the environment sets cannot be changed, a secret never comes
 * back, a database's address is tried without saving it, and a restart is refused where nothing would start jukecord
 * again.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { InjectOptions } from 'fastify';
import { COMMANDS, settingName } from '../../src/cli/commands.ts';
import { commandWord } from '../../src/reach.ts';
import { API_PREFIX } from '../../src/web/api.ts';
import { CSRF_HEADER, memberKey } from '../../src/web/auth.ts';
import { asHost, sessionFor, type TestServer, testServer } from '../support/web.ts';

const api = (path: string) => `${API_PREFIX}${path}`;
// A made-up Discord token, to look for in every answer (put together: a whole one in the source is what scanners stop).
const TOKEN = ['MTA4ODc2NTQzMjEwOTg3NjU0Mw', 'GaBcDe', 'abcdefghijklmnopqrstuvwxyz0123456789AB'].join('.');

// A request as the host, its answer as JSON.
async function asked(server: TestServer, options: InjectOptions) {
  const response = await server.web.app.inject({ ...options, headers: { ...asHost, ...(options.headers ?? {}) } });
  return { status: response.statusCode, json: response.json() as Record<string, unknown> };
}

describe('the host’s settings in the API', () => {
  it('shows every setting to the host alone', async () => {
    const server = await testServer({ hostSettings: {} });
    try {
      const view = await asked(server, { method: 'GET', url: api('/settings') });
      assert.equal(view.status, 200);
      const settings = view.json.settings as { name: string; source: string }[];
      assert.ok(settings.some((setting) => setting.name === 'JUKECORD_QUEUE_MAX'));
      assert.deepEqual((view.json.restart as { pending: string[] }).pending, []);
      // A Discord login, even one that manages the server, is not the host.
      const alice = await sessionFor(server, '300000000000000001');
      const refused = await server.web.app.inject({
        method: 'GET',
        url: api('/settings'),
        headers: { cookie: alice.cookie },
      });
      assert.equal(refused.statusCode, 403);
      assert.equal(refused.json().error.message, 'this needs the host');
    } finally {
      await server.close();
    }
  });

  it('keeps them from a member at the admin level: the host itself only, its token or its own session', async () => {
    // Every way in set up, so a member's login is let in at all (one through a way that is off is refused before).
    const server = await testServer({ hostSettings: {}, logins: true });
    try {
      // A member whose groups give the admin level may do what the host may elsewhere, but not this.
      const setCookie = await server.auth.startSession({
        kind: 'member',
        memberId: memberKey('oidc', 'made-up-subject-0001'),
        provider: 'oidc',
        level: 'admin',
      });
      const cookie = setCookie.split(';')[0] ?? '';
      const caller = await server.auth.identify({ cookie });
      const headers = { cookie, [CSRF_HEADER]: caller?.csrf ?? '' };
      for (const [method, url, payload] of [
        ['GET', '/settings', undefined],
        ['GET', '/settings/JUKECORD_QUEUE_MAX', undefined],
        ['PATCH', '/settings', { values: { JUKECORD_QUEUE_MAX: '50' } }],
        ['POST', '/settings/test-database', { url: 'sqlite:other.db' }],
        ['POST', '/settings/database-move', { url: 'sqlite:other.db' }],
        ['POST', '/restart', undefined],
      ] as const) {
        const response = await server.web.app.inject({
          method,
          url: api(url),
          headers,
          ...(payload ? { payload } : {}),
        });
        assert.equal(response.statusCode, 403, `${method} ${url}`);
        assert.equal(response.json().error.message, 'only the host itself can see and change jukecord’s settings');
      }
      // Nothing was changed by the refused ones.
      assert.equal((await server.store.hostSettings.all()).length, 0);
      // The host's own session (jukecord open's link) may.
      const host = await server.auth.startSession({ kind: 'host' } as never);
      const hostCookie = host.split(';')[0] ?? '';
      const own = await server.web.app.inject({
        method: 'GET',
        url: api('/settings'),
        headers: { cookie: hostCookie },
      });
      assert.equal(own.statusCode, 200);
    } finally {
      await server.close();
    }
  });

  it('sends no saved secret to a new place: the directory’s password is typed again for a new address', async () => {
    const server = await testServer({
      // An empty variable (Compose's VAR= for an empty line of .env) sets nothing: the page may save the address.
      hostSettings: { env: { JUKECORD_LDAP_URL: '' } },
    });
    try {
      const change = (values: Record<string, string | null>) =>
        asked(server, { method: 'PATCH', url: api('/settings'), payload: { values } });
      const directory = {
        JUKECORD_LDAP_URL: 'ldaps://directory.example.org',
        JUKECORD_LDAP_BASE_DN: 'dc=example,dc=org',
        JUKECORD_LDAP_READ_GROUPS: '*',
        JUKECORD_LDAP_BIND_DN: 'cn=jukecord,dc=example,dc=org',
        JUKECORD_LDAP_BIND_PASSWORD: 'saved-password-made-up',
      };
      assert.equal((await change(directory)).status, 200);
      // Another address, the password not given again: refused, the password and the address named.
      const moved = await change({ JUKECORD_LDAP_URL: 'ldaps://elsewhere.example.org' });
      assert.equal(moved.status, 400);
      const problems = (moved.json.error as { problems: { names: string[] }[] }).problems;
      assert.deepEqual(problems[0]?.names, ['JUKECORD_LDAP_BIND_PASSWORD', 'JUKECORD_LDAP_URL']);
      // The same with another service account, and with other certificates to check the directory against.
      assert.equal((await change({ JUKECORD_LDAP_BIND_DN: 'cn=other,dc=example,dc=org' })).status, 400);
      assert.equal((await change({ JUKECORD_LDAP_CA_FILE: '/etc/ssl/other-ca.pem' })).status, 400);
      // Typed again (or put away): taken.
      assert.equal(
        (
          await change({
            JUKECORD_LDAP_URL: 'ldaps://elsewhere.example.org',
            JUKECORD_LDAP_BIND_PASSWORD: 'typed-again',
          })
        ).status,
        200,
      );
      assert.equal(
        (await change({ JUKECORD_OIDC_ISSUER: null })).status,
        200,
        'a change of another way is not held to this one',
      );
      // The identity provider's client secret likewise: a new issuer needs it typed again.
      const sso = {
        JUKECORD_OIDC_ISSUER: 'https://sso.example.com/realms/home',
        JUKECORD_OIDC_CLIENT_ID: 'jukecord',
        JUKECORD_OIDC_CLIENT_SECRET: 'saved-secret-made-up',
        JUKECORD_OIDC_READ_GROUPS: '*',
      };
      assert.equal((await change(sso)).status, 200);
      assert.equal((await change({ JUKECORD_OIDC_ISSUER: 'https://sso.attacker.example/realms/x' })).status, 400);
      assert.equal((await change({ JUKECORD_OIDC_CLIENT_ID: 'another' })).status, 400);
      // Turned off: the secret goes nowhere, and is put away with the rest (a secret left for a way that is off is the
      // start's own refusal).
      const off = { JUKECORD_OIDC_ISSUER: null, JUKECORD_OIDC_CLIENT_ID: null, JUKECORD_OIDC_READ_GROUPS: null };
      assert.equal((await change(off)).status, 400);
      assert.equal((await change({ ...off, JUKECORD_OIDC_CLIENT_SECRET: null })).status, 200);
    } finally {
      await server.close();
    }
  });

  it('changes settings all or nothing, says each problem by its setting, and puts one back', async () => {
    const server = await testServer({ hostSettings: {} });
    try {
      const refused = await asked(server, {
        method: 'PATCH',
        url: api('/settings'),
        payload: { values: { JUKECORD_QUEUE_MAX: '5', JUKECORD_LOG_LEVEL: 'debug' } },
      });
      assert.equal(refused.status, 400);
      const error = refused.json.error as { code: string; problems: { names: string[]; message: string }[] };
      assert.equal(error.code, 'invalid');
      assert.deepEqual(error.problems, [
        { names: ['JUKECORD_QUEUE_MAX'], message: 'JUKECORD_QUEUE_MAX: 5 is outside 10-100000' },
      ]);
      const taken = await asked(server, {
        method: 'PATCH',
        url: api('/settings'),
        payload: { values: { JUKECORD_QUEUE_MAX: '50', JUKECORD_LOG_LEVEL: 'debug' } },
      });
      assert.equal(taken.status, 200);
      assert.deepEqual(taken.json.changed, [
        { name: 'JUKECORD_QUEUE_MAX', from: '1000', to: '50', applies: 'now' },
        { name: 'JUKECORD_LOG_LEVEL', from: 'info', to: 'debug', applies: 'now' },
      ]);
      // Applied at once, both.
      assert.deepEqual(server.applied, [['JUKECORD_QUEUE_MAX', 'JUKECORD_LOG_LEVEL']]);
      const one = await asked(server, { method: 'GET', url: api('/settings/JUKECORD_QUEUE_MAX') });
      assert.deepEqual([one.json.value, one.json.source, one.json.revision], ['50', 'saved', 1]);
      // A page that read revision 0 cannot write over it.
      const stale = await asked(server, { method: 'DELETE', url: api('/settings/JUKECORD_QUEUE_MAX?revision=0') });
      assert.equal(stale.status, 409);
      const reset = await asked(server, { method: 'DELETE', url: api('/settings/JUKECORD_QUEUE_MAX?revision=1') });
      assert.equal(reset.status, 200);
      const again = await asked(server, { method: 'GET', url: api('/settings/JUKECORD_QUEUE_MAX') });
      assert.deepEqual([again.json.value, again.json.source], ['1000', 'default']);
      // No such setting.
      assert.equal((await asked(server, { method: 'GET', url: api('/settings/JUKECORD_NO_SUCH') })).status, 404);
    } finally {
      await server.close();
    }
  });

  it('refuses a setting the environment sets, naming its variable', async () => {
    const server = await testServer({ hostSettings: { env: { JUKECORD_LOG_LEVEL: 'warn' } } });
    try {
      const refused = await asked(server, {
        method: 'PATCH',
        url: api('/settings'),
        payload: { values: { JUKECORD_LOG_LEVEL: 'debug' } },
      });
      assert.equal(refused.status, 409);
      assert.equal(
        (refused.json.error as { message: string }).message,
        'JUKECORD_LOG_LEVEL is set in the environment jukecord starts with; change it there, then start jukecord again',
      );
    } finally {
      await server.close();
    }
  });

  it("sends a value saved under the environment's, which the page shows and takes away", async () => {
    const server = await testServer({ hostSettings: { env: { JUKECORD_LOG_LEVEL: 'debug' } } });
    try {
      // Saved before the environment set it: in use again once the environment no longer sets it.
      await server.store.hostSettings.write([{ name: 'JUKECORD_LOG_LEVEL', value: 'warn' }]);
      const all = await asked(server, { method: 'GET', url: api('/settings') });
      const one = await asked(server, { method: 'GET', url: api('/settings/JUKECORD_LOG_LEVEL') });
      const listed = (name: string) =>
        (all.json.settings as { name: string; savedUnder?: unknown }[]).find((setting) => setting.name === name);
      // Through the answers' schema, which sends only the fields it names: the list's and the one setting's alike.
      assert.deepEqual(listed('JUKECORD_LOG_LEVEL')?.savedUnder, { value: 'warn' });
      assert.deepEqual(one.json.savedUnder, { value: 'warn' });
      // Nothing under a setting the environment does not set: null, said as such.
      assert.equal(listed('JUKECORD_QUEUE_MAX')?.savedUnder, null);
    } finally {
      await server.close();
    }
  });

  it('refuses a change and a reset of the database’s address, and says where the move is', async () => {
    const server = await testServer({ hostSettings: {} });
    try {
      // The address another database's file would have: saved, the restart came up on an empty database.
      const changed = await asked(server, {
        method: 'PATCH',
        url: api('/settings'),
        payload: { values: { JUKECORD_DATABASE_URL: 'sqlite:/srv/other.db' } },
      });
      const reset = await asked(server, { method: 'DELETE', url: api('/settings/JUKECORD_DATABASE_URL') });
      for (const refused of [changed, reset]) {
        assert.equal(refused.status, 409);
        const message = (refused.json.error as { message: string }).message;
        assert.match(message, /jukecord settings move-database <address>/);
        assert.match(message, /POST \/api\/v1\/settings\/database-move/);
      }
      // Nothing saved.
      const view = await asked(server, { method: 'GET', url: api('/settings/JUKECORD_DATABASE_URL') });
      assert.equal(view.json.source, 'default');
    } finally {
      await server.close();
    }
  });

  it('puts back the others of a reset of several names, and says the one it left out and why', async () => {
    const server = await testServer({ hostSettings: {} });
    try {
      // A level saved from the page, to put back beside the database's address, which no reset may take away.
      const saved = await asked(server, {
        method: 'PATCH',
        url: api('/settings'),
        payload: { values: { JUKECORD_LOG_LEVEL: 'warn' } },
      });
      assert.equal(saved.status, 200);
      const reset = await asked(server, {
        method: 'PATCH',
        url: api('/settings'),
        payload: { values: { JUKECORD_DATABASE_URL: null, JUKECORD_LOG_LEVEL: null } },
      });
      // The level put back; the address left out, with why, where the whole reset was refused for it.
      assert.equal(reset.status, 200);
      assert.deepEqual(
        (reset.json.changed as { name: string }[]).map((entry) => entry.name),
        ['JUKECORD_LOG_LEVEL'],
      );
      const refused = reset.json.refused as { name: string; message: string }[];
      assert.deepEqual(
        refused.map((entry) => entry.name),
        ['JUKECORD_DATABASE_URL'],
      );
      assert.match(refused[0]?.message ?? '', /^JUKECORD_DATABASE_URL changes by moving the database/);
      const level = await asked(server, { method: 'GET', url: api('/settings/JUKECORD_LOG_LEVEL') });
      assert.equal(level.json.source, 'default');
      // A reset of names none of which may be put back is refused as the first alone, and a change with a value in it
      // stays all or nothing.
      for (const values of [
        { JUKECORD_DATABASE_URL: null, JUKECORD_DATA_DIR: null },
        { JUKECORD_DATABASE_URL: null, JUKECORD_LOG_LEVEL: 'debug' },
      ]) {
        const whole = await asked(server, { method: 'PATCH', url: api('/settings'), payload: { values } });
        assert.equal(whole.status, 409, JSON.stringify(values));
        assert.match((whole.json.error as { message: string }).message, /^JUKECORD_DATABASE_URL changes by moving/);
      }
      // A reset that leaves nothing out says nothing of it.
      const plain = await asked(server, {
        method: 'PATCH',
        url: api('/settings'),
        payload: { values: { JUKECORD_LOG_LEVEL: null, JUKECORD_QUEUE_MAX: null } },
      });
      assert.equal(plain.status, 200);
      assert.equal(plain.json.refused, undefined);
    } finally {
      await server.close();
    }
  });

  it('says where Docker Compose publishes jukecord, and nothing where nothing publishes it', async () => {
    // As compose.yaml passes them in: the address and the port of the machine Compose publishes the panel on.
    const env = { JUKECORD_BIND: '127.0.0.1', JUKECORD_PUBLISHED_PORT: '47310' };
    const composed = await testServer({ hostSettings: { supervisor: 'docker', env } });
    // The same variables carried over in a .env of the release's programs, which publish nothing.
    const launched = await testServer({ hostSettings: { supervisor: 'launcher', env } });
    try {
      const view = await asked(composed, { method: 'GET', url: api('/settings') });
      assert.deepEqual(view.json.published, { address: '127.0.0.1', port: 47310 });
      assert.equal((await asked(launched, { method: 'GET', url: api('/settings') })).json.published, null);
    } finally {
      await composed.close();
      await launched.close();
    }
  });

  it('never sends a secret back: only whether it is set', async () => {
    const server = await testServer({ hostSettings: {} });
    try {
      const changed = await asked(server, {
        method: 'PATCH',
        url: api('/settings'),
        payload: { values: { JUKECORD_DISCORD_TOKEN: TOKEN } },
      });
      const one = await asked(server, { method: 'GET', url: api('/settings/JUKECORD_DISCORD_TOKEN') });
      const all = await asked(server, { method: 'GET', url: api('/settings') });
      for (const answer of [changed, one, all]) assert.ok(!JSON.stringify(answer.json).includes(TOKEN));
      assert.deepEqual([one.json.value, one.json.set, one.json.pending], [null, true, true]);
      // Nor in the log.
      assert.ok(!JSON.stringify(server.logs.records).includes(TOKEN));
    } finally {
      await server.close();
    }
  });

  it('tries an address for the shared cache or the bus without saving it, each failure in one sentence', async () => {
    const server = await testServer({ hostSettings: {} });
    try {
      const test = async (use: 'cache' | 'bus', url: string) =>
        (await asked(server, { method: 'POST', url: api(`/settings/test-${use}`), payload: { url } })).json;
      // The cache in memory: nothing to reach. The bus has no memory to be in.
      assert.deepEqual(await test('cache', 'memory'), {
        ok: true,
        where: 'memory',
        server: null,
        roundTripMs: null,
        problem: null,
      });
      assert.equal((await test('bus', 'memory')).problem, 'that is not an address (example: redis://valkey:6379)');
      // Not a Redis address: the start's own rule, in its words.
      const web = await test('bus', 'https://valkey.example.org');
      assert.equal(
        web.problem,
        'a Redis or Valkey address starts with redis://, rediss:// (TLS), valkey:// or valkeys:// (TLS), and names a host',
      );
      // A server that is not there: the client's own words after the address, never its password, at once (tried once).
      const started = Date.now();
      const away = await test('cache', 'redis://:password-made-up@nowhere.invalid:6379');
      assert.equal(away.ok, false);
      assert.equal(away.where, 'redis://nowhere.invalid:6379');
      // A resolver says no such name (ENOTFOUND); a machine with none to ask, that it cannot ask now (EAI_AGAIN).
      assert.match(String(away.problem), /^redis:\/\/nowhere\.invalid:6379: .*(ENOTFOUND|EAI_AGAIN)/);
      assert.ok(!JSON.stringify(away).includes('password-made-up'));
      assert.ok(Date.now() - started < 4000, 'tried again instead of saying the first failure');
    } finally {
      await server.close();
    }
  });

  it('tries a database’s address without saving it, and says plainly what it found', async () => {
    const server = await testServer({ hostSettings: {} });
    try {
      // A SQLite file not there yet: the move would make it.
      const file = await asked(server, {
        method: 'POST',
        url: api('/settings/test-database'),
        payload: { url: 'sqlite:other.db' },
      });
      assert.deepEqual([file.json.ok, file.json.newFile, file.json.kind], [true, true, 'sqlite']);
      assert.equal(fs.existsSync(path.join(server.dataDir, 'other.db')), false, 'the test made the file');
      // An address that is none: the setting's own problem.
      const wrong = await asked(server, {
        method: 'POST',
        url: api('/settings/test-database'),
        payload: { url: 'redis://cache.example' },
      });
      assert.equal(wrong.status, 400);
      assert.match((wrong.json.error as { message: string }).message, /^JUKECORD_DATABASE_URL starts with redis:\/\//);
      // A server that does not answer: why, in one sentence, never the password.
      const away = await asked(server, {
        method: 'POST',
        url: api('/settings/test-database'),
        payload: { url: 'postgres://jukecord:pass-made-up@127.0.0.1:9/jukecord?connect_timeout=1' },
      });
      assert.equal(away.status, 200);
      assert.equal(away.json.ok, false);
      assert.match(String(away.json.problem), /PostgreSQL \(127\.0\.0\.1:9, database jukecord, without TLS\)/);
      assert.ok(!JSON.stringify(away.json).includes('pass-made-up'));
    } finally {
      await server.close();
    }
  });

  it('refuses a restart where nothing would start jukecord again, and asks for one where something would', async () => {
    const alone = await testServer({ hostSettings: { supervisor: 'none' } });
    try {
      const refused = await asked(alone, { method: 'POST', url: api('/restart') });
      assert.equal(refused.status, 409);
      assert.match((refused.json.error as { message: string }).message, /^nothing would start jukecord again here/);
    } finally {
      await alone.close();
    }
    let restarted = 0;
    const docker = await testServer({ hostSettings: { supervisor: 'docker', restart: () => restarted++ } });
    try {
      const asking = await asked(docker, { method: 'POST', url: api('/restart') });
      assert.deepEqual([asking.status, asking.json], [200, { supervisor: 'docker', restarts: true }]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(restarted, 1);
    } finally {
      await docker.close();
    }
  });

  it('has no move until one is started, and no switch without a finished copy', async () => {
    const server = await testServer({ hostSettings: { supervisor: 'docker', restart: () => {} } });
    try {
      const status = await asked(server, { method: 'GET', url: api('/settings/database-move') });
      assert.deepEqual(status.json, { state: null, lastFailure: null });
      const switching = await asked(server, { method: 'POST', url: api('/settings/database-move/switch') });
      assert.equal(switching.status, 409);
      // Moving onto the database in use is refused before anything is copied.
      const same = await asked(server, {
        method: 'POST',
        url: api('/settings/database-move'),
        payload: { url: 'sqlite:' },
      });
      assert.equal(same.status, 400);
    } finally {
      await server.close();
    }
  });

  it('says whether a cancel stopped a move, and the command line says which', async () => {
    const server = await testServer({ hostSettings: { supervisor: 'docker', restart: () => {} } });
    try {
      // Nothing under way: nothing stopped, which the answer says (the command line said "was stopped" all the same).
      const none = await asked(server, { method: 'DELETE', url: api('/settings/database-move') });
      assert.deepEqual([none.status, none.json], [200, { ok: true, stopped: false }]);
      assert.equal(COMMANDS['database-move-cancel'].show(none.json), 'There was no database move to stop');
      // A move into a file of the data folder, then stopped.
      const started = await asked(server, {
        method: 'POST',
        url: api('/settings/database-move'),
        payload: { url: 'sqlite:moved.db' },
      });
      assert.equal(started.status, 200);
      const stopped = await asked(server, { method: 'DELETE', url: api('/settings/database-move') });
      assert.deepEqual([stopped.status, stopped.json], [200, { ok: true, stopped: true }]);
      assert.equal(COMMANDS['database-move-cancel'].show(stopped.json), 'The database move was stopped');
      // The log says a move was cancelled for the one that was, not for the cancel of none.
      const said = server.logs.records.filter((record) => record.msg === 'the database move was cancelled');
      assert.equal(said.length, 1);
    } finally {
      await server.close();
    }
  });

  it('refuses the settings where jukecord keeps none (a server made without them)', async () => {
    const server = await testServer();
    try {
      const refused = await asked(server, { method: 'GET', url: api('/settings') });
      assert.equal(refused.status, 503);
    } finally {
      await server.close();
    }
  });
});

describe('the host’s settings in the jukecord command', () => {
  it('takes a setting’s name with or without its prefix, in any case, with dashes', () => {
    assert.equal(settingName('JUKECORD_LOG_LEVEL'), 'JUKECORD_LOG_LEVEL');
    assert.equal(settingName('log-level'), 'JUKECORD_LOG_LEVEL');
    assert.equal(settingName('queue_max'), 'JUKECORD_QUEUE_MAX');
    assert.throws(() => settingName('no such!'), /is not a setting's name/);
    assert.throws(() => settingName(undefined), /say which setting/);
  });

  it('builds each request from the words typed', async () => {
    const words = (args: string[], flags: [string, string | true][] = []) => ({ args, flags: new Map(flags) });
    const lookups = {} as never;
    assert.deepEqual(
      await COMMANDS['host-settings-change'].request(words(['log-level', 'debug', 'QUEUE_MAX', '50']), lookups),
      { body: { values: { JUKECORD_LOG_LEVEL: 'debug', JUKECORD_QUEUE_MAX: '50' } } },
    );
    assert.throws(
      () => COMMANDS['host-settings-change'].request(words(['log-level']), lookups),
      /each setting and its value/,
    );
    assert.deepEqual(await COMMANDS['host-setting-reset'].request(words(['prefetch']), lookups), {
      params: { name: 'JUKECORD_PREFETCH' },
    });
    assert.deepEqual(
      await COMMANDS['database-move'].request(words(['postgres://u@db/j'], [['replace', true]]), lookups),
      { body: { url: 'postgres://u@db/j', replace: true } },
    );
  });

  it('says sizes and durations in their units: a change, a value, and the one in use until a restart', () => {
    // The API carries what jukecord holds (bytes, milliseconds) and what was written ("5m", "300" seconds).
    const cache = { name: 'JUKECORD_CACHE_MAX', kind: 'size', off: null, applies: 'now' };
    const idle = { name: 'JUKECORD_VOICE_IDLE', kind: 'duration', off: '0', applies: 'now' };
    const timeout = { name: 'JUKECORD_FETCH_TIMEOUT', kind: 'duration', off: null, applies: 'restart' };
    const view = {
      groups: [{ id: 'media', label: { en: 'Playback' } }],
      settings: [
        { ...cache, group: 'media', value: '3GiB', source: 'saved', pending: false, running: null },
        { ...idle, group: 'media', value: '0', source: 'saved', pending: false, running: null },
        { ...timeout, group: 'media', value: '300', source: 'saved', pending: true, running: '60000' },
      ].map((setting) => ({ ...setting, secret: false, set: true, shown: null, variable: null, refused: null })),
      restart: { pending: ['JUKECORD_FETCH_TIMEOUT'], supervisor: 'docker', refusal: null },
    };
    assert.equal(
      COMMANDS['host-settings-change'].show({
        changed: [
          { name: 'JUKECORD_CACHE_MAX', from: '2147483648', to: '3221225472', applies: 'now' },
          { name: 'JUKECORD_VOICE_IDLE', from: '300000', to: '0', applies: 'now' },
          { name: 'JUKECORD_FETCH_TIMEOUT', from: '60000', to: '300000', applies: 'restart' },
        ],
        view,
      }),
      [
        'JUKECORD_CACHE_MAX: 2 GiB -> 3 GiB, applied',
        'JUKECORD_VOICE_IDLE: 5 min -> off, applied',
        'JUKECORD_FETCH_TIMEOUT: 1 min -> 5 min, after a restart',
        '',
        // The command as its host types it (here a checkout's: node src/cli/main.ts).
        `Waiting for a restart: JUKECORD_FETCH_TIMEOUT (${commandWord()} restart)`,
      ].join('\n'),
    );
    // Under the title and its group's name.
    assert.deepEqual(COMMANDS['host-settings'].show(view).split('\n').slice(3, 6), [
      '  JUKECORD_CACHE_MAX      3 GiB  [saved]',
      '  JUKECORD_VOICE_IDLE     off  [saved]',
      '  JUKECORD_FETCH_TIMEOUT  5 min  [saved, after a restart (now 1 min)]',
    ]);
  });

  it('says a change that leaves the value in use as it was so, and a yes or no in its own words', () => {
    // A setting as the view after the change has it: its kind, its words and where its value is from now.
    const setting = (name: string, fields: Record<string, unknown>) => ({
      name,
      group: 'media',
      secret: false,
      set: true,
      shown: null,
      variable: null,
      pending: false,
      running: null,
      refused: null,
      defaultNote: null,
      off: null,
      words: null,
      ...fields,
    });
    const view = {
      groups: [{ id: 'media', label: { en: 'Playback' } }],
      settings: [
        setting('JUKECORD_LYRICS', { kind: 'boolean', words: ['on', 'off'], value: 'on', source: 'saved' }),
        setting('JUKECORD_BACKUP_AT', { kind: 'time', off: 'off', value: 'off', source: 'saved' }),
        setting('JUKECORD_ALLOW_PRIVATE_ADDRESSES', {
          kind: 'boolean',
          words: ['true', 'false'],
          value: 'true',
          source: 'saved',
        }),
        setting('JUKECORD_LOG_LEVEL', { kind: 'choice', value: 'info', source: 'default' }),
        // Saved, and waiting for a restart to be used, as a new secret does.
        setting('JUKECORD_SPOTIFY_CLIENT_SECRET', {
          kind: 'secret',
          secret: true,
          value: null,
          source: 'saved',
          pending: true,
        }),
      ],
      restart: { pending: [], supervisor: 'docker', refusal: null },
    };
    assert.equal(
      COMMANDS['host-settings-change'].show({
        changed: [
          // Saved as it already was in use: "false -> false, applied" and "JUKECORD_BACKUP_AT, applied" said a change.
          { name: 'JUKECORD_LYRICS', from: 'true', to: 'true', applies: 'now' },
          { name: 'JUKECORD_BACKUP_AT', from: null, to: null, applies: 'now' },
          // A change of a yes or no, in the setting's own words.
          { name: 'JUKECORD_ALLOW_PRIVATE_ADDRESSES', from: 'false', to: 'true', applies: 'now' },
          // Put back to a default the same as the value saved.
          { name: 'JUKECORD_LOG_LEVEL', from: 'info', to: 'info', applies: 'now' },
          // A secret: whether it is set, never its value.
          { name: 'JUKECORD_SPOTIFY_CLIENT_SECRET', from: null, to: null, applies: 'restart' },
        ],
        view,
      }),
      [
        'JUKECORD_LYRICS: on [saved]; in use as before',
        'JUKECORD_BACKUP_AT: off [saved]; in use as before',
        'JUKECORD_ALLOW_PRIVATE_ADDRESSES: false -> true, applied',
        'JUKECORD_LOG_LEVEL: info [default]; in use as before',
        'JUKECORD_SPOTIFY_CLIENT_SECRET: set, after a restart',
      ].join('\n'),
    );
    // A time turned off: "off", not "(none)"; lyrics turned on in their words, not "false -> true".
    assert.equal(
      COMMANDS['host-settings-change'].show({
        changed: [
          { name: 'JUKECORD_BACKUP_AT', from: '04:30', to: null, applies: 'now' },
          { name: 'JUKECORD_LYRICS', from: 'false', to: 'true', applies: 'now' },
        ],
        view,
      }),
      'JUKECORD_BACKUP_AT: 04:30 -> off, applied\nJUKECORD_LYRICS: off -> on, applied',
    );
  });

  it('says a reset under the environment’s value as the saved one removed, and a secret with nothing waiting as such', () => {
    const setting = (name: string, fields: Record<string, unknown>) => ({
      name,
      group: 'server',
      secret: false,
      set: true,
      shown: null,
      variable: null,
      pending: false,
      running: null,
      refused: null,
      defaultNote: null,
      off: null,
      words: null,
      ...fields,
    });
    const view = {
      groups: [{ id: 'server', label: { en: 'Server' } }],
      settings: [
        // The environment's value, in use before the reset and after it; a value saved under it was taken away.
        setting('JUKECORD_LOG_LEVEL', {
          kind: 'choice',
          value: 'debug',
          source: 'environment',
          variable: 'JUKECORD_LOG_LEVEL',
        }),
        // SSO saved and put back before any restart: nothing of it waits.
        setting('JUKECORD_OIDC_ISSUER', { kind: 'url', value: null, source: 'default' }),
        setting('JUKECORD_OIDC_CLIENT_SECRET', {
          kind: 'secret',
          secret: true,
          set: false,
          value: null,
          source: 'default',
        }),
      ],
      restart: { pending: [], supervisor: 'docker', refusal: null },
    };
    const reset = COMMANDS['host-setting-reset'];
    const words = { args: ['log-level'], flags: new Map<string, string | true>() };
    // It said "JUKECORD_LOG_LEVEL: debug [environment (JUKECORD_LOG_LEVEL)]; in use as before": the name twice, and no
    // word of the saved value it removed.
    assert.equal(
      reset.show(
        { changed: [{ name: 'JUKECORD_LOG_LEVEL', from: 'debug', to: 'debug', applies: 'now' }], view },
        words,
      ),
      'JUKECORD_LOG_LEVEL: the value saved here is removed; debug [environment] stays in use',
    );
    // The secret said "not set, after a restart" beside the others' "nothing waits for a restart".
    assert.equal(
      reset.show(
        {
          changed: [
            { name: 'JUKECORD_OIDC_ISSUER', from: 'https://idp.example.invalid', to: null, applies: 'restart' },
            { name: 'JUKECORD_OIDC_CLIENT_SECRET', from: null, to: null, applies: 'restart' },
          ],
          view,
        },
        { args: ['oidc-issuer', 'oidc-client-secret'], flags: new Map<string, string | true>() },
      ),
      [
        'JUKECORD_OIDC_ISSUER: back to (none), as in use; nothing waits for a restart',
        'JUKECORD_OIDC_CLIENT_SECRET: not set, as in use; nothing waits for a restart',
      ].join('\n'),
    );
  });

  it('puts several settings back in one go, checked together, and one alone as before', async () => {
    const words = (args: string[]) => ({ args, flags: new Map<string, string | true>() });
    const reset = COMMANDS['host-setting-reset'];
    // One: its own operation, as before.
    assert.equal(reset.operation?.(words(['log-level'])) ?? 'host-setting-reset', 'host-setting-reset');
    assert.deepEqual(await reset.request(words(['log-level']), {} as never), {
      params: { name: 'JUKECORD_LOG_LEVEL' },
    });
    // Several (SSO taken off): one change of them all to their defaults, which their rules check together. Each alone
    // was refused by the others', and the names after the first were left out unsaid.
    assert.equal(reset.operation?.(words(['oidc-issuer', 'oidc-client-id'])), 'host-settings-change');
    assert.deepEqual(await reset.request(words(['oidc-issuer', 'oidc-client-id']), {} as never), {
      body: { values: { JUKECORD_OIDC_ISSUER: null, JUKECORD_OIDC_CLIENT_ID: null } },
    });
    assert.match(reset.usage, /<name> \[<name> \.\.\.\]/);
  });

  it('says a change that waited for a restart, put back, waits no more', () => {
    const view = {
      groups: [{ id: 'server', label: { en: 'Server and network' } }],
      settings: [
        {
          name: 'JUKECORD_PORT',
          group: 'server',
          kind: 'integer',
          value: '8795',
          secret: false,
          set: true,
          shown: null,
          source: 'default',
          variable: null,
          applies: 'restart',
          // Nothing waits any more: the value saved for the next start is gone.
          pending: false,
          running: null,
          refused: null,
          defaultNote: null,
          off: null,
          words: null,
        },
      ],
      restart: { pending: [], supervisor: 'docker', refusal: null },
    };
    // "8796 -> 8795, after a restart" said something waited.
    assert.equal(
      COMMANDS['host-setting-reset'].show({
        changed: [{ name: 'JUKECORD_PORT', from: '8796', to: '8795', applies: 'restart' }],
        view,
      }),
      'JUKECORD_PORT: back to 8795, as in use; nothing waits for a restart',
    );
  });

  it('lists the settings by group, a secret as set, what waits for a restart at the end', () => {
    const shown = COMMANDS['host-settings'].show({
      groups: [
        { id: 'server', label: { en: 'Server and network' } },
        { id: 'discord', label: { en: 'Discord' } },
      ],
      settings: [
        {
          name: 'JUKECORD_PORT',
          group: 'server',
          value: '8796',
          secret: false,
          source: 'saved',
          variable: null,
          pending: true,
          running: '8795',
          refused: null,
          defaultNote: null,
        },
        {
          name: 'JUKECORD_DISCORD_TOKEN',
          group: 'discord',
          value: null,
          set: true,
          shown: null,
          secret: true,
          source: 'environment',
          variable: 'JUKECORD_DISCORD_TOKEN_FILE',
          pending: false,
          running: null,
          refused: null,
          defaultNote: null,
        },
      ],
      restart: { pending: ['JUKECORD_PORT'], supervisor: 'docker', refusal: null },
    });
    assert.equal(
      shown,
      [
        "jukecord's own settings",
        '',
        'Server and network',
        '  JUKECORD_PORT           8796  [saved, after a restart (now 8795)]',
        '',
        'Discord',
        '  JUKECORD_DISCORD_TOKEN  set  [environment (JUKECORD_DISCORD_TOKEN_FILE)]',
        '',
        `Waiting for a restart: JUKECORD_PORT (${commandWord()} restart)`,
      ].join('\n'),
    );
  });

  it("says in a split which values are this edge's own and which the core's", () => {
    const setting = (name: string, value: string, source: string, variable: string | null, service: string) => ({
      name,
      group: 'server',
      value,
      secret: false,
      source,
      variable,
      pending: false,
      running: null,
      refused: null,
      defaultNote: null,
      service,
    });
    const shown = COMMANDS['host-settings'].show({
      groups: [{ id: 'server', label: { en: 'Server and network' } }],
      settings: [
        setting('JUKECORD_PUBLISHED_PORT', '28797', 'environment', 'JUKECORD_PUBLISHED_PORT', 'edge'),
        setting('JUKECORD_HOST', '127.0.0.1', 'default', null, 'edge'),
        setting('JUKECORD_PORT', '8795', 'environment', 'JUKECORD_PORT', 'core'),
      ],
      restart: { pending: [], supervisor: 'docker', refusal: null },
      edge: 'edge-1a2b3c4d5e6f',
    });
    assert.equal(
      shown,
      [
        "jukecord's own settings",
        '',
        'Server and network',
        "  JUKECORD_PUBLISHED_PORT  28797  [this edge's environment (JUKECORD_PUBLISHED_PORT)]",
        "  JUKECORD_HOST            127.0.0.1  [default (this edge's own)]",
        "  JUKECORD_PORT            8795  [the core's environment (JUKECORD_PORT)]",
        '',
        `This edge: edge-1a2b3c4d5e6f (each edge reads the settings marked "this edge's" from its own environment)`,
      ].join('\n'),
    );
  });

  it("says in a split's doctor whose each check and setting is", () => {
    const shown = COMMANDS.doctor.show({
      checks: [
        { name: 'data directory', status: 'ok', detail: '/data, 253 GiB free', service: 'core' },
        { name: 'data directory', status: 'warn', detail: '/data, 60 MiB free', service: 'edge' },
      ],
      settings: { 'cache limit': '2 GiB', 'sso (oidc)': 'off' },
      edge: { name: 'edge-1a2b3c4d5e6f', settings: { listen: '0.0.0.0:8795', 'sso (oidc)': 'off' } },
    });
    assert.equal(
      shown,
      [
        'ok    data directory (the core): /data, 253 GiB free',
        'warn  data directory (this edge): /data, 60 MiB free',
        '',
        "The core's settings:",
        '  cache limit: 2 GiB',
        '',
        "This edge's settings (edge-1a2b3c4d5e6f):",
        '  listen: 0.0.0.0:8795',
        '  sso (oidc): off',
      ].join('\n'),
    );
  });

  it("says an edge's doctor without its core: the core down, and its settings not known", () => {
    const shown = COMMANDS.doctor.show({
      checks: [
        {
          name: 'core',
          status: 'fail',
          detail: 'jukecord is starting or restarting; try again in a moment',
          service: 'core',
        },
        { name: 'database', status: 'ok', detail: 'PostgreSQL 18.1, schema 11', service: 'edge' },
      ],
      settings: {},
      edge: { name: 'edge-1a2b3c4d5e6f', settings: { listen: '0.0.0.0:8795' } },
    });
    assert.equal(
      shown,
      [
        // Not "core (the core)", and not an empty list of the core's settings under their heading.
        'FAIL  core: jukecord is starting or restarting; try again in a moment',
        'ok    database (this edge): PostgreSQL 18.1, schema 11',
        '',
        "The core's settings: not known while it does not answer",
        '',
        "This edge's settings (edge-1a2b3c4d5e6f):",
        '  listen: 0.0.0.0:8795',
      ].join('\n'),
    );
  });
});

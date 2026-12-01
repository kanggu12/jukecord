import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { LdapLogin } from '../../src/auth/ldap.ts';
import { OidcLogin } from '../../src/auth/oidc.ts';
import { MemoryCache } from '../../src/cache/memory.ts';
import { createLogger } from '../../src/log.ts';
import { MetricsRegistry } from '../../src/metrics/registry.ts';
import {
  Auth,
  addressFailures,
  addressKey,
  cookie,
  ensureHostToken,
  hashSecret,
  LoginLimiter,
  memberKey,
  nameFailures,
  parseCookies,
  SESSION_COOKIE,
  safeNext,
} from '../../src/web/auth.ts';
import { memoryStore } from '../support/store.ts';
import { ALICE, HOST_TOKEN } from '../support/web.ts';

const log = createLogger({ level: 'error', sinks: [] });

// Logging in with Discord, set up as a host sets it up (the tests never reach Discord).
const OAUTH = {
  clientId: '108876543210987654',
  clientSecret: 'oauth-secret',
  redirectUri: 'http://localhost:8795/auth/callback',
  api: 'https://discord.test/api',
  authorize: 'https://discord.test/oauth2/authorize',
};

// The ways in through the host's provider and directory, as objects only: no test here logs in through them.
const ways = (cache: MemoryCache) => ({
  oidc: new OidcLogin({
    settings: {
      issuer: 'https://sso.example.test/realms/home',
      clientId: 'jukecord',
      clientSecret: 'secret',
      scopes: ['openid'],
      groupsClaim: 'groups',
      groups: { admin: [], control: [], read: ['*'] },
      label: null,
      discordClaim: null,
    },
    redirectUri: 'http://localhost:8795/auth/sso/callback',
    afterLogout: 'http://localhost:8795/login',
    cache,
    log,
  }),
  ldap: new LdapLogin({
    settings: {
      url: 'ldap://ldap.example.test',
      startTls: false,
      ca: null,
      bindDn: null,
      bindPassword: null,
      baseDn: 'dc=example,dc=org',
      userFilter: '(uid={username})',
      groupFilter: null,
      groupBaseDn: null,
      nestedGroups: false,
      groups: { admin: [], control: [], read: ['*'] },
      timeoutMs: 5000,
      label: null,
    },
    log,
  }),
});

async function setup(
  options: { fetch?: typeof fetch; now?: () => number; oidc?: boolean; ldap?: boolean; discord?: boolean } = {},
) {
  let now = Date.UTC(2026, 10, 11);
  const clock = options.now ?? (() => now);
  const store = await memoryStore(clock);
  // The cache on the same clock, so the ten minutes of a login link pass when the test says.
  const cache = new MemoryCache({ now: clock });
  // Another jukecord on the same database, with these ways in set up (all of them unless a test says).
  const make = (on: { oidc?: boolean; ldap?: boolean; discord?: boolean } = {}) =>
    new Auth({
      store,
      hostToken: HOST_TOKEN,
      secureCookies: false,
      cache,
      log,
      now: clock,
      oauth: on.discord === false ? null : OAUTH,
      ...(on.oidc ? { oidc: ways(cache).oidc } : {}),
      ...(on.ldap ? { ldap: ways(cache).ldap } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  const auth = make(options);
  return { store, cache, auth, make, advance: (ms: number) => (now += ms) };
}

describe('cookies', () => {
  it('reads a Cookie header and writes httpOnly SameSite cookies', () => {
    assert.deepEqual(
      [...parseCookies('a=1; jukecord_session=x%20y; broken; b=%E0%A4%A')],
      [
        ['a', '1'],
        ['jukecord_session', 'x y'],
      ],
    );
    assert.equal(
      cookie('n', 'v', { maxAgeSeconds: 60, secure: true }),
      'n=v; Path=/; HttpOnly; SameSite=Lax; Max-Age=60; Secure',
    );
  });
});

describe('ensureHostToken', () => {
  it('makes the host token once, readable by its owner only, and keeps it across starts', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-host-'));
    try {
      const first = ensureHostToken(dir);
      assert.match(first, /^jkc_[A-Za-z0-9_-]{43}$/);
      // Windows keeps no such bits (a file's mode there says only whether it is read-only); there the data folder in
      // the user's own profile is what keeps other users out.
      if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'host-token')).mode & 0o777, 0o600);
      assert.equal(ensureHostToken(dir), first);
      // A damaged file is replaced rather than trusted.
      fs.writeFileSync(path.join(dir, 'host-token'), 'garbage');
      assert.notEqual(ensureHostToken(dir), first);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Auth tokens', () => {
  it('knows the host token, stores other tokens as hashes, and narrows what each may do', async () => {
    const { store, auth } = await setup();
    const host = await auth.identify({ authorization: `Bearer ${HOST_TOKEN}` });
    assert.deepEqual([host?.principal.kind, host?.scope, host?.via], ['host', 'admin', 'token']);
    assert.ok(host);
    const made = await auth.createToken(host, 'script', 'read');
    // Only the hash is in the database.
    const row = await store.sql.get('SELECT hash FROM api_tokens');
    assert.equal(row?.hash, hashSecret(made.token));
    assert.ok(!JSON.stringify(await store.sql.all('SELECT * FROM api_tokens')).includes(made.token));
    const reader = await auth.identify({ authorization: `Bearer ${made.token}` });
    assert.equal(reader?.scope, 'read');
    // A read token cannot make a wider one.
    assert.ok(reader);
    await assert.rejects(() => auth.createToken(reader, 'wider', 'admin'), /cannot make/);
    assert.equal(await auth.identify({ authorization: 'Bearer jkc_not-a-real-token' }), null);
    assert.equal(await auth.identify({ authorization: 'Basic abc' }), null);
  });

  it("lets a user list and revoke only their own tokens, and the host anyone's", async () => {
    const { auth } = await setup();
    const host = await auth.identify({ authorization: `Bearer ${HOST_TOKEN}` });
    assert.ok(host);
    const alice = { ...host, principal: { kind: 'user' as const, userId: ALICE } };
    const hosts = await auth.createToken(host, 'host script', 'admin');
    const alices = await auth.createToken(alice, 'my phone', 'control');
    assert.deepEqual(
      (await auth.listTokens(alice)).map((token) => token.name),
      ['my phone'],
    );
    assert.equal((await auth.listTokens(host)).length, 2);
    assert.equal(await auth.revokeToken(alice, hosts.info.id), false);
    assert.equal(await auth.revokeToken(alice, alices.info.id), true);
    assert.equal(await auth.identify({ authorization: `Bearer ${alices.token}` }), null);
    assert.equal(await auth.revokeToken(host, hosts.info.id), true);
  });
});

describe('Auth sessions', () => {
  it('logs a browser in with a cookie, needs the CSRF token for changes, and ends on logout or after 30 days', async () => {
    const { auth, advance } = await setup();
    const set = await auth.startSession({ kind: 'user', userId: ALICE });
    assert.match(
      set,
      new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{43}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000$`),
    );
    const header = set.split(';')[0];
    const caller = await auth.identify({ cookie: `other=1; ${header}` });
    assert.equal(caller?.via, 'session');
    assert.ok(caller?.csrf);
    assert.equal(auth.csrfOk(caller, caller.csrf), true);
    assert.equal(auth.csrfOk(caller, undefined), false);
    assert.equal(auth.csrfOk(caller, `${caller.csrf}x`), false);
    // A bearer token wins over a cookie in the same request.
    assert.equal((await auth.identify({ cookie: header, authorization: `Bearer ${HOST_TOKEN}` }))?.via, 'token');
    advance(30 * 86_400_000);
    assert.equal(await auth.identify({ cookie: header }), null);
    const again = (await auth.startSession({ kind: 'host' })).split(';')[0];
    const host = await auth.identify({ cookie: again });
    assert.equal(host?.principal.kind, 'host');
    assert.match(await auth.endSession(host), /Max-Age=0/);
    assert.equal(await auth.identify({ cookie: again }), null);
  });

  it("ends a member's login within eight hours, a linked one's too, while a Discord login lasts thirty days", async () => {
    const { auth, advance } = await setup({ oidc: true, ldap: true });
    const member = await auth.startSession({
      kind: 'member',
      memberId: memberKey('ldap', 'entryUUID:x'),
      provider: 'ldap',
      level: 'control',
    });
    const linked = await auth.startSession({ kind: 'user', userId: ALICE, level: 'read' });
    const discord = await auth.startSession({ kind: 'user', userId: ALICE });
    // The browser keeps the cookie as long as the login lasts.
    assert.match(member, /Max-Age=28800$/);
    assert.match(linked, /Max-Age=28800$/);
    assert.match(discord, /Max-Age=2592000$/);
    const cookieOf = (set: string) => set.split(';')[0] ?? '';
    advance(8 * 3_600_000 - 1000);
    assert.equal((await auth.identify({ cookie: cookieOf(member) }))?.principal.kind, 'member');
    advance(2000);
    // A new login is cheap while the provider's own session lasts; the level comes back from the groups as they are.
    assert.equal(await auth.identify({ cookie: cookieOf(member) }), null);
    assert.equal(await auth.identify({ cookie: cookieOf(linked) }), null);
    assert.equal((await auth.identify({ cookie: cookieOf(discord) }))?.principal.kind, 'user');
  });

  it('lets no member in through a way that is no longer set up', async () => {
    const { auth, make } = await setup({ oidc: true, ldap: true });
    const cookieOf = (set: string) => set.split(';')[0] ?? '';
    const fromLdap = cookieOf(
      await auth.startSession({
        kind: 'member',
        memberId: memberKey('ldap', 'entryUUID:x'),
        provider: 'ldap',
        level: 'admin',
      }),
    );
    const fromOidc = cookieOf(
      await auth.startSession({
        kind: 'member',
        memberId: memberKey('oidc', 'sub-1', 'https://sso.example.test/realms/home'),
        provider: 'oidc',
        level: 'admin',
      }),
    );
    const linked = cookieOf(await auth.startSession({ kind: 'user', userId: ALICE, level: 'admin' }));
    const discord = cookieOf(await auth.startSession({ kind: 'user', userId: ALICE }));
    const host = cookieOf(await auth.startSession({ kind: 'host' }));
    const kinds = async (other: Auth) =>
      Promise.all(
        [fromLdap, fromOidc, linked, discord, host].map(
          async (cookie) => (await other.identify({ cookie }))?.principal.kind ?? null,
        ),
      );
    // The same database, read by the jukecord started again with ways turned off.
    assert.deepEqual(await kinds(make({ oidc: true, ldap: true })), ['member', 'member', 'user', 'user', 'host']);
    assert.deepEqual(await kinds(make({ ldap: true })), ['member', null, null, 'user', 'host']);
    assert.deepEqual(await kinds(make({ oidc: true })), [null, 'member', 'user', 'user', 'host']);
    // A linked login is an SSO login proven to be a Discord user: without Discord login, nothing links.
    assert.deepEqual(await kinds(make({ oidc: true, ldap: true, discord: false })), [
      'member',
      'member',
      null,
      'user',
      'host',
    ]);
  });

  it('turns a login link into one login within ten minutes', async () => {
    const { auth, cache, advance } = await setup();
    const first = await auth.createLink();
    // The host's own, unless made for a friend.
    assert.equal(await auth.useLink(first.code), 'admin');
    assert.equal(await auth.useLink(first.code), null);
    const friend = await auth.createLink('control');
    // The cache holds the code's hash, never the code itself.
    assert.equal(await cache.get(`auth:link:${friend.code}`), null);
    assert.notEqual(await cache.get(`auth:link:${hashSecret(friend.code)}`), null);
    assert.equal(await auth.useLink(friend.code), 'control');
    const second = await auth.createLink();
    advance(10 * 60_000);
    assert.equal(await auth.useLink(second.code), null);
  });

  it('lets two browsers bringing one link at once log in once between them', async () => {
    const { auth } = await setup();
    const link = await auth.createLink();
    const both = await Promise.all([auth.useLink(link.code), auth.useLink(link.code)]);
    assert.deepEqual(both.sort(), ['admin', null].sort());
  });

  it('takes a link made by another process sharing the cache', async () => {
    const { store, cache, auth } = await setup();
    // A second jukecord over the same cache: what one makes, the other takes (an edge to another edge).
    const other = new Auth({ store, hostToken: HOST_TOKEN, secureCookies: false, oauth: null, cache, log });
    const link = await auth.createLink('read');
    assert.equal(await other.useLink(link.code), 'read');
    assert.equal(await auth.useLink(link.code), null);
  });
});

describe('LoginLimiter', () => {
  it('blocks an address after 20 failures in 10 minutes and lets it in again after', async () => {
    let now = 0;
    const limiter = new LoginLimiter(new MemoryCache({ now: () => now }));
    const here = addressFailures('10.0.0.1');
    for (let i = 0; i < 19; i += 1) assert.equal(await limiter.fail([here]), false);
    assert.equal(await limiter.blocked([here]), false);
    // The twentieth failure is not refused itself; the try after it is the first one that is.
    assert.equal(await limiter.fail([here]), false);
    assert.equal(await limiter.blocked([here]), true);
    assert.equal(await limiter.fail([here]), true);
    assert.equal(await limiter.blocked([addressFailures('10.0.0.2')]), false);
    now += 10 * 60_000 + 1;
    assert.equal(await limiter.blocked([here]), false);
  });

  it('says how long a blocked address waits: ten minutes from its first failure, not from its last', async () => {
    let now = 0;
    const limiter = new LoginLimiter(new MemoryCache({ now: () => now }));
    const here = addressFailures('10.0.0.1');
    // Not blocked: no wait.
    assert.equal(await limiter.wait([here]), 0);
    await limiter.fail([here]);
    // The other nineteen four minutes later.
    now = 4 * 60_000;
    for (let i = 0; i < 19; i += 1) await limiter.fail([here]);
    assert.equal(await limiter.blocked([here]), true);
    // Six minutes left of the ten that began at the first ("wait ten minutes" said ten).
    assert.equal(await limiter.wait([here]), 6 * 60_000);
    // Of several keys, the longest wait of the ones blocked; one not blocked waits for nothing.
    assert.equal(await limiter.wait([addressFailures('10.0.0.2'), here]), 6 * 60_000);
  });

  it('counts a try before it is made: of tries at once at the limit, only the limit go through', async () => {
    const limiter = new LoginLimiter(new MemoryCache(), { limit: 20 });
    const keys = [addressFailures('10.0.0.1'), nameFailures('ldap', 'dave')];
    // Thirty at once: each is counted before any is answered, so twenty go on and ten are refused, uncounted.
    const entered = await Promise.all(Array.from({ length: 30 }, () => limiter.enter(keys)));
    assert.equal(entered.filter(Boolean).length, 20);
    assert.equal(await limiter.blocked(keys), true);
    // A refused try left nothing counted: forgiving the twenty that went on opens the way again.
    for (let i = 0; i < 20; i += 1) await limiter.forgive(keys);
    assert.equal(await limiter.blocked(keys), false);
    assert.equal(await limiter.enter(keys), true);
    // Forgiving a count whose window is gone makes no count below nothing (no extra tries in the next window).
    const fresh = new LoginLimiter(new MemoryCache(), { limit: 2 });
    await fresh.forgive([addressFailures('10.0.0.9')]);
    assert.deepEqual(await Promise.all([1, 2, 3].map(() => fresh.enter([addressFailures('10.0.0.9')]))), [
      true,
      true,
      false,
    ]);
  });

  it('counts a name as directories compare names: compatibility forms, case both ways, and spaces', () => {
    const ada = nameFailures('ldap', 'ada');
    // Each logged in as uid=ada on OpenLDAP: fullwidth, mathematical bold and circled letters, a soft hyphen or a
    // zero-width space inside (both mapped to nothing by LDAP's string preparation), and spaces at the ends.
    for (const name of [
      'ADA',
      'ａｄａ',
      '\u{1d41a}\u{1d41d}\u{1d41a}',
      'ⓐⓓⓐ',
      'a\u00adda',
      'a\u200bda',
      ' ada\t',
      'Ａda',
    ])
      assert.equal(nameFailures('ldap', name), ada, JSON.stringify(name));
    // Inner spaces count as one, as a directory's insignificant-space rule has it; they are not dropped.
    assert.equal(nameFailures('ldap', 'ada  lovelace'), nameFailures('ldap', 'Ada Lovelace'));
    assert.notEqual(nameFailures('ldap', 'ada lovelace'), nameFailures('ldap', 'adalovelace'));
    // Case set aside both ways: "ß" is "SS" upper-cased, so "straße" is "STRASSE".
    assert.equal(nameFailures('ldap', 'straße'), nameFailures('ldap', 'STRASSE'));
  });

  it('blocks on any of its keys: an address, or a name tried from many addresses', async () => {
    const limiter = new LoginLimiter(new MemoryCache(), { limit: 3 });
    const alice = nameFailures('ldap', 'Alice');
    // The name as the directory compares it: one count whatever the case and the spaces around it.
    assert.equal(nameFailures('ldap', ' ALICE '), alice);
    assert.notEqual(nameFailures('oidc', 'alice'), alice);
    // However long the name sent, its key is no longer than the longest name taken.
    assert.equal(nameFailures('ldap', 'x'.repeat(60_000)).length, 'name:ldap:'.length + 256);
    for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) await limiter.fail([addressFailures(address), alice]);
    // Each address failed once; the name three times.
    assert.equal(await limiter.blocked([addressFailures('10.0.0.4')]), false);
    assert.equal(await limiter.blocked([addressFailures('10.0.0.4'), alice]), true);
    assert.equal(await limiter.blocked([addressFailures('10.0.0.4'), nameFailures('ldap', 'bob')]), false);
  });

  it('counts the logins by way and outcome', async () => {
    const { store, cache } = await setup();
    const metrics = new MetricsRegistry();
    const auth = new Auth({ store, hostToken: HOST_TOKEN, secureCookies: false, oauth: null, cache, log, metrics });
    auth.counted('ldap', 'failed');
    auth.counted('ldap', 'failed');
    auth.counted('oidc', 'ok');
    const text = metrics.render();
    assert.match(text, /^jukecord_logins_total\{method="ldap",outcome="failed"\} 2$/m);
    assert.match(text, /^jukecord_logins_total\{method="oidc",outcome="ok"\} 1$/m);
  });
});

describe('Discord login', () => {
  // A fake Discord: the token exchange, the user, and the revocation, recording what was asked.
  function fakeDiscord(
    user: Record<string, unknown> = { id: ALICE, username: 'alice', global_name: 'Alice', avatar: 'abc' },
  ) {
    const calls: { url: string; body: string }[] = [];
    const fetcher = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body ?? '') });
      if (String(url).endsWith('/oauth2/token')) return Response.json({ access_token: 'discord-access' });
      if (String(url).endsWith('/users/@me')) return Response.json(user);
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    return { calls, fetcher };
  }

  it('sends people to Discord with a state, and brings them back as themselves', async () => {
    const discord = fakeDiscord();
    const { auth } = await setup({ fetch: discord.fetcher });
    const started = auth.oauthStart('/stats');
    const location = new URL(started.location);
    assert.equal(location.origin + location.pathname, 'https://discord.test/oauth2/authorize');
    assert.equal(location.searchParams.get('scope'), 'identify');
    assert.equal(location.searchParams.get('redirect_uri'), 'http://localhost:8795/auth/callback');
    const state = location.searchParams.get('state') ?? '';
    const back = await auth.oauthFinish('the-code', state, started.cookie.split(';')[0]);
    assert.deepEqual(back, { person: { id: ALICE, name: 'Alice', avatar: 'abc' }, next: '/stats' });
    // The code was traded with the secret, and the access token was revoked afterwards.
    assert.match(discord.calls[0]?.body ?? '', /code=the-code/);
    assert.match(discord.calls[0]?.body ?? '', /client_secret=oauth-secret/);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(discord.calls.some((call) => call.url.endsWith('/oauth2/token/revoke')));
  });

  it('refuses a state from another browser and never redirects off the site', async () => {
    const discord = fakeDiscord();
    const { auth } = await setup({ fetch: discord.fetcher });
    const started = auth.oauthStart('//evil.example/');
    const state = new URL(started.location).searchParams.get('state') ?? '';
    await assert.rejects(
      auth.oauthFinish('c', `${state.slice(0, -1)}x`, started.cookie.split(';')[0]),
      /did not start/,
    );
    await assert.rejects(auth.oauthFinish('c', state, undefined), /did not start/);
    assert.equal(discord.calls.length, 0);
    const back = await auth.oauthFinish('c', state, started.cookie.split(';')[0]);
    assert.equal(back.next, '/');
  });

  it('refuses a user without a proper ID', async () => {
    const discord = fakeDiscord({ id: 'not-a-snowflake', username: 'x' });
    const { auth } = await setup({ fetch: discord.fetcher });
    const started = auth.oauthStart('/');
    const state = new URL(started.location).searchParams.get('state') ?? '';
    await assert.rejects(auth.oauthFinish('c', state, started.cookie.split(';')[0]), /without an ID/);
  });
});

describe('addressKey and the limiter under a scan', () => {
  it('counts an IPv6 /56 as one address, IPv4 written as IPv6 as the IPv4 address, and no address as one', async () => {
    assert.equal(addressKey('2001:db8:1:2:3:4:5:6'), '2001:db8:1:0::/56');
    assert.equal(addressKey('2001:db8:1:2::9'), '2001:db8:1:0::/56');
    assert.equal(addressKey('2001:db8:1:1ff::9'), '2001:db8:1:100::/56');
    assert.equal(addressKey('2001:db8::1'), '2001:db8:0:0::/56');
    assert.equal(addressKey('::ffff:192.0.2.7'), '192.0.2.7');
    assert.equal(addressKey('192.0.2.7'), '192.0.2.7');
    assert.equal(addressKey(undefined), 'unknown');
    const limiter = new LoginLimiter(new MemoryCache());
    for (let i = 0; i < 20; i += 1)
      await limiter.fail([addressFailures(`2001:db8:1:${(i % 4).toString(16)}::${i.toString(16)}`)]);
    // Every /64 of that /56 is blocked; the next /56 is not.
    assert.equal(await limiter.blocked([addressFailures('2001:db8:1:ff:ffff::1')]), true);
    assert.equal(await limiter.blocked([addressFailures('2001:db8:1:100::1')]), false);
  });

  it('keeps at most what the cache holds, a blocked address the last to go', async () => {
    const limiter = new LoginLimiter(new MemoryCache({ capacity: 3, counters: 3 }), { limit: 2 });
    await limiter.fail([addressFailures('10.0.0.1')]);
    await limiter.fail([addressFailures('10.0.0.1')]);
    assert.equal(await limiter.blocked([addressFailures('10.0.0.1')]), true);
    for (let i = 2; i < 100; i += 1) await limiter.fail([addressFailures(`10.0.0.${i}`)]);
    // Ninety-eight single failures elsewhere pushed out one another, never the address that is blocked.
    assert.equal(await limiter.blocked([addressFailures('10.0.0.1')]), true);
  });

  it('keeps one counter for an address however often it fails', async () => {
    const cache = new MemoryCache();
    const limiter = new LoginLimiter(cache, { limit: 20 });
    for (let i = 0; i < 5000; i += 1) await limiter.fail([addressFailures('10.0.0.9')]);
    assert.equal(cache.size, 1);
    assert.equal(await limiter.blocked([addressFailures('10.0.0.9')]), true);
  });
});

describe('safeNext', () => {
  it('keeps paths on this site and turns everything else into /', () => {
    assert.equal(safeNext('/stats?days=7#top'), '/stats?days=7#top');
    for (const next of [
      '//evil.example',
      '/\t/evil.example',
      '/\\evil.example',
      'https://evil.example/',
      'stats',
      '',
      // Dot segments that rebuild into "//evil.example".
      '/.//evil.example',
      '/%2e%2e//evil.example',
      '/./\\evil.example',
    ]) {
      assert.equal(safeNext(next), '/', JSON.stringify(next));
    }
  });
});

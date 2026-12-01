/**
 * The bot's token tried at Discord, against a fake of Discord's API only (no test reaches Discord): what each of
 * Discord's answers says, nothing sent for no token or one not written as a bot's, the token sent to Discord's address
 * alone and never in an answer, the token in use when none is typed, the host alone through the API, the core's own
 * answer through a split's bus, and the jukecord command that asks it.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { COMMANDS } from '../../src/cli/commands.ts';
import { translate } from '../../src/core/say.ts';
import { remoteSettings, settingsCommands } from '../../src/settings/bus.ts';
import { testBot } from '../../src/settings/discord.ts';
import type { HostSettings } from '../../src/settings/service.ts';
import { API_PREFIX } from '../../src/web/api.ts';
import { CSRF_HEADER } from '../../src/web/auth.ts';
import { asHost, sessionFor, testServer } from '../support/web.ts';

// Made-up tokens, put together from their parts (a whole one in the source is what scanners stop).
const TOKEN = ['MTAwMDAwMDAwMDAwMDAwMDA5', 'Gm4dE2', 'aWYteW91LXJlYWQtdGhpcy1pdC1pcy1tYWRlLXVw'].join('.');
const OTHER = ['MTAwMDAwMDAwMDAwMDAwMDA4', 'Hk5eF3', 'bm90LWEtcmVhbC10b2tlbi1laXRoZXItbWFkZS11cA'].join('.');
const FAKE_API = 'http://discord.test/api/v10';

// A fake Discord: the answer it gives every request, and each request it got (address and Authorization header).
function fakeDiscord(status: number, body: unknown) {
  const asked: { url: string; authorization: string | null }[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), authorization: new Headers(init?.headers).get('authorization') });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { asked, fetch: fetcher };
}

// The bot a token logs in as, as Discord's /users/@me gives it.
const BOT = { id: '100000000000000009', username: 'jukecord', bot: true, discriminator: '0' };

describe("testing the bot's token", () => {
  it('takes the bot Discord names for a token it accepts, asking its own API with the token in the header', async () => {
    const discord = fakeDiscord(200, BOT);
    const found = await testBot({ token: ` ${TOKEN} `, clientId: null, api: FAKE_API, fetch: discord.fetch });
    assert.equal(found.ok, true);
    assert.deepEqual(found.bot, { id: '100000000000000009', name: 'jukecord' });
    assert.deepEqual(
      found.checks.map((check) => [check.name, check.status, check.detail]),
      [['bot', 'ok', 'Discord takes this token: the bot jukecord (100000000000000009)']],
    );
    // One request, to the user the token logs in as, the token (trimmed) in its header as a bot's.
    assert.deepEqual(discord.asked, [{ url: `${FAKE_API}/users/@me`, authorization: `Bot ${TOKEN}` }]);
    // The token is in nothing it answers.
    assert.ok(!JSON.stringify(found).includes(TOKEN));
  });

  it("says a login application other than the token's bot, without refusing the token", async () => {
    const found = await testBot({
      token: TOKEN,
      clientId: '100000000000000001',
      api: FAKE_API,
      fetch: fakeDiscord(200, BOT).fetch,
    });
    assert.equal(found.ok, true);
    assert.deepEqual(
      found.checks.map((check) => [check.name, check.status]),
      [
        ['bot', 'ok'],
        ['application', 'warn'],
      ],
    );
    assert.equal(
      found.checks[1]?.detail,
      'JUKECORD_DISCORD_CLIENT_ID names application 100000000000000001, and this token is the bot of application 100000000000000009',
    );
    // The same application: nothing said of it.
    const same = await testBot({
      token: TOKEN,
      clientId: '100000000000000009',
      api: FAKE_API,
      fetch: fakeDiscord(200, BOT).fetch,
    });
    assert.deepEqual(
      same.checks.map((check) => check.name),
      ['bot'],
    );
  });

  it('says a token Discord refuses with what to do, Discord out of reach in the network’s words, and another answer', async () => {
    const refused = await testBot({ token: TOKEN, clientId: null, api: FAKE_API, fetch: fakeDiscord(401, {}).fetch });
    assert.equal(refused.ok, false);
    assert.equal(refused.bot, null);
    assert.deepEqual(
      refused.checks.map((check) => [check.name, check.status, check.detail]),
      [
        [
          'bot',
          'fail',
          'Discord does not accept this token: reset it on the Bot page of the application in the Developer Portal, and copy the new one',
        ],
      ],
    );
    const away = await testBot({
      token: TOKEN,
      clientId: null,
      api: FAKE_API,
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as typeof fetch,
    });
    assert.equal(away.ok, false);
    assert.deepEqual(
      away.checks.map((check) => [check.name, check.status, check.detail]),
      [['connection', 'fail', 'Discord could not be reached (fetch failed)']],
    );
    // Slowed down, or Discord in trouble: said, and not held against the token.
    const busy = await testBot({ token: TOKEN, clientId: null, api: FAKE_API, fetch: fakeDiscord(429, {}).fetch });
    assert.equal(busy.ok, true);
    assert.deepEqual(
      busy.checks.map((check) => [check.name, check.status, check.detail]),
      [['bot', 'warn', 'Discord answered 429']],
    );
  });

  it("asks nothing for no token or one not written as a bot's (a line break in it never reaches a header)", async () => {
    const discord = fakeDiscord(200, BOT);
    for (const token of [null, '', '   ', 'not-a-token', `${TOKEN}\r\nX-Other: 1`, `${TOKEN}.extra`]) {
      const found = await testBot({ token, clientId: null, api: FAKE_API, fetch: discord.fetch });
      assert.equal(found.ok, false, String(token));
      assert.equal(found.checks[0]?.status, 'fail');
    }
    assert.equal(discord.asked.length, 0, 'asked Discord without a usable token');
    const none = await testBot({ token: null, clientId: null, api: FAKE_API, fetch: discord.fetch });
    assert.equal(none.checks[0]?.detail, 'no bot token (JUKECORD_DISCORD_TOKEN)');
  });
});

describe("the bot's test in the panel's words", () => {
  it('says every finding in Korean too, the bot and the applications by their names and IDs', async () => {
    const said = async (status: number, clientId: string | null = null, token: string | null = TOKEN) =>
      (await testBot({ token, clientId, api: FAKE_API, fetch: fakeDiscord(status, BOT).fetch })).checks.map(
        (check) => check.detail,
      );
    const findings = [
      ...(await said(200, '100000000000000001')),
      ...(await said(401)),
      ...(await said(200, null, null)),
      ...(await said(200, null, 'not-a-token')),
    ];
    for (const finding of findings) {
      const korean = translate(finding, 'ko');
      assert.notEqual(korean, finding, finding);
      assert.match(korean, /[가-힣]/, finding);
    }
    // What Discord found, as the page that asks names it (디스코드), never a word-for-word "takes".
    assert.equal(
      translate('Discord takes this token: the bot jukecord (100000000000000009)', 'ko'),
      '디스코드에서 확인한 봇: jukecord(100000000000000009)',
    );
    assert.match(
      translate(
        'Discord does not accept this token: reset it on the Bot page of the application in the Developer Portal, and copy the new one',
        'ko',
      ).replaceAll('\u00a0', ' '),
      /^디스코드에서 쓸 수 없는 토큰\./,
    );
  });
});

describe("the bot's test through the API and the command", () => {
  it('tries a token typed and not saved, or the saved one, for the host alone, and never answers with it', async () => {
    const discord = fakeDiscord(200, BOT);
    const server = await testServer({ hostSettings: { discord: { api: FAKE_API, fetch: discord.fetch } } });
    try {
      const test = (payload: Record<string, unknown>, headers: Record<string, string> = asHost) =>
        server.web.app.inject({ method: 'POST', url: `${API_PREFIX}/settings/test-bot`, headers, payload });
      // Typed, not saved: that token goes to Discord, and nothing is saved.
      const typed = await test({ token: TOKEN });
      assert.equal(typed.statusCode, 200, typed.body);
      assert.deepEqual(typed.json().bot, { id: '100000000000000009', name: 'jukecord' });
      assert.equal(discord.asked.at(-1)?.authorization, `Bot ${TOKEN}`);
      assert.ok(!typed.body.includes(TOKEN));
      assert.equal((await server.store.hostSettings.all()).length, 0);
      // None typed and none saved: said, and nothing asked.
      const asks = discord.asked.length;
      const none = await test({});
      assert.equal(none.statusCode, 200, none.body);
      assert.equal(none.json().ok, false);
      assert.equal(none.json().checks[0].detail, 'no bot token (JUKECORD_DISCORD_TOKEN)');
      assert.equal(discord.asked.length, asks);
      // Saved: the one in use when none is typed.
      const saved = await server.web.app.inject({
        method: 'PATCH',
        url: `${API_PREFIX}/settings`,
        headers: asHost,
        payload: { values: { JUKECORD_DISCORD_TOKEN: OTHER } },
      });
      assert.equal(saved.statusCode, 200, saved.body);
      const inUse = await test({});
      assert.equal(inUse.statusCode, 200, inUse.body);
      assert.equal(discord.asked.at(-1)?.authorization, `Bot ${OTHER}`);
      assert.ok(!inUse.body.includes(OTHER));
      // A Discord login, even one that manages the server, is not the host.
      const alice = await sessionFor(server, '300000000000000001');
      const refused = await test({ token: TOKEN }, { cookie: alice.cookie, [CSRF_HEADER]: alice.csrf });
      assert.equal(refused.statusCode, 403);
      assert.equal(discord.asked.length, asks + 1, 'asked Discord for someone who is not the host');
    } finally {
      await server.close();
    }
  });

  it("asks the core's own settings over a split's bus, the token as the page typed it", async () => {
    // The core's side of the bus over a settings service of which only the bot's test is asked.
    const asked: (string | undefined)[] = [];
    const core = settingsCommands({
      testBot: async (token?: string) => {
        asked.push(token);
        return { ok: true, checks: [], bot: { id: '100000000000000009', name: 'jukecord' } };
      },
    } as unknown as HostSettings);
    // An edge's client, answered by the core's handlers as the bus would carry the command.
    const edge = remoteSettings({
      call: async <T>(command: string, args: readonly unknown[]) => {
        const handler = core.get(command);
        if (!handler) throw new Error(`no handler for ${command}`);
        return (await handler(args)) as T;
      },
    } as unknown as Parameters<typeof remoteSettings>[0]);
    assert.deepEqual((await edge.testBot(TOKEN)).bot, { id: '100000000000000009', name: 'jukecord' });
    await edge.testBot();
    assert.deepEqual(asked, [TOKEN, undefined]);
  });

  it('is `settings test-bot`, with the token on the line, from the standard input, or none', async () => {
    const command = COMMANDS['settings-test-bot'];
    assert.equal(command.name, 'settings test-bot');
    const words = (args: string[]) => ({ args, flags: new Map<string, string | true>() });
    const lookups = {} as Parameters<typeof command.request>[1];
    assert.deepEqual(await command.request(words([TOKEN]), lookups), { body: { token: TOKEN } });
    assert.deepEqual(await command.request(words([]), lookups), { body: {} });
    // What it shows: each check, then the bot.
    const shown = command.show({
      ok: true,
      checks: [
        { name: 'bot', status: 'ok', detail: 'Discord takes this token: the bot jukecord (100000000000000009)' },
      ],
      bot: { id: '100000000000000009', name: 'jukecord' },
    });
    assert.equal(
      shown,
      'ok    bot: Discord takes this token: the bot jukecord (100000000000000009)\nBot: jukecord (100000000000000009)',
    );
  });
});

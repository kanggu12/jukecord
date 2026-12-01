/**
 * A bot that cannot log in to Discord: out of reach (no network, a name that does not resolve, a connection refused)
 * or its token refused. jukecord's start went on to end on it, blaming JUKECORD_HOST for discord.com; the bot now says
 * why in Discord's terms and tries again (a refused token, not until it changes), and status, doctor and the panel say
 * it. Every login here is the test's own: nothing reaches Discord, and the client's own login is replaced as well, so
 * that no version of the bot could reach it.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Client } from 'discord.js';
import { Events } from 'discord.js';
import { words } from '../../panel/src/i18n.ts';
import { summaryOf } from '../../panel/src/views/settings-model.ts';
import { Actions } from '../../src/app/actions.ts';
import { runDoctor } from '../../src/app/doctor.ts';
import { COMMANDS } from '../../src/cli/commands.ts';
import { loadConfig } from '../../src/config.ts';
import { Bus } from '../../src/core/bus.ts';
import { GuildLanes } from '../../src/core/lanes.ts';
import { Players } from '../../src/core/players.ts';
import { QueueService } from '../../src/core/queue.ts';
import { Bot, RETRY } from '../../src/discord/bot.ts';
import { loginTrouble, troubleWords } from '../../src/discord/trouble.ts';
import { createLogger, MemorySink } from '../../src/log.ts';
import type { MediaCache } from '../../src/media/cache.ts';
import type { Ffmpeg } from '../../src/media/ffmpeg.ts';
import type { Resolver } from '../../src/media/resolver.ts';
import type { YtDlp } from '../../src/media/ytdlp.ts';
import { startFailure } from '../../src/start-failure.ts';
import { FakeClock, FakeMedia } from '../support/fakes.ts';
import { memoryStore } from '../support/store.ts';

// A made-up token, put together here (a whole one in the source is what scanners stop); it is never sent anywhere.
const TOKEN = ['MTA4ODc2NTQzMjEwOTg3NjU0Mw', 'GaBcDe', 'abcdefghijklmnopqrstuvwxyz0123456789AB'].join('.');

// What a login meets, as discord.js's REST passes it on: a name no name server here knows (a machine without its
// network), a connection refused, and the token Discord refused (discord.js's TokenInvalid, after its 401).
const OFFLINE = Object.assign(new Error('getaddrinfo ENOTFOUND discord.com'), {
  code: 'ENOTFOUND',
  syscall: 'getaddrinfo',
  hostname: 'discord.com',
});
const REFUSED_CONNECTION = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), {
  code: 'ECONNREFUSED',
  syscall: 'connect',
  address: '127.0.0.1',
  port: 443,
});
const BAD_TOKEN = Object.assign(new Error('An invalid token was provided.'), { code: 'TokenInvalid' });

// A bot around real actions and players, whose logins are the test's: `outcomes` says each try's, in turn (an error
// to fail with, or "ready" for a login that works). Its client's own login is replaced too, before anything starts.
async function setup(outcomes: (Error | 'ready')[]) {
  const clock = new FakeClock();
  const store = await memoryStore(() => clock.now());
  const bus = new Bus();
  const logs = new MemorySink();
  const log = createLogger({ level: 'debug', sinks: [logs] });
  const lanes = new GuildLanes();
  const queue = new QueueService(store.queue, bus, lanes);
  const players = new Players({
    lanes,
    queue,
    media: new FakeMedia(),
    history: store.history,
    state: store.playerState,
    bus,
    clock,
    log,
    fetchTimeoutMs: 60_000,
  });
  const actions = new Actions({ lanes, store, queue, players, resolver: {} as Resolver, log });
  // Each client a try was made with, in turn.
  const tried: Client[] = [];
  const login = async (client: Client): Promise<string> => {
    tried.push(client);
    const outcome = outcomes[Math.min(tried.length - 1, outcomes.length - 1)];
    if (outcome instanceof Error) throw outcome;
    // A login that works: discord.js says the client is ready, with its account and its servers.
    client.emit(Events.ClientReady, {
      user: { tag: 'jukecord#0001' },
      guilds: { cache: new Map() },
    } as unknown as Client<true>);
    return 'logged in';
  };
  const bot = new Bot({
    token: TOKEN,
    actions,
    players,
    bus,
    ffmpeg: {} as Ffmpeg,
    settings: store.settings,
    log,
    panelUrl: null,
    discord: store.discord,
    voiceIdleMs: 0,
    users: store.users,
    login,
    // The next try a moment later, where jukecord waits 5 s and more.
    retryMs: () => 30,
  });
  // The first client's own login fails as the first outcome would, without a word to Discord.
  bot.client.login = async () => {
    tried.push(bot.client);
    throw outcomes[0] instanceof Error ? outcomes[0] : OFFLINE;
  };
  actions.setVoice(bot.voice, () => bot.ready(), bot);
  return { bot, actions, logs, tried };
}

// Waits until a condition holds (generous: a busy machine's timers run late), or fails.
async function until(what: string, holds: () => boolean): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!holds()) {
    if (Date.now() > deadline) assert.fail(`never: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('a bot that cannot log in', () => {
  it('leaves jukecord running, says Discord is out of reach in its terms, and logs in once it answers', async () => {
    const { bot, actions, logs, tried } = await setup([OFFLINE, REFUSED_CONNECTION, 'ready']);
    try {
      // The start goes on: it ended jukecord here, on "JUKECORD_HOST discord.com names nothing ...".
      await bot.start();
      assert.deepEqual(bot.trouble(), { kind: 'unreachable', why: 'this machine cannot look up discord.com' });
      assert.deepEqual(actions.status().discordTrouble, bot.trouble());
      assert.ok(
        logs.records.some(
          (record) =>
            record.level === 'warn' &&
            record.msg === 'Discord could not be reached; jukecord runs browser-only meanwhile, and tries again',
        ),
      );
      // Tried again, with a client of its own each time (discord.js ends one whose login failed), until it works.
      await until('the third try', () => tried.length >= 3);
      assert.equal(new Set(tried).size, tried.length);
      await until('the trouble is over', () => bot.trouble() === null);
      assert.equal(actions.status().discordTrouble, null);
    } finally {
      await bot.stop();
    }
  });

  it('says a token Discord refused, and does not try it again', async () => {
    const { bot, actions, logs, tried } = await setup([BAD_TOKEN, 'ready']);
    try {
      await bot.start();
      assert.deepEqual(bot.trouble(), { kind: 'refused', why: null });
      // Said with what to do, and not tried again: only a new token (and a restart) can be logged in with.
      assert.ok(logs.records.some((record) => record.msg.startsWith("Discord refused the bot's token: reset it")));
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(tried.length, 1);
      assert.equal(actions.status().discordTrouble?.kind, 'refused');
    } finally {
      await bot.stop();
    }
  });

  it('calls off the next try when it stops', async () => {
    const { bot, tried } = await setup([OFFLINE]);
    await bot.start();
    await bot.stop();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(tried.length, 1);
  });

  it('waits longer after each failure, five minutes at most', () => {
    assert.deepEqual([1, 2, 3, 6, 7, 20].map(RETRY), [5_000, 10_000, 20_000, 160_000, 300_000, 300_000]);
  });
});

describe('the trouble of a login, in words', () => {
  it("says it in Discord's terms, by what the connection met", () => {
    const said = (error: unknown) => troubleWords(loginTrouble(error));
    assert.equal(said(OFFLINE), 'Discord could not be reached: this machine cannot look up discord.com');
    assert.equal(said(REFUSED_CONNECTION), 'Discord could not be reached: 127.0.0.1:443 refused the connection');
    // fetch's own wrapping of the system error, and a time limit.
    assert.equal(
      said(Object.assign(new TypeError('fetch failed'), { cause: OFFLINE })),
      'Discord could not be reached: this machine cannot look up discord.com',
    );
    assert.equal(
      said(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })),
      'Discord could not be reached: discord.com did not answer in time',
    );
    // The token refused: by discord.js's word, by Discord's 401, or by the gateway's close for it (4004).
    for (const error of [BAD_TOKEN, { status: 401 }, { code: 4004 }])
      assert.equal(said(error), "Discord refused the bot token: reset it in the Developer Portal's Bot page");
  });

  it('is said by status, doctor and the panel, and blames JUKECORD_HOST only for its own name', async () => {
    const trouble = { kind: 'unreachable' as const, why: 'this machine cannot look up discord.com' };
    // The command's status: not connected, and why.
    assert.equal(
      COMMANDS.status.show({ version: '0.6.1', mode: 'discord', discord: false, discordTrouble: trouble, uptimeMs: 0 }),
      'jukecord 0.6.1\nDiscord: not connected (Discord could not be reached: this machine cannot look up discord.com)\nUp for 0:00',
    );
    // doctor: the bot's check fails with why, where it said only that it was not connected.
    const report = await runDoctor({
      config: loadConfig({ JUKECORD_DATA_DIR: '/srv/jukecord', JUKECORD_DISCORD_TOKEN: TOKEN }, '/srv'),
      store: await memoryStore(),
      cache: { count: () => 0, size: () => 0 } as unknown as MediaCache,
      ytdlp: { version: async () => '2026.11.23' } as YtDlp,
      ffmpeg: { about: async () => ({ version: 'ffmpeg version 7.1.2', opus: true, mp3: true }) } as Ffmpeg,
      discordReady: () => false,
      directory: () => ({ trouble: () => ({ kind: 'refused', why: null }) }) as never,
      discordLogin: false,
      latestYtDlp: async () => null,
    });
    assert.deepEqual(
      report.checks.find((check) => check.name === 'discord'),
      {
        name: 'discord',
        status: 'fail',
        detail:
          "Discord refused the bot token: reset it in the Developer Portal's Bot page; the panel and the API run browser-only meanwhile",
      },
    );
    // The panel's Discord tile, in both languages, where it said only that the bot was not connected.
    const view = {
      settings: [
        { name: 'JUKECORD_DISCORD_TOKEN', set: true, value: null, default: null, group: 'discord' },
        { name: 'JUKECORD_VOICE_IDLE', set: true, value: '5m', default: '5m', group: 'discord', off: '0' },
      ],
      groups: [{ id: 'discord', label: { en: 'Discord', ko: '디스코드' } }],
    } as never;
    const status = { discord: false, mode: 'discord', discordTrouble: trouble } as never;
    // (A sentence's last words are kept together by a no-break space: compared as plain words.)
    const plain = (text: string) => text.replaceAll('\u00a0', ' ');
    assert.equal(
      plain(summaryOf(view, 'discord', status, words('en'), 'en').sentence),
      'Discord could not be reached: this machine cannot look up discord.com',
    );
    assert.equal(
      plain(summaryOf(view, 'discord', status, words('ko'), 'ko').sentence),
      '디스코드에 연결하지 못함: this machine cannot look up discord.com',
    );
    // A start that ends on a name nothing can look up: JUKECORD_HOST when it is that name, anything else as itself.
    const lookup = (hostname: string) =>
      Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
        code: 'ENOTFOUND',
        syscall: 'getaddrinfo',
        hostname,
      });
    const context = { ports: new Map([[8795, 'JUKECORD_PORT']]), command: './jukecord', host: 'music.lan' };
    assert.match(startFailure(lookup('music.lan'), context) ?? '', /^JUKECORD_HOST music\.lan names nothing/);
    assert.equal(startFailure(lookup('discord.com'), context), null);
  });
});

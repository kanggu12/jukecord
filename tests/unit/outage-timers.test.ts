/**
 * The work timers start, while the database does not answer: a track's end, a track that could not be got ready, a
 * save, a card drawn again, a vote counted again, a rest, a change of sound, a queue sent to the panels, a track's
 * loudness kept. Each used to throw its ConnectionError out of the event loop, and jukecord stopped with every
 * server's music. Each now waits (the player in a state that is true), and goes on once the database answers.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Rest } from '../../src/app/rest.ts';
import { SkipVotes } from '../../src/app/votes.ts';
import { Bus } from '../../src/core/bus.ts';
import { GuildLanes } from '../../src/core/lanes.ts';
import { Player, type PlayerSnapshot } from '../../src/core/player.ts';
import { Players } from '../../src/core/players.ts';
import { QueueService } from '../../src/core/queue.ts';
import { CardKeeper } from '../../src/discord/keeper.ts';
import { VoiceManager } from '../../src/discord/voice.ts';
import { createLogger } from '../../src/log.ts';
import { MediaCache } from '../../src/media/cache.ts';
import type { Ffmpeg } from '../../src/media/ffmpeg.ts';
import { Media } from '../../src/media/preparer.ts';
import type { YtDlp } from '../../src/media/ytdlp.ts';
import { ConnectionError } from '../../src/store/network.ts';
import type { RunResult, SqlExecutor, SqlRow, SqlValue } from '../../src/store/sql.ts';
import { SqliteExecutor } from '../../src/store/sqlite.ts';
import { Store } from '../../src/store/store.ts';
import { EventHub } from '../../src/web/events.ts';
import { FakeClock, FakeMedia, FakeOutput, flush } from '../support/fakes.ts';
import { addTracks } from '../support/store.ts';

const GUILD = '100000000000000001';
const SONG = 180_000;
// What the player says while it holds for the database (core/player.ts DATABASE_WAIT), written out: the panel and the
// bot translate it by these words.
const DATABASE_WAIT = 'the database does not answer; the next track starts once it does';
const log = createLogger({ level: 'error', sinks: [] });

// What a server that does not answer gives, as the executors say it.
const down = () => new ConnectionError('db.example.internal:5432 did not answer in time', true);

// The outage the work waits with (src/store/outage.ts's part that the work sees): who met it, and the test says when
// the database answers again.
function fakeOutage() {
  const waiting = new Map<string, () => void>();
  const whom: string[] = [];
  const outage = {
    met(error: unknown, who: string, again: () => void): boolean {
      if (!(error instanceof ConnectionError)) return false;
      whom.push(who);
      waiting.set(who, again);
      return true;
    },
  };
  // The database answers: everything waiting goes on, once.
  const answer = () => {
    const all = [...waiting.values()];
    waiting.clear();
    for (const again of all) again();
  };
  return { outage, whom, answer };
}

// An in-memory database that stops answering while `down` is set: every statement and transaction fails as one whose
// server is out of reach does.
async function flakyStore(now: () => number) {
  const sql = SqliteExecutor.open(':memory:');
  const database = { down: false };
  const check = () => {
    if (database.down) throw down();
  };
  const flaky: SqlExecutor = {
    dialect: sql.dialect,
    server: sql.server,
    get isOpen() {
      return sql.isOpen;
    },
    all: async (text: string, params?: readonly SqlValue[]): Promise<SqlRow[]> => {
      check();
      return sql.all(text, params);
    },
    get: async (text: string, params?: readonly SqlValue[]): Promise<SqlRow | undefined> => {
      check();
      return sql.get(text, params);
    },
    run: async (text: string, params?: readonly SqlValue[]): Promise<RunResult> => {
      check();
      return sql.run(text, params);
    },
    exec: async (text: string): Promise<void> => {
      check();
      return sql.exec(text);
    },
    transaction: async (fn, options) => {
      check();
      return sql.transaction(fn, options);
    },
    close: () => sql.close(),
  };
  return { store: await Store.open(flaky, { now }), database };
}

// A player of three queued tracks over a database that stops answering when a test says, waiting with an outage.
async function player(queued = 3) {
  const clock = new FakeClock();
  const { store, database } = await flakyStore(() => clock.now());
  const bus = new Bus();
  const lanes = new GuildLanes();
  const queue = new QueueService(store.queue, bus, lanes);
  const media = new FakeMedia();
  const waits = fakeOutage();
  const snapshots: PlayerSnapshot[] = [];
  bus.on('player', (snapshot) => snapshots.push(snapshot));
  const one = new Player({
    lanes,
    guildId: GUILD,
    queue,
    media,
    history: store.history,
    state: store.playerState,
    bus,
    clock,
    log,
    fetchTimeoutMs: 60_000,
    outage: waits.outage,
  } as ConstructorParameters<typeof Player>[0]);
  const tracks = await addTracks(store, queued);
  await queue.add(
    GUILD,
    tracks.map((track) => track.id),
    'end',
    'u1',
  );
  // The titles in the queue, read while the database answers.
  const titles = async () => (await queue.list(GUILD)).map((item) => item.track.title);
  return { clock, store, database, queue, media, waits, snapshots, player: one, titles };
}

// Starts the first track and lets it get ready.
async function playing(context: Awaited<ReturnType<typeof player>>): Promise<void> {
  assert.equal(await context.player.play(), true);
  context.media.finish(SONG);
  await flush();
  assert.equal(context.player.snapshot().status, 'playing');
}

describe('the player, while the database does not answer', () => {
  it('holds at the end of a track, paused there and saying why, and moves on once the database answers', async () => {
    const context = await player();
    await playing(context);
    context.database.down = true;
    // The track ends by the clock (browser-only): the next cannot be taken.
    await context.clock.advance(SONG);
    const held = context.player.snapshot();
    assert.equal(held.status, 'paused');
    assert.equal(held.track?.title, 'Track 1');
    assert.equal(held.positionMs, SONG);
    assert.equal(held.notice, DATABASE_WAIT);
    // The panels were told so.
    assert.equal(context.snapshots.at(-1)?.notice, DATABASE_WAIT);
    assert.ok(context.waits.whom.includes(`player ${GUILD}`));
    // Nothing more happens by itself while it does not answer.
    await context.clock.advance(60_000);
    assert.equal(context.player.snapshot().status, 'paused');
    // It answers: the play goes into the history once, and the next track starts.
    context.database.down = false;
    assert.deepEqual(await context.titles(), ['Track 2', 'Track 3']);
    context.waits.answer();
    await flush();
    const after = context.player.snapshot();
    assert.equal(after.status, 'loading');
    assert.equal(after.track?.title, 'Track 2');
    assert.equal(after.notice, null);
    assert.deepEqual(
      (await context.store.history.list(GUILD)).map((entry) => entry.track.title),
      ['Track 1'],
    );
    assert.deepEqual(await context.titles(), ['Track 3']);
  });

  it('holds when the voice stream reports the end too, and stops the stream there', async () => {
    const context = await player();
    const output = new FakeOutput();
    await context.player.attach(output);
    await playing(context);
    context.database.down = true;
    await context.clock.advance(SONG);
    await context.player.outputEnded(output.lastSession(), output);
    assert.equal(context.player.snapshot().status, 'paused');
    assert.equal(context.player.snapshot().notice, DATABASE_WAIT);
    assert.equal(output.calls.at(-1)?.kind, 'pause');
    context.database.down = false;
    context.waits.answer();
    await flush();
    assert.equal(context.player.snapshot().track?.title, 'Track 2');
  });

  it('puts a track of a looping queue back once, though the database stopped answering after it did', async () => {
    const context = await player();
    await context.player.setRepeat('queue');
    await playing(context);
    // The track goes back to the end of the loop; then writing its play fails.
    const add = context.store.history.add.bind(context.store.history);
    let failing = true;
    context.store.history.add = async (entry) => {
      if (failing) throw down();
      return add(entry);
    };
    await context.clock.advance(SONG);
    assert.equal(context.player.snapshot().notice, DATABASE_WAIT);
    assert.deepEqual(await context.titles(), ['Track 2', 'Track 3', 'Track 1']);
    failing = false;
    context.waits.answer();
    await flush();
    assert.equal(context.player.snapshot().track?.title, 'Track 2');
    // Once at the end, not twice.
    assert.deepEqual(await context.titles(), ['Track 3', 'Track 1']);
    assert.equal((await context.store.history.list(GUILD)).length, 1);
  });

  it('tells a person who plays on while it holds that the database does not answer, and moves on once it does', async () => {
    const context = await player();
    await playing(context);
    context.database.down = true;
    await context.clock.advance(SONG);
    await assert.rejects(context.player.resume(), (error) => error instanceof ConnectionError);
    assert.equal(context.player.snapshot().status, 'paused');
    assert.equal(context.player.snapshot().notice, DATABASE_WAIT);
    context.database.down = false;
    assert.equal(await context.player.resume(), true);
    assert.equal(context.player.snapshot().track?.title, 'Track 2');
    assert.equal(context.player.snapshot().notice, null);
  });

  it('holds on a track that could not be got ready, saying both, and moves past it once the database answers', async () => {
    const context = await player();
    assert.equal(await context.player.play(), true);
    context.database.down = true;
    context.media.last().reject(new Error('Video unavailable'));
    await flush();
    const held = context.player.snapshot();
    assert.equal(held.track?.title, 'Track 1');
    assert.equal(held.error, 'Track 1: the video is unavailable');
    assert.equal(held.notice, DATABASE_WAIT);
    // Its load's time limit does not fail it a second time meanwhile.
    await context.clock.advance(120_000);
    assert.equal(context.player.snapshot().error, 'Track 1: the video is unavailable');
    context.database.down = false;
    context.waits.answer();
    await flush();
    const after = context.player.snapshot();
    assert.equal(after.status, 'loading');
    assert.equal(after.track?.title, 'Track 2');
    assert.equal(after.error, 'Track 1: the video is unavailable');
    assert.equal(after.notice, null);
    assert.deepEqual(await context.titles(), ['Track 3']);
  });

  it('puts a track that failed back at the front once, though the database stopped answering as it did', async () => {
    // One track: its failure empties the queue, so the player stops and puts it back for later.
    const context = await player(1);
    assert.equal(await context.player.play(), true);
    const insert = context.store.queue.insert.bind(context.store.queue);
    let failing = true;
    context.store.queue.insert = async (...args) => {
      if (failing) throw down();
      return insert(...args);
    };
    context.media.last().reject(new Error('Video unavailable'));
    await flush();
    assert.equal(context.player.snapshot().notice, DATABASE_WAIT);
    failing = false;
    context.waits.answer();
    await flush();
    assert.equal(context.player.snapshot().status, 'idle');
    assert.deepEqual(await context.titles(), ['Track 1']);
  });

  it('goes on with a change whose state cannot be saved, and saves it once the database answers', async () => {
    const context = await player();
    await playing(context);
    context.database.down = true;
    assert.equal(await context.player.pause(), true);
    assert.equal(context.player.snapshot().status, 'paused');
    assert.equal(context.snapshots.at(-1)?.status, 'paused');
    // A checkpoint at the stop does not fail either.
    await context.player.checkpoint();
    context.database.down = false;
    context.waits.answer();
    await flush();
    const saved = (await context.store.playerState.all()).find((state) => state.guildId === GUILD);
    assert.equal(saved?.status, 'paused');
  });
});

describe('the bot, the votes, the rest, the voice and the live updates, while the database does not answer', () => {
  it('draws a card again once the database answers', async () => {
    const clock = new FakeClock();
    const waits = fakeOutage();
    let answering = false;
    const keeper = new CardKeeper({
      clock,
      // The card reads the vote's settings.
      render: (value) => {
        if (!answering) throw down();
        return { text: value.status } as never;
      },
      log,
      outage: waits.outage,
    } as ConstructorParameters<typeof CardKeeper>[0]);
    const edits: string[] = [];
    keeper.keep(GUILD, { lang: 'en', edit: async (payload) => void edits.push((payload as { text: string }).text) }, {
      text: 'playing',
    } as never);
    keeper.changed({ guildId: GUILD, status: 'paused' } as PlayerSnapshot);
    await clock.advance(0);
    assert.deepEqual(edits, []);
    assert.deepEqual(waits.whom, [`card ${GUILD}`]);
    answering = true;
    waits.answer();
    await clock.advance(5000);
    assert.deepEqual(edits, ['paused']);
  });

  it('counts a vote again once the database answers', async () => {
    const clock = new FakeClock();
    const { store } = await flakyStore(() => clock.now());
    const bus = new Bus();
    const lanes = new GuildLanes();
    const queue = new QueueService(store.queue, bus, lanes);
    const media = new FakeMedia();
    const players = new Players({
      lanes,
      queue,
      media,
      history: store.history,
      state: store.playerState,
      bus,
      clock,
      log,
      fetchTimeoutMs: 60_000,
    });
    const tracks = await addTracks(store, 2);
    await queue.add(
      GUILD,
      tracks.map((track) => track.id),
      'end',
      null,
    );
    await players.get(GUILD).play();
    media.finish(SONG);
    await flush();
    const waits = fakeOutage();
    // Whether votes apply is read from the server's settings, in the database.
    let answering = true;
    const people = new Set(['a', 'b', 'c']);
    const votes = new SkipVotes({
      lanes,
      players,
      bus,
      clock,
      log,
      applies: () => {
        if (!answering) throw down();
        return true;
      },
      listening: () => new Set(people),
      outage: waits.outage,
    } as ConstructorParameters<typeof SkipVotes>[0]);
    assert.equal((await votes.vote(GUILD, 'a')).skipped, false);
    // Two of three leave: the one vote left is enough, counted again a moment later, while the database is away.
    answering = false;
    people.delete('b');
    people.delete('c');
    bus.emit('people', { guildId: GUILD });
    await clock.advance(250);
    assert.equal(players.get(GUILD).snapshot().track?.title, 'Track 1');
    assert.deepEqual(waits.whom, [`votes ${GUILD}`]);
    answering = true;
    waits.answer();
    await clock.advance(250);
    assert.equal(players.get(GUILD).snapshot().track?.title, 'Track 2');
  });

  it('rests a server nobody hears once the database answers', async () => {
    const clock = new FakeClock();
    const waits = fakeOutage();
    let answering = false;
    // A player that plays to nobody, whose pause cannot be saved while the database is away.
    const state = { status: 'playing' as PlayerSnapshot['status'] };
    const one = {
      guildId: GUILD,
      snapshot: () => ({ guildId: GUILD, status: state.status }),
      rest: async () => {
        if (!answering) throw down();
        state.status = 'paused';
        return true;
      },
    };
    const rest = new Rest({
      lanes: new GuildLanes(),
      bus: new Bus(),
      players: { existing: () => one, all: () => [one] } as never,
      inVoice: () => false,
      listeners: () => 0,
      clock,
      afterMs: 120_000,
      log,
      outage: waits.outage,
    } as ConstructorParameters<typeof Rest>[0]);
    rest.start();
    await clock.advance(120_000);
    assert.equal(state.status, 'playing');
    assert.deepEqual(waits.whom, [`rest ${GUILD}`]);
    answering = true;
    waits.answer();
    await clock.advance(120_000);
    assert.equal(state.status, 'paused');
    rest.stop();
  });

  it('starts the voice stream again with its new sound once the database answers', async () => {
    const clock = new FakeClock();
    const waits = fakeOutage();
    let answering = true;
    let sound = { volume: 100, preset: 'off' as const };
    let streaming: typeof sound | null = { volume: 100, preset: 'off' };
    let restarts = 0;
    const voice = new VoiceManager({
      client: { guilds: { cache: new Map() } } as never,
      players: {
        get: () => ({
          restartOutputs: () => {
            restarts += 1;
            streaming = sound;
          },
          detach: () => {},
        }),
      } as never,
      ffmpeg: {} as never,
      log,
      idleMs: 0,
      clock,
      // The server's sound, from its settings in the database.
      sound: () => {
        if (!answering) throw down();
        return sound;
      },
      outage: waits.outage,
    } as ConstructorParameters<typeof VoiceManager>[0]);
    (voice as unknown as { joined: Map<string, unknown> }).joined.set(GUILD, {
      connection: { state: { status: 'ready' }, destroy: () => {} },
      output: { streamSound: () => streaming, soundPending: () => false },
      channelId: '1',
      name: 'Lounge',
    });
    // The first change is heard at once; the next, within the cooldown, waits for it to end.
    sound = { volume: 80, preset: 'off' };
    await voice.soundChanged(GUILD);
    await clock.advance(100);
    sound = { volume: 60, preset: 'off' };
    await voice.soundChanged(GUILD);
    assert.equal(restarts, 1);
    // The database goes away before the waiting change reads the sound.
    answering = false;
    await clock.advance(400);
    assert.equal(restarts, 1);
    assert.deepEqual(waits.whom, [`voice ${GUILD}`]);
    answering = true;
    waits.answer();
    await flush();
    assert.equal(restarts, 2);
    assert.deepEqual(streaming, { volume: 60, preset: 'off' });
  });

  it("sends a server's queue to its panels once the database answers", async () => {
    const waits = fakeOutage();
    let answering = true;
    const handlers = new Map<string, (payload: { guildId: string }) => unknown>();
    const bus = {
      on: (name: string, fn: (payload: { guildId: string }) => unknown) => handlers.set(name, fn),
      off: () => {},
      emit: () => {},
    };
    let version = 0;
    const hub = new EventHub({
      bus,
      actions: {
        nowPlaying: (context: { guildId: string }) => ({ guildId: context.guildId }),
        // The queue, from the database.
        queue: () => {
          if (!answering) throw down();
          return { items: [], version };
        },
        voiceChannels: () => ({ current: null, channels: [] }),
        skipVotes: () => ({ on: false, votes: 0, needed: 0, voted: false }),
        skipVoters: () => new Set<string>(),
        currentSound: () => ({ volume: 100, preset: 'off' }),
      },
      access: {
        context: async (_principal: unknown, guildId: string) => ({
          guildId,
          userId: null,
          mayControl: true,
          mayManage: false,
        }),
      },
      presenter: { player: (value: unknown) => value, queue: (value: unknown) => value },
      users: { get: (id: string) => ({ id, name: id, avatar: null }) },
      log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      queueVersion: () => version,
      limits: { total: 100, perLogin: 100, perAddress: 100 },
      queueEveryMs: 0,
      outage: waits.outage,
    } as unknown as ConstructorParameters<typeof EventHub>[0]);
    const sent: { type?: string; queue?: { version: number } }[] = [];
    const listeners = new Map<string, (data: unknown) => void>();
    const socket = {
      OPEN: 1,
      readyState: 1,
      bufferedAmount: 0,
      on: (name: string, fn: (data: unknown) => void) => listeners.set(name, fn),
      send: (data: Buffer) => sent.push(JSON.parse(data.toString('utf8'))),
      close: () => {},
      ping: () => {},
      terminate: () => {},
    };
    await hub.attach(socket as never, { principal: { kind: 'host' } } as never, { guild: GUILD });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    await settle();
    // A change of the queue, whose message is read a moment later, while the database is away.
    answering = false;
    version = 1;
    handlers.get('queue')?.({ guildId: GUILD });
    await settle();
    assert.equal(sent.filter((message) => message.type === 'queue').length, 0);
    assert.deepEqual(waits.whom, [`panels queue ${GUILD}`]);
    answering = true;
    waits.answer();
    await settle();
    assert.deepEqual(
      sent.filter((message) => message.type === 'queue').map((message) => message.queue?.version),
      [1],
    );
    hub.close();
  });

  it("keeps a track's file when its loudness cannot be written, and plays it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-outage-'));
    try {
      const clock = new FakeClock();
      const { store } = await flakyStore(() => clock.now());
      const [track] = await addTracks(store, 1);
      if (!track) throw new Error('no track');
      const cache = new MediaCache({ dir, maxBytes: 1024 ** 3, log });
      cache.init();
      // An ffmpeg that writes three seconds of Opus at once and measures its loudness.
      const ffmpeg = {
        fromYtDlp: (_ytdlp: unknown, _url: string, out: string) => {
          fs.writeFileSync(out, Buffer.concat([oggOpus(3), Buffer.alloc(1000)]));
          return Promise.resolve({ loudness: -14 });
        },
      } as unknown as Ffmpeg;
      const media = new Media({ cache, ytdlp: {} as YtDlp, ffmpeg, tracks: store.tracks, log, timeoutMs: 60_000 });
      store.tracks.setLoudness = async () => {
        throw down();
      };
      const ready = await media.prepare(track, new AbortController().signal);
      assert.equal(ready.durationMs, 3000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// One Ogg page as the length reader sees it, and a file of a few seconds of Opus made of them.
function oggPage(granule: bigint, payload: Buffer): Buffer {
  const header = Buffer.alloc(28);
  header.write('OggS', 0, 'latin1');
  header.writeBigUInt64LE(granule, 6);
  header[26] = 1;
  header[27] = payload.length;
  return Buffer.concat([header, payload]);
}
function oggOpus(seconds: number): Buffer {
  const head = Buffer.alloc(19);
  head.write('OpusHead', 0, 'latin1');
  return Buffer.concat([oggPage(0n, head), oggPage(BigInt(seconds * 48_000), Buffer.alloc(100))]);
}

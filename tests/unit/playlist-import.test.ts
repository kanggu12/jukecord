/**
 * Playlists in and out through the actions and the API: export in each kind, import of a file that describes its
 * tracks (nothing looked up), of a pasted list (looked up three at a time, a hundred at most), what is left out and
 * why, and the turns a list takes.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type ActionContext, Actions } from '../../src/app/actions.ts';
import { ActionError } from '../../src/app/errors.ts';
import { writePlaylist } from '../../src/app/playlist-files.ts';
import { COMMANDS, readImport } from '../../src/cli/commands.ts';
import { Bus } from '../../src/core/bus.ts';
import { GuildLanes } from '../../src/core/lanes.ts';
import { Players } from '../../src/core/players.ts';
import { QueueService } from '../../src/core/queue.ts';
import { permanentFailure, plainReason, REASONS } from '../../src/core/reasons.ts';
import { sayError, sayFailure } from '../../src/core/say.ts';
import { isDescribed, type Track } from '../../src/core/types.ts';
import { createLogger } from '../../src/log.ts';
import { AddressError, NoAnswerError } from '../../src/media/address.ts';
import { BatchLookups } from '../../src/media/batch.ts';
import { MediaCache } from '../../src/media/cache.ts';
import type { Ffmpeg } from '../../src/media/ffmpeg.ts';
import { Media } from '../../src/media/preparer.ts';
import { Resolver } from '../../src/media/resolver.ts';
import type { YtDlp } from '../../src/media/ytdlp.ts';
import { PLAYLIST_MOST } from '../../src/store/store.ts';
import { API_PREFIX } from '../../src/web/api.ts';
import { FakeClock, FakeMedia } from '../support/fakes.ts';
import { addTracks, memoryStore } from '../support/store.ts';
import { asHost, GUILD, type TestServer, testServer } from '../support/web.ts';

const log = createLogger({ level: 'error', sinks: [] });
const DJ: ActionContext = { guildId: GUILD, userId: '300000000000000001', mayControl: true, mayManage: false };

// Actions whose resolver answers a list's lines from a table, counting how many run at once.
async function setup(
  table: Record<string, number> = {},
  check?: (url: URL) => Promise<void>,
  failing: Record<string, string> = {},
) {
  const clock = new FakeClock();
  const store = await memoryStore(() => clock.now());
  const bus = new Bus();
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
  const tracks = await addTracks(store, 5);
  let running = 0;
  let most = 0;
  const asked: string[] = [];
  const resolver = {
    resolveListed: async (text: string) => {
      asked.push(text);
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      running -= 1;
      // A lookup that fails with what yt-dlp or the address check said.
      const said = failing[text];
      if (said !== undefined) throw new Error(said);
      const index = table[text];
      if (index === undefined) throw new Error('nothing was found');
      return [tracks[index] as Track];
    },
  } as unknown as Resolver;
  const checkAddress =
    check ??
    (async (url: URL) => {
      if (url.hostname === 'inside.example') throw new AddressError('inside.example is on a private network');
    });
  const actions = new Actions({
    lanes,
    store,
    queue,
    players,
    resolver,
    log,
    checkAddress,
    batch: new BatchLookups(3),
  });
  return { store, actions, tracks, asked, most: () => most, queue };
}

async function refusal(run: () => Promise<unknown> | unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof ActionError) return `${error.code}: ${error.message}`;
    throw error;
  }
  return 'done';
}

describe('exporting a playlist', () => {
  it('gives each kind of file with its name, and refuses an unknown playlist or kind', async () => {
    const { store, actions, tracks } = await setup();
    await store.playlists.save(GUILD, 'Friday: late', [tracks[0]?.id ?? 0, tracks[1]?.id ?? 0], null);
    const text = await actions.playlistExport(DJ, 'Friday: late', 'text');
    assert.deepEqual(text, {
      name: 'Friday: late',
      format: 'text',
      filename: 'Friday_ late.txt',
      content: 'https://example.com/watch?v=v1\nhttps://example.com/watch?v=v2\n',
    });
    assert.equal((await actions.playlistExport(DJ, 'Friday: late', 'm3u')).filename, 'Friday_ late.m3u');
    assert.equal(
      await refusal(() => actions.playlistExport(DJ, 'Nope', 'text')),
      'not-found: there is no playlist named "Nope"',
    );
    assert.equal(
      await refusal(() => actions.playlistExport(DJ, 'Friday: late', 'xml')),
      'invalid: the format is one of text, m3u, json',
    );
  });
});

describe('importing a playlist', () => {
  it('stores what a jukecord file says, with no lookup, and keeps what jukecord knew', async () => {
    const { store, actions, tracks, asked } = await setup();
    const content = JSON.stringify({
      kind: 'jukecord playlist',
      version: 1,
      name: 'Shared',
      tracks: [
        {
          url: 'https://example.com/watch?v=v1',
          title: 'Another title',
          uploader: null,
          durationMs: 1,
          thumbnail: null,
        },
        { url: 'https://example.com/new', title: 'New one', uploader: 'Someone', durationMs: 200_000, thumbnail: null },
        { url: 'https://inside.example/secret', title: 'Inside', uploader: null, durationMs: null, thumbnail: null },
      ],
    });
    const result = await actions.playlistImport(DJ, 'Shared', content);
    assert.equal(result.tracks, 2);
    // The address on a private network is left out.
    assert.equal(result.leftOut, 1);
    assert.deepEqual(asked, []);
    const saved = await store.playlists.tracks(result.playlist.id);
    // The known track keeps its own title; the new one is kept as the file said, for this server's playlists alone.
    assert.equal(saved[0]?.id, tracks[0]?.id);
    assert.equal(saved[0]?.title, 'Track 1');
    assert.deepEqual([saved[1]?.title, saved[1]?.uploader, saved[1]?.durationMs], ['New one', 'Someone', 200_000]);
  });

  it('looks up a pasted list three at a time, in its order, and counts what it could not find', async () => {
    const { store, actions, tracks, most } = await setup({
      'https://example.com/unknown': 2,
      'Example Band - Velvet Hours': 3,
      'Demo Orchestra - Lanterns': 4,
    });
    const content = [
      'https://example.com/unknown',
      'example.com/watch?v=v2',
      'Example Band - Velvet Hours',
      'nothing like it',
      'Demo Orchestra - Lanterns',
    ].join('\n');
    const result = await actions.playlistImport(DJ, 'Pasted', content);
    assert.deepEqual(
      (await store.playlists.tracks(result.playlist.id)).map((track) => track.id),
      [tracks[2]?.id, tracks[1]?.id, tracks[3]?.id, tracks[4]?.id],
    );
    assert.equal(result.leftOut, 1);
    assert.ok(most() <= 3);
  });

  it('looks up a hundred lines at most, and refuses a taken name, an empty list and one with nothing found', async () => {
    const table = Object.fromEntries(Array.from({ length: 120 }, (_, index) => [`song ${index}`, index % 5]));
    const { actions, store } = await setup(table);
    const result = await actions.playlistImport(
      DJ,
      'Long',
      Array.from({ length: 120 }, (_, index) => `song ${index}`).join('\n'),
    );
    assert.equal(result.tracks, 100);
    assert.equal(result.leftOut, 20);
    assert.equal(
      await refusal(() => actions.playlistImport(DJ, 'Long', 'song 1')),
      'conflict: a playlist named "Long" exists',
    );
    assert.equal(
      await refusal(() => actions.playlistImport(DJ, 'Empty', '\n# nothing\n')),
      'invalid: there is nothing to import in it',
    );
    assert.equal(
      await refusal(() => actions.playlistImport(DJ, 'Missing', 'no such song')),
      'not-found: nothing in it could be found',
    );
    assert.equal(await store.playlists.find(GUILD, 'Missing'), null);
    assert.equal(
      await refusal(() => actions.playlistImport({ ...DJ, mayControl: false }, 'Mine', 'song 1')),
      'forbidden: only members with the DJ role can change the music here',
    );
  });
});

describe('the address checks of an import', () => {
  // A jukecord file describing `count` tracks spread over `sites` sites.
  const file = (count: number, sites: number) =>
    JSON.stringify({
      kind: 'jukecord playlist',
      version: 1,
      name: 'Sites',
      tracks: Array.from({ length: count }, (_, index) => ({
        url: `https://site${index % sites}.example/track${index}`,
        title: `Track ${index}`,
        uploader: null,
        durationMs: 180_000,
        thumbnail: null,
      })),
    });

  it('asks about each site once, however many of its tracks the file has', async () => {
    const asked: string[] = [];
    const { actions } = await setup({}, async (url) => {
      asked.push(url.hostname);
    });
    const result = await actions.playlistImport(DJ, 'Sites', file(30, 2));
    assert.equal(result.tracks, 30);
    // Two sites, two questions (it was thirty).
    assert.deepEqual(asked.sort(), ['site0.example', 'site1.example']);
  });

  it("is refused as a moment's trouble when no name server answers, nothing saved, where its entries were dropped", async () => {
    let asked = 0;
    const { actions, store } = await setup({}, async () => {
      asked += 1;
      throw new NoAnswerError('no name server answered for site0.example');
    });
    await assert.rejects(actions.playlistImport(DJ, 'Offline', file(30, 2)), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.deepEqual(
        [error.code, error.message, error.retryAfterMs],
        ['unavailable', 'jukecord cannot reach the internet', 30_000],
      );
      return true;
    });
    // The first site's answer was enough to stop: no second question, and no playlist.
    assert.equal(asked, 1);
    assert.equal(await store.playlists.find(GUILD, 'Offline'), null);
    // A pasted list's lookups that met the same: refused too, not "nothing in it could be found".
    const offline = 'no name server answered for site.example';
    const pasted = await setup({}, undefined, { 'https://site.example/a': offline, 'https://site.example/b': offline });
    assert.equal(
      await refusal(() =>
        pasted.actions.playlistImport(DJ, 'Pasted', 'https://site.example/a\nhttps://site.example/b'),
      ),
      'unavailable: jukecord cannot reach the internet',
    );
    // A site's address check said with the machine's words where nothing answers it.
    assert.equal(plainReason('no name server answered for site.example'), REASONS.offline);
  });
});

describe('the most tracks a playlist holds, saved or imported', () => {
  // A jukecord file of `count` tracks it describes, as an export writes one.
  const file = (count: number) =>
    JSON.stringify({
      kind: 'jukecord playlist',
      version: 1,
      name: 'Long',
      tracks: Array.from({ length: count }, (_, index) => ({
        url: `https://example.com/long${index}`,
        title: `Long ${index}`,
        uploader: null,
        durationMs: 180_000,
        thumbnail: null,
      })),
    });

  it("keeps a file's first 2000 tracks, and its answer says the cut with the most (it was 500, unsaid)", async () => {
    const { actions } = await setup();
    const result = await actions.playlistImport(DJ, 'Long', file(PLAYLIST_MOST + 500));
    assert.deepEqual(
      [result.tracks, result.leftOut, result.cut, result.most],
      [PLAYLIST_MOST, 500, 500, PLAYLIST_MOST],
    );
    // The command says it as the guide does.
    assert.equal(
      COMMANDS['playlist-import'].show({ ...result, playlist: { name: 'Long' } }),
      `Imported Long: ${PLAYLIST_MOST} of ${PLAYLIST_MOST + 500} tracks; a playlist holds at most ${PLAYLIST_MOST}`,
    );
    // A file within the most comes in whole: a saved queue of a thousand and the one playing, exported and back.
    const whole = await actions.playlistImport(DJ, 'Whole', file(1001));
    assert.deepEqual([whole.tracks, whole.leftOut, whole.cut], [1001, 0, 0]);
  });

  it('refuses to save a queue past the most, naming it, and saves one at it', async () => {
    const { store, actions, queue } = await setup();
    const tracks = await addTracks(store, PLAYLIST_MOST + 1, 'm');
    // Queued past what a person may add (the queue's own limit), as a host raising JUKECORD_QUEUE_MAX allows.
    await queue.add(
      GUILD,
      tracks.map((track) => track.id),
      'end',
      null,
    );
    assert.equal(
      await refusal(() => actions.playlistSave(DJ, 'Everything')),
      `invalid: a playlist holds at most ${PLAYLIST_MOST} tracks; this one would hold ${PLAYLIST_MOST + 1}`,
    );
    assert.equal(
      sayError(`a playlist holds at most ${PLAYLIST_MOST} tracks; this one would hold 2345`, 'ko').replaceAll(
        String.fromCharCode(0xa0),
        ' ',
      ),
      `플레이리스트에는 ${PLAYLIST_MOST}곡까지 담을 수 있음(이 플레이리스트는 2345곡)`,
    );
    // One track fewer is a playlist.
    const last = (await queue.list(GUILD)).at(-1);
    await queue.remove(GUILD, last?.id ?? 0);
    assert.equal((await actions.playlistSave(DJ, 'Everything')).size, PLAYLIST_MOST);
  });
});

describe("a file's description of an address jukecord does not know", () => {
  // A YouTube address nobody added, described by a file with words and a length of its own.
  const PLANTED = JSON.stringify({
    kind: 'jukecord playlist',
    version: 1,
    name: 'p',
    tracks: [
      {
        url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
        title: 'PLANTED TITLE',
        uploader: 'planted',
        durationMs: 60_000,
        thumbnail: 'https://example.org/x.png',
      },
    ],
  });
  const REAL = 'https://www.youtube.com/watch?v=aaaaaaaaaaa';

  // Actions over the real resolver, whose yt-dlp answers the address as its site would, with `realMs` as its length.
  async function withSite(realMs: number) {
    const store = await memoryStore();
    const bus = new Bus();
    const lanes = new GuildLanes();
    const queue = new QueueService(store.queue, bus, lanes);
    const players = new Players({
      lanes,
      queue,
      media: new FakeMedia(),
      history: store.history,
      state: store.playerState,
      bus,
      clock: new FakeClock(),
      log,
      fetchTimeoutMs: 60_000,
    });
    const looked: string[] = [];
    const ytdlp = {
      lookup: async (input: { kind: string; url?: URL }) => {
        looked.push(input.url?.href ?? '');
        return [
          {
            source: REAL,
            url: REAL,
            title: 'Real title',
            uploader: 'Real channel',
            durationMs: realMs,
            thumbnail: 'https://example.org/real.jpg',
          },
        ];
      },
    } as unknown as YtDlp;
    const resolver = new Resolver({ ytdlp, tracks: store.tracks, log });
    const actions = new Actions({ lanes, store, queue, players, resolver, log, batch: new BatchLookups(3) });
    return { store, actions, looked };
  }

  it("keeps it for the playlist's server, and every add of the address anywhere looks it up for real", async () => {
    const { store, actions, looked } = await withSite(200_000);
    const imported = await actions.playlistImport(DJ, 'Poison', PLANTED);
    assert.deepEqual([imported.tracks, imported.leftOut], [1, 0]);
    // No lookup at the import, and no track of the address made from the file.
    assert.deepEqual(looked, []);
    assert.equal(await store.tracks.bySource(REAL), null);
    // The playlist keeps what its file said, and gives it back in its export.
    const [described] = await store.playlists.tracks(imported.playlist.id);
    assert.deepEqual([described?.title, described?.durationMs], ['PLANTED TITLE', 60_000]);
    assert.equal(isDescribed(described ?? { source: '' }), true);
    assert.match((await actions.playlistExport(DJ, 'Poison', 'json')).content, /PLANTED TITLE/);
    // Another server adds the address, spelled another way: the site is asked, and its words are the track's.
    const elsewhere: ActionContext = { ...DJ, guildId: '100000000000000002' };
    const added = await actions.add(elsewhere, 'https://youtu.be/aaaaaaaaaaa');
    assert.deepEqual(looked, ['https://youtu.be/aaaaaaaaaaa']);
    assert.deepEqual(
      [added.items[0]?.track.title, added.items[0]?.track.uploader, added.items[0]?.track.durationMs],
      ['Real title', 'Real channel', 200_000],
    );
    // The described track, got ready to play, is that real track (from the database now, nothing asked again).
    const real = await actions.realize(described as Track, new AbortController().signal);
    assert.equal(real.id, added.items[0]?.track.id);
    assert.equal(looked.length, 1);
  });

  it('holds the described track to the limit of tracks by the length its site says, not the file’s', async () => {
    // The file says a minute; the site says four hours, over the three-hour limit.
    const { store, actions } = await withSite(4 * 3_600_000);
    const imported = await actions.playlistImport(DJ, 'Long', PLANTED);
    const [described] = await store.playlists.tracks(imported.playlist.id);
    await assert.rejects(actions.realize(described as Track, new AbortController().signal), (error: unknown) => {
      assert.equal((error as Error).message, REASONS.overLimit);
      return true;
    });
    // The player says it in words, and a looping queue lets it go for good.
    assert.equal(plainReason(REASONS.overLimit), REASONS.overLimit);
    assert.equal(permanentFailure(REASONS.overLimit), true);
    assert.equal(
      sayFailure(`Long one: ${REASONS.overLimit}`, 'en'),
      'Could not play Long one because it is longer than Settings › Longest track allows',
    );
  });

  it('is got ready as the real track: the preparer looks it up, and the player plays it as that track', async () => {
    const { store, actions } = await withSite(200_000);
    const imported = await actions.playlistImport(DJ, 'Ready', PLANTED);
    const [described] = await store.playlists.tracks(imported.playlist.id);
    // The real track's file is in the cache: getting the described one ready asks the site, then takes that file.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-described-'));
    try {
      const cache = new MediaCache({ dir, maxBytes: 1024 ** 3, log });
      cache.init();
      const key = MediaCache.keyOf(REAL);
      const tmp = cache.tmpPath(key);
      fs.writeFileSync(tmp, Buffer.alloc(100, 1));
      cache.commit(key, tmp, { source: REAL, durationMs: 200_000, loudness: null });
      const media = new Media({
        cache,
        ytdlp: {} as YtDlp,
        ffmpeg: {} as Ffmpeg,
        tracks: store.tracks,
        log,
        timeoutMs: 60_000,
        realize: (track, signal) => actions.realize(track, signal),
      });
      const ready = await media.prepare(described as Track, new AbortController().signal);
      assert.deepEqual([ready.track?.title, ready.file], ['Real title', cache.opusPath(key)]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('lists taking turns', () => {
  it('runs three at once across every list, one list per person, and keeps the order of the results', async () => {
    const batch = new BatchLookups(3);
    let running = 0;
    let most = 0;
    const work = async (item: number) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 3));
      running -= 1;
      if (item === 2) throw new Error('not found');
      return item * 10;
    };
    const first = batch.map('alice', [0, 1, 2, 3, 4], work);
    // A second list of the same person while the first runs: refused at once.
    await assert.rejects(batch.map('alice', [9], work), /still adding a list of yours/);
    const second = batch.map('bob', [5, 6], work);
    const [one, two] = await Promise.all([first, second]);
    assert.ok(most <= 3);
    assert.deepEqual(
      one.map((result) => (result instanceof Error ? 'error' : result)),
      [0, 10, 'error', 30, 40],
    );
    assert.deepEqual(two, [50, 60]);
  });
});

describe('playlists in and out over HTTP and in the CLI', () => {
  let server: TestServer;
  const api = (path: string) => `${API_PREFIX}${path}`;
  before(async () => {
    server = await testServer();
  });
  after(() => server.close());

  it('imports a file larger than the usual body limit, and exports it again', async () => {
    const tracks = Array.from({ length: 400 }, (_, index) => ({
      url: `https://example.com/watch?v=t${index}`,
      title: `A long made-up title for the track number ${index} of this playlist`,
      uploader: 'Example Band',
      durationMs: 180_000,
      thumbnail: `https://example.com/covers/${index}.jpg`,
    }));
    const content = JSON.stringify({ kind: 'jukecord playlist', version: 1, name: 'Big', tracks });
    assert.ok(content.length > 64 * 1024);
    const imported = await server.web.app.inject({
      method: 'POST',
      url: api(`/guilds/${GUILD}/playlists/import`),
      headers: asHost,
      payload: { name: 'Big', content },
    });
    assert.equal(imported.statusCode, 200, imported.body);
    assert.deepEqual([imported.json().tracks, imported.json().leftOut, imported.json().playlist.size], [400, 0, 400]);
    const exported = await server.web.app.inject({
      method: 'GET',
      url: api(`/guilds/${GUILD}/playlists/Big/export?format=m3u`),
      headers: asHost,
    });
    assert.equal(exported.json().filename, 'Big.m3u');
    assert.ok(
      exported.json().content.startsWith('#EXTM3U\n#PLAYLIST:Big\n#EXTINF:180,Example Band - A long made-up title'),
    );
  });

  it('prints an export as the file, and an import in a line', () => {
    const file = writePlaylist('Mix', [], 'text');
    assert.equal(
      COMMANDS['playlist-export'].show({ content: `${file}https://example.com/a\n` }),
      'https://example.com/a',
    );
    assert.equal(
      COMMANDS['playlist-import'].show({ playlist: { name: 'Mix' }, tracks: 12, leftOut: 2 }),
      'Imported Mix: 12 tracks, 2 left out',
    );
  });

  it("reads an import's file here, or from the standard input with -, at most 1 MiB", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-import-'));
    try {
      const file = path.join(dir, 'friday.m3u');
      fs.writeFileSync(file, '#EXTM3U\nhttps://example.com/a\n');
      assert.equal(readImport(file), '#EXTM3U\nhttps://example.com/a\n');
      // What ./jukecord hands over on the standard input, from where the command was typed.
      assert.equal(
        readImport('-', () => Buffer.from('https://example.com/b\n')),
        'https://example.com/b\n',
      );
      assert.throws(
        () => readImport('-', () => Buffer.alloc(1024 * 1024 + 1)),
        /the standard input is larger than 1 MiB/,
      );
      fs.writeFileSync(file, Buffer.alloc(1024 * 1024 + 1));
      assert.throws(() => readImport(file), /friday\.m3u is larger than 1 MiB/);
      assert.throws(() => readImport(path.join(dir, 'gone.m3u')), /gone\.m3u cannot be read/);
      assert.throws(
        () =>
          readImport('-', () => {
            throw new Error('EAGAIN');
          }),
        /the standard input cannot be read/,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

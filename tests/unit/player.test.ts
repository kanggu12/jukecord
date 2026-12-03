import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Bus } from '../../src/core/bus.ts';
import { firstVersion } from '../../src/core/clock.ts';
import { GuildLanes } from '../../src/core/lanes.ts';
import { fetchLimitMs, listened, Player, type PlayerSnapshot } from '../../src/core/player.ts';
import { QueueService } from '../../src/core/queue.ts';
import { createLogger, MemorySink } from '../../src/log.ts';
import { FakeClock, FakeMedia, FakeOutput, flush } from '../support/fakes.ts';
import { addTracks, memoryStore } from '../support/store.ts';

const GUILD = '100000000000000001';
const SONG = 180_000;

// A player over an in-memory database with three queued tracks, a fake clock and a fake media preparer.
async function setup(options: { fetchTimeoutMs?: number; queued?: number } = {}) {
  const clock = new FakeClock();
  const store = await memoryStore(() => clock.now());
  const bus = new Bus();
  const lanes = new GuildLanes();
  const queue = new QueueService(store.queue, bus, lanes);
  const media = new FakeMedia();
  const sink = new MemorySink();
  const snapshots: PlayerSnapshot[] = [];
  bus.on('player', (snapshot) => snapshots.push(snapshot));
  const player = new Player({
    lanes,
    guildId: GUILD,
    queue,
    media,
    history: store.history,
    state: store.playerState,
    bus,
    clock,
    log: createLogger({ level: 'debug', sinks: [sink] }),
    fetchTimeoutMs: options.fetchTimeoutMs ?? 60_000,
  });
  const tracks = await addTracks(store, options.queued ?? 3);
  await queue.add(
    GUILD,
    tracks.map((track) => track.id),
    'end',
    'u1',
  );
  return { clock, store, bus, queue, media, sink, snapshots, player, tracks, lanes };
}

// Starts the first track and lets it get ready.
async function startPlaying(context: Awaited<ReturnType<typeof setup>>, durationMs = SONG): Promise<void> {
  assert.equal(await context.player.play(), true);
  context.media.finish(durationMs);
  await flush();
  assert.equal(context.player.snapshot().status, 'playing');
}

describe('Player', () => {
  it('stays idle when there is nothing to play', async () => {
    const context = await setup({ queued: 0 });
    assert.equal(await context.player.play(), false);
    assert.equal(context.player.snapshot().status, 'idle');
  });

  it('loads the first track, plays it, and follows the clock', async () => {
    const context = await setup();
    const output = new FakeOutput();
    await context.player.attach(output);
    await context.player.play();
    assert.equal(context.player.snapshot().status, 'loading');
    assert.equal(context.media.last().track.title, 'Track 1');
    // Taken out of the queue when it became current.
    assert.equal(await context.queue.size(GUILD), 2);
    context.media.finish(SONG);
    await flush();
    assert.equal(context.player.snapshot().status, 'playing');
    assert.deepEqual(output.of('start'), [
      { kind: 'start', offsetMs: 0, session: output.lastSession(), file: '/cache/1.opus' },
    ]);
    await context.clock.advance(10_000);
    assert.equal(context.player.snapshot().positionMs, 10_000);
    // Each change produced one snapshot with a growing version, counted from the clock when the player was made.
    const versions = context.snapshots.map((snapshot) => snapshot.version);
    const first = firstVersion(Date.UTC(2026, 10, 11)) + 1;
    assert.deepEqual(
      versions,
      versions.map((_, index) => first + index),
    );
  });

  it("counts its snapshots from the clock, so a later start's are above an earlier one's", async () => {
    const context = await setup();
    await startPlaying(context);
    for (let i = 0; i < 20; i += 1) await context.player.seek(i * 1000);
    const before = context.player.snapshot().version;
    // jukecord starts again a second later: a new player of the same server.
    await context.clock.advance(1000);
    const again = new Player({
      lanes: context.lanes,
      guildId: GUILD,
      queue: context.queue,
      media: new FakeMedia(),
      history: context.store.history,
      state: context.store.playerState,
      bus: context.bus,
      clock: context.clock,
      log: createLogger({ level: 'error', sinks: [] }),
      fetchTimeoutMs: 60_000,
    });
    assert.equal(again.snapshot().version > before, true);
  });

  it('moves on by the clock at the end when no output is attached (browser-only)', async () => {
    const context = await setup();
    await startPlaying(context);
    await context.clock.advance(SONG);
    assert.equal(context.player.snapshot().status, 'loading');
    assert.equal(context.media.last().track.title, 'Track 2');
    const [entry] = await context.store.history.list(GUILD);
    assert.equal(entry?.track.title, 'Track 1');
    assert.equal(entry?.playedMs, SONG);
  });

  it('counts the time a track really played, not the place a seek took it to', async () => {
    const context = await setup();
    await startPlaying(context);
    const list = async () =>
      (await context.store.history.list(GUILD)).map((entry) => [entry.track.title, entry.playedMs]);
    // Put far into the track and skipped a moment later: no listen.
    await context.player.seek(90_000);
    await context.clock.advance(2000);
    await context.player.skip();
    assert.deepEqual(await list(), []);
    // Twenty seconds, back to its start, and twenty more: forty heard, though its place is at twenty.
    context.media.finish(SONG);
    await flush();
    await context.clock.advance(20_000);
    await context.player.seek(0);
    await context.clock.advance(20_000);
    await context.player.skip();
    assert.deepEqual(await list(), [['Track 2', 40_000]]);
  });

  it('counts a play sought past its end while it got ready, which starts from the top', async () => {
    const context = await setup();
    const [first] = await addTracks(context.store, 1);
    assert.ok(first);
    // A length no site said: any place is taken until the file says how long it is.
    await context.player.restore({ ...first, durationMs: null }, 'u1', 0);
    await context.player.seek(900_000);
    context.media.finish(SONG);
    await flush();
    await context.player.resume();
    assert.equal(context.player.snapshot().positionMs, 0);
    await context.clock.advance(100_000);
    await context.player.stop();
    assert.deepEqual(
      (await context.store.history.list(GUILD)).map((entry) => entry.playedMs),
      [100_000],
    );
  });

  it('says the length its file measured as the track’s, as the database keeps it, once the track is ready', async () => {
    const context = await setup({ queued: 0 });
    // A direct link to a file, or a site that says no length: none known when it was queued (play now does the same).
    const unknown = await context.store.tracks.upsert({
      source: 'https://example.com/tone.ogg',
      url: 'https://example.com/tone.ogg',
      title: 'tone',
      uploader: null,
      durationMs: null,
      thumbnail: null,
    });
    await context.queue.add(GUILD, [unknown.id], 'next', 'u1');
    await context.player.play();
    assert.equal(context.player.snapshot().track?.durationMs, null);
    context.media.finish(SONG + 0.4);
    await flush();
    // The track it plays, in every answer and live update: the file's length, as the queue reads it from the database.
    assert.equal(context.player.snapshot().track?.durationMs, SONG);
    assert.equal(context.snapshots.at(-1)?.track?.durationMs, SONG);
    assert.equal(context.player.snapshot().durationMs, SONG + 0.4);
  });

  it('moves on when the output reports the end, and ignores reports from an older session', async () => {
    const context = await setup();
    const output = new FakeOutput();
    await context.player.attach(output);
    await startPlaying(context);
    const first = output.lastSession();
    // A seek restarts the output with a new session; an "ended" from the old stream must not skip the song.
    await context.player.seek(30_000);
    await context.player.outputEnded(first);
    assert.equal(context.player.snapshot().status, 'playing');
    // The current stream's end, at the end of the track.
    await context.clock.advance(SONG - 30_000);
    await context.player.outputEnded(output.lastSession(), output);
    assert.equal(context.player.snapshot().status, 'loading');
    assert.equal(context.media.last().track.title, 'Track 2');
  });

  it('restarts an output that stops early, twice at most, and lets the clock end the track', async () => {
    const context = await setup();
    const output = new FakeOutput();
    await context.player.attach(output);
    await startPlaying(context);
    // The stream breaks a minute in (a file gone, ffmpeg dead): the track goes on, the output starts again there.
    await context.clock.advance(60_000);
    await context.player.outputEnded(output.lastSession(), output);
    assert.equal(context.player.snapshot().status, 'playing');
    assert.equal(context.player.snapshot().track?.title, 'Track 1');
    assert.equal(output.of('start').length, 2);
    await context.player.outputEnded(output.lastSession(), output);
    await context.player.outputEnded(output.lastSession(), output);
    // Two restarts, then no more: a broken output cannot make the queue fly by.
    assert.equal(output.of('start').length, 3);
    assert.equal(context.player.snapshot().track?.title, 'Track 1');
    // The clock ends the track when it is over (with the grace period an output gets).
    await context.clock.advance(SONG);
    assert.equal(context.media.last().track.title, 'Track 2');
  });

  it('waits a grace period for the output before ending by the clock', async () => {
    const context = await setup();
    const output = new FakeOutput();
    await context.player.attach(output);
    await startPlaying(context);
    await context.clock.advance(SONG);
    assert.equal(context.player.snapshot().status, 'playing');
    await context.clock.advance(5_000);
    assert.equal(context.player.snapshot().status, 'loading');
    assert.ok(context.sink.records.some((record) => record.msg.includes('no output reported the end')));
  });

  it('pauses and resumes at the same place', async () => {
    const context = await setup();
    const output = new FakeOutput();
    await context.player.attach(output);
    await startPlaying(context);
    await context.clock.advance(20_000);
    assert.equal(await context.player.pause(), true);
    assert.equal(await context.player.pause(), false);
    await context.clock.advance(60_000);
    // The position does not move while paused, and the end timer does not fire.
    assert.equal(context.player.snapshot().positionMs, 20_000);
    assert.equal(await context.player.resume(), true);
    assert.deepEqual(
      output.calls.map((call) => call.kind),
      ['start', 'pause', 'resume'],
    );
    await context.clock.advance(SONG - 20_000 + 5_000);
    assert.equal(context.media.last().track.title, 'Track 2');
  });

  it('runs the first seek at once and merges the ones that follow within the cooldown', async () => {
    const context = await setup();
    const output = new FakeOutput();
    await context.player.attach(output);
    await startPlaying(context);
    await context.player.seek(10_000);
    await context.player.seek(20_000);
    await context.player.seek(30_000);
    assert.deepEqual(
      output.of('start').map((call) => (call.kind === 'start' ? call.offsetMs : -1)),
      [0, 10_000],
    );
    // One that waits is where the player will be, so its answer says its own place, not the one before it.
    assert.equal(context.player.snapshot().positionMs, 30_000);
    await context.clock.advance(400);
    assert.deepEqual(
      output.of('start').map((call) => (call.kind === 'start' ? call.offsetMs : -1)),
      [0, 10_000, 30_000],
    );
    // Seeks stay inside the track.
    await context.clock.advance(1000);
    await context.player.seek(SONG + 50_000);
    assert.equal(context.player.snapshot().positionMs, SONG - 500);
  });

  it('moves the place while paused and restarts the output there on resume', async () => {
    const context = await setup();
    const output = new FakeOutput();
    await context.player.attach(output);
    await startPlaying(context);
    await context.player.pause();
    await context.player.seek(90_000);
    await context.player.resume();
    assert.deepEqual(
      output.calls.map((call) => (call.kind === 'start' ? `start@${call.offsetMs}` : call.kind)),
      ['start@0', 'pause', 'stop', 'start@90000'],
    );
  });

  it('records a skip after a real listen, 30 s or half a short track, but not one in the first seconds', async () => {
    const context = await setup({ queued: 5 });
    // Skipped after half a second, and after two (which counted as played): neither is a listen.
    await startPlaying(context);
    await context.clock.advance(500);
    await context.player.skip();
    context.media.finish(SONG);
    await flush();
    await context.clock.advance(2000);
    await context.player.skip();
    // A moment short of 30 s is not one either; 30 s is.
    context.media.finish(SONG);
    await flush();
    await context.clock.advance(29_999);
    await context.player.skip();
    context.media.finish(SONG);
    await flush();
    await context.clock.advance(30_000);
    await context.player.skip();
    // A track shorter than a minute counts at its half: a 40 s one at 20 s.
    context.media.finish(40_000);
    await flush();
    await context.clock.advance(20_000);
    await context.player.skip();
    assert.deepEqual(
      (await context.store.history.list(GUILD)).map((entry) => [entry.track.title, entry.playedMs]),
      [
        ['Track 5', 20_000],
        ['Track 4', 30_000],
      ],
    );
  });

  it('counts a play from 30 s, or half of a track shorter than a minute', () => {
    assert.equal(listened(29_999, 180_000), false);
    assert.equal(listened(30_000, 180_000), true);
    // A length not known (a live stream): 30 s.
    assert.equal(listened(29_999, null), false);
    assert.equal(listened(30_000, null), true);
    // Shorter than a minute: half of it, so one played to its end always counts.
    assert.equal(listened(9_999, 20_000), false);
    assert.equal(listened(10_000, 20_000), true);
    assert.equal(listened(1_000, 2_000), true);
    // A minute exactly: 30 s, as half of it is.
    assert.equal(listened(29_999, 60_000), false);
  });

  it('plays a track a playlist file described as the real track its fetch found', async () => {
    const context = await setup();
    assert.equal(await context.player.play(), true);
    // The track was a file's description; getting it ready looked it up, and found the address's own track.
    const described = context.media.last().track;
    const real = await context.store.tracks.upsert({
      source: 'https://example.com/watch?v=real',
      url: 'https://example.com/watch?v=real',
      title: 'Real title',
      uploader: 'Real channel',
      durationMs: SONG,
      thumbnail: null,
    });
    context.media.last().resolve({ file: '/cache/real.opus', durationMs: SONG, track: real });
    await flush();
    assert.deepEqual(
      [context.player.snapshot().status, context.player.snapshot().track?.title],
      ['playing', 'Real title'],
    );
    assert.notEqual(described.id, real.id);
    // Its play goes into the history as the real track.
    await context.clock.advance(SONG);
    const [entry] = await context.store.history.list(GUILD);
    assert.equal(entry?.track.id, real.id);
  });

  it('abandons a fetch that is skipped and does not let its late result start playing', async () => {
    const context = await setup();
    await context.player.play();
    const first = context.media.last();
    await context.player.skip();
    assert.equal(first.signal.aborted, true);
    // A result arriving after the skip changes nothing.
    first.resolve({ file: '/cache/late.opus', durationMs: SONG });
    await flush();
    assert.equal(context.player.snapshot().track?.title, 'Track 2');
    assert.equal(context.player.snapshot().status, 'loading');
    assert.equal((await context.store.history.list(GUILD)).length, 0);
  });

  it('skips a track that fails, says why, and does not record it', async () => {
    const context = await setup();
    await context.player.play();
    context.media.last().reject(new Error('Video unavailable'));
    await flush();
    const snapshot = context.player.snapshot();
    assert.equal(snapshot.track?.title, 'Track 2');
    // A short reason for people (core/reasons.ts); the full text went to the log.
    assert.equal(snapshot.error, 'Track 1: the video is unavailable');
    // The error clears when the next track starts.
    context.media.finish(SONG);
    await flush();
    assert.equal(context.player.snapshot().error, null);
  });

  it('gives up on a fetch that takes longer than the timeout, which grows with the track', async () => {
    const context = await setup({ fetchTimeoutMs: 10_000 });
    await context.player.play();
    const first = context.media.last();
    const limit = fetchLimitMs(10_000, first.track.durationMs);
    // A tenth of the track's length on top of the base limit.
    assert.equal(limit, 10_000 + Math.round((first.track.durationMs ?? 0) / 10));
    await context.clock.advance(limit - 1);
    assert.equal(first.signal.aborted, false);
    await context.clock.advance(1);
    assert.equal(first.signal.aborted, true);
    assert.equal(context.player.snapshot().track?.title, 'Track 2');
    assert.equal(context.player.snapshot().error, 'Track 1: getting it took too long');
  });

  it('stops after three tracks in a row fail, leaving the rest of the queue alone', async () => {
    const context = await setup({ queued: 5 });
    await context.player.play();
    for (let i = 0; i < 3; i += 1) {
      context.media.last().reject(new Error('Sign in to confirm you’re not a bot'));
      await flush();
    }
    const snapshot = context.player.snapshot();
    assert.equal(snapshot.status, 'idle');
    assert.equal(snapshot.error, 'Track 3: YouTube is refusing this server for now');
    // The three tracks are back at the front, in order, before the two never tried: the cause was not them.
    assert.deepEqual(
      (await context.queue.list(GUILD)).map((item) => item.track.title),
      ['Track 1', 'Track 2', 'Track 3', 'Track 4', 'Track 5'],
    );
  });

  it('puts back the tracks of a queue that ran out on failures, as three failures in a row do', async () => {
    for (const queued of [1, 2]) {
      const context = await setup({ queued });
      await context.player.play();
      for (let i = 0; i < queued; i += 1) {
        context.media.last().reject(new Error('Temporary failure in name resolution'));
        await flush();
      }
      // An outage with one or two tracks queued: they wait at the front, in order, instead of being thrown away.
      assert.equal(context.player.snapshot().status, 'idle', `${queued} queued`);
      assert.deepEqual(
        (await context.queue.list(GUILD)).map((item) => item.track.title),
        context.tracks.map((track) => track.title),
      );
      // Added by the same person, and nothing more was fetched.
      assert.ok((await context.queue.list(GUILD)).every((item) => item.addedBy === 'u1'));
      assert.equal(context.media.calls.length, queued);
    }
  });

  it('keeps a track that failed once in a looping queue, and drops one that is gone for good', async () => {
    const context = await setup({ queued: 3 });
    await context.player.setRepeat('queue');
    await context.player.play();
    // Track 1 fails on a network blip: it goes back to the end of the loop, added by the same person.
    context.media.last().reject(new Error('HTTP Error 503: Service Unavailable'));
    await flush();
    assert.equal(context.player.snapshot().track?.title, 'Track 2');
    assert.deepEqual(
      (await context.queue.list(GUILD)).map((item) => [item.track.title, item.addedBy]),
      [
        ['Track 3', 'u1'],
        ['Track 1', 'u1'],
      ],
    );
    // Track 2 plays; Track 3 is gone from the site: it leaves the loop.
    context.media.finish(SONG);
    await flush();
    await context.clock.advance(SONG);
    context.media.last().reject(new Error('ERROR: [youtube] abc: Video unavailable'));
    await flush();
    assert.equal(context.player.snapshot().track?.title, 'Track 1');
    assert.deepEqual(
      (await context.queue.list(GUILD)).map((item) => item.track.title),
      ['Track 2'],
    );
  });

  it('stops a looping queue after three failures in a row without putting a track back twice', async () => {
    const context = await setup({ queued: 2 });
    await context.player.setRepeat('queue');
    await context.player.play();
    // An outage: Track 1, Track 2 and Track 1 again fail; each went back to the end of the loop when it failed.
    for (let i = 0; i < 3; i += 1) {
      context.media.last().reject(new Error('Temporary failure in name resolution'));
      await flush();
    }
    assert.equal(context.player.snapshot().status, 'idle');
    // The loop is whole: both tracks once each, in the loop's order.
    assert.deepEqual(
      (await context.queue.list(GUILD)).map((item) => item.track.title),
      ['Track 2', 'Track 1'],
    );
  });

  it('counts failures in a row only until someone acts', async () => {
    const context = await setup({ queued: 8 });
    await context.player.play();
    // Two failures, then a person skips: the count starts again, so two more failures do not stop the player.
    for (let i = 0; i < 2; i += 1) {
      context.media.last().reject(new Error('HTTP Error 503'));
      await flush();
    }
    await context.player.skip();
    for (let i = 0; i < 2; i += 1) {
      context.media.last().reject(new Error('HTTP Error 503'));
      await flush();
    }
    // Still going: the sixth track is being got ready.
    assert.equal(context.player.snapshot().status, 'loading');
    assert.equal(context.media.last().track.title, 'Track 6');
  });

  it('starts paused when paused while loading, and starts the output on resume', async () => {
    const context = await setup();
    const output = new FakeOutput();
    await context.player.attach(output);
    await context.player.play();
    assert.equal(await context.player.pause(), true);
    context.media.finish(SONG);
    await flush();
    assert.equal(context.player.snapshot().status, 'paused');
    assert.equal(output.calls.length, 0);
    await context.player.resume();
    assert.deepEqual(output.of('start').length, 1);
  });

  it('stops and keeps the queue', async () => {
    const context = await setup();
    const output = new FakeOutput();
    await context.player.attach(output);
    await startPlaying(context);
    // Stopped after a listen (30 s), which goes into the history.
    await context.clock.advance(30_000);
    assert.equal(await context.player.stop(), true);
    assert.equal(context.player.snapshot().status, 'idle');
    assert.equal(output.calls.at(-1)?.kind, 'stop');
    assert.equal(await context.queue.size(GUILD), 2);
    assert.equal((await context.store.history.list(GUILD)).length, 1);
    // A stopped player leaves no timer running.
    assert.equal(context.clock.pending(), 0);
  });

  it('starts an output attached in the middle of a track at the current place', async () => {
    const context = await setup();
    await startPlaying(context);
    await context.clock.advance(42_000);
    const output = new FakeOutput();
    await context.player.attach(output);
    assert.deepEqual(
      output.of('start').map((call) => (call.kind === 'start' ? call.offsetMs : -1)),
      [42_000],
    );
    await context.player.detach(output);
    assert.equal(output.calls.at(-1)?.kind, 'stop');
  });

  it('saves where it is and comes back paused there after a restart', async () => {
    const context = await setup();
    await startPlaying(context);
    await context.clock.advance(65_000);
    await context.player.checkpoint();
    const saved = await context.store.playerState.load(GUILD);
    assert.equal(saved?.status, 'playing');
    assert.equal(saved?.positionMs, 65_000);

    // A new player over the same database, as after a restart.
    const media = new FakeMedia();
    const restarted = new Player({
      lanes: context.lanes,
      guildId: GUILD,
      queue: context.queue,
      media,
      history: context.store.history,
      state: context.store.playerState,
      bus: context.bus,
      clock: context.clock,
      log: createLogger({ level: 'debug', sinks: [] }),
      fetchTimeoutMs: 60_000,
    });
    const track = await context.store.tracks.get(saved?.trackId ?? -1);
    await restarted.restore(track, saved?.addedBy ?? null, saved?.positionMs ?? 0);
    media.finish(SONG);
    await flush();
    assert.equal(restarted.snapshot().status, 'paused');
    assert.equal(restarted.snapshot().positionMs, 65_000);
  });

  it('writes a play brought back after a restart once, the listen before the restart counted in it', async () => {
    for (const after of ['played to its end', 'skipped at once'] as const) {
      const context = await setup();
      await startPlaying(context);
      await context.clock.advance(65_000);
      // jukecord stops: where it is is saved, and nothing goes into the history.
      await context.player.checkpoint();
      assert.equal((await context.store.history.list(GUILD)).length, 0, after);
      const saved = await context.store.playerState.load(GUILD);
      const media = new FakeMedia();
      const restarted = new Player({
        lanes: context.lanes,
        guildId: GUILD,
        queue: context.queue,
        media,
        history: context.store.history,
        state: context.store.playerState,
        bus: context.bus,
        clock: context.clock,
        log: createLogger({ level: 'debug', sinks: [] }),
        fetchTimeoutMs: 60_000,
      });
      await restarted.restore(
        await context.store.tracks.get(saved?.trackId ?? -1),
        saved?.addedBy ?? null,
        saved?.positionMs ?? 0,
      );
      media.finish(SONG);
      await flush();
      if (after === 'played to its end') {
        await restarted.resume();
        await context.clock.advance(SONG - 65_000);
      } else {
        // The same play, past its first 30 s before the restart: a listen, as it would have been without one.
        await restarted.skip();
      }
      assert.deepEqual(
        (await context.store.history.list(GUILD)).map((entry) => [entry.track.title, entry.playedMs]),
        [['Track 1', after === 'played to its end' ? SONG : 65_000]],
        after,
      );
    }
  });
});

describe('Player failures after a restart', () => {
  it('keeps the next track paused when the restored one cannot be got ready', async () => {
    const context = await setup();
    const [first] = context.tracks;
    assert.ok(first);
    await context.player.restore(first, 'u1', 30_000);
    context.media.last().reject(new Error('Video unavailable'));
    await flush();
    context.media.finish(SONG);
    await flush();
    // A restart never comes back playing, even through a failure.
    assert.equal(context.player.snapshot().status, 'paused');
  });
});

describe('Player and the system clock', () => {
  it('keeps its place and its seeks when the system clock is set back an hour', async () => {
    const context = await setup();
    await startPlaying(context);
    await context.clock.advance(20_000);
    // A seek, then the clock is set back (by hand, or by NTP after a machine slept), then another seek.
    await context.player.seek(30_000);
    context.clock.jump(-3_600_000);
    // The place is where the track is, not an hour before its start.
    assert.equal(context.player.snapshot().positionMs, 30_000);
    // The second seek waits for the cooldown it is inside of (400 ms), not for an hour.
    assert.equal(await context.player.seek(90_000), true);
    await context.clock.advance(500);
    assert.equal(context.player.snapshot().positionMs, 90_100);
  });

  it('does not run to the end of the track or cut it when the clock jumps forward', async () => {
    const context = await setup();
    const output = new FakeOutput();
    await context.player.attach(output);
    await startPlaying(context);
    await context.clock.advance(20_000);
    // A machine that wakes up, or a clock put right: an hour later at once.
    context.clock.jump(3_600_000);
    assert.equal(context.player.snapshot().positionMs, 20_000);
    // Paused and played on: the track goes on from there, past the 5 s grace an output has to report its end.
    await context.player.pause();
    await context.player.resume();
    await context.clock.advance(6500);
    assert.equal(context.player.snapshot().track?.title, 'Track 1');
    assert.equal(context.player.snapshot().status, 'playing');
    assert.equal(context.player.snapshot().positionMs, 26_500);
    // The time in the snapshot and in the history is the date, which did move.
    assert.equal(context.player.snapshot().at, context.clock.now());
  });
});

describe('Player loading a track that waits for its turn', () => {
  it("says the fetch waits for its turn among every server's fetches, and that it started", async () => {
    const context = await setup();
    await context.player.play();
    const call = context.media.last();
    assert.equal(context.player.snapshot().waiting, false);
    // Other servers fetch long tracks on a small machine: this one waits for a place, with no progress to show. Said
    // after the fetch began, it is taken in on a turn of the server's own, a moment later.
    call.onWaiting?.(true);
    await flush();
    assert.equal(context.player.snapshot().status, 'loading');
    assert.equal(context.player.snapshot().waiting, true);
    assert.equal(context.snapshots.at(-1)?.waiting, true);
    // Its turn came: it is fetched now, and the progress follows.
    call.onWaiting?.(false);
    await flush();
    assert.equal(context.player.snapshot().waiting, false);
    context.media.finish(SONG);
    await flush();
    assert.equal(context.player.snapshot().waiting, false);
  });
});

describe('Player plays', () => {
  it('counts a new play at a skip, the end, a stop and a repeat, and not at a seek or a pause', async () => {
    const context = await setup();
    const { clock, player, media } = context;
    await startPlaying(context);
    const first = player.playNumber();
    // A seek and a pause stay within the play (the votes to skip it stay).
    await player.seek(30_000);
    await player.pause();
    await player.resume();
    assert.equal(player.playNumber(), first);
    await player.skip();
    const second = player.playNumber();
    assert.notEqual(second, first);
    media.finish(SONG);
    await flush();
    // The same track again by repeat is a play of its own.
    await player.setRepeat('track');
    await clock.advance(SONG);
    assert.equal(player.snapshot().track?.title, 'Track 2');
    assert.notEqual(player.playNumber(), second);
    const third = player.playNumber();
    await player.stop();
    assert.notEqual(player.playNumber(), third);
  });
});

describe('Player outputs started again for a new sound', () => {
  it('starts a playing output again at the place the track is, as a new session, and sends no snapshot', async () => {
    const context = await setup();
    const { clock, player, snapshots } = context;
    const output = new FakeOutput();
    await player.attach(output);
    await startPlaying(context);
    await clock.advance(42_000);
    const before = snapshots.length;
    const session = output.lastSession();
    await player.restartOutputs();
    const start = output.of('start').at(-1);
    assert.equal(start?.kind === 'start' ? start.offsetMs : -1, 42_000);
    assert.notEqual(output.lastSession(), session);
    assert.equal(snapshots.length, before);
    // The old stream's end is no end of the track; the new one's is.
    await player.outputEnded(session, output);
    assert.equal(player.snapshot().status, 'playing');
    await clock.advance(SONG - 42_000);
    await player.outputEnded(output.lastSession(), output);
    assert.equal(player.snapshot().track?.title, 'Track 2');
  });

  it('starts a paused output afresh on resume, and leaves a loading track alone', async () => {
    const context = await setup();
    const { clock, player, media } = context;
    const output = new FakeOutput();
    await player.attach(output);
    await startPlaying(context);
    await clock.advance(10_000);
    await player.pause();
    await player.restartOutputs();
    assert.equal(output.calls.at(-1)?.kind, 'stop');
    await player.resume();
    // Not resumed (its stream was stopped): started again at the paused place.
    const start = output.calls.at(-1);
    assert.equal(start?.kind === 'start' ? start.offsetMs : -1, 10_000);
    // A track still getting ready: nothing to start yet.
    await player.skip();
    const calls = output.calls.length;
    await player.restartOutputs();
    assert.equal(output.calls.length, calls);
    media.finish(SONG);
  });
});

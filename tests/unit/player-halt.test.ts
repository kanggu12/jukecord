/**
 * The players as jukecord stops, and as a jukecord that may no longer act (core/fence.ts): halted, a player's clock
 * stands where it stopped, nothing moves on by itself (a track ending, a fetch answering), its fetch is stopped, a
 * command changes nothing, and the stop's own save is the last thing written. A player of a jukecord that may no longer
 * act halts the same way and writes nothing at all, the stop's save included, and neither does its queue; a change that
 * finds so halfway stops there, without a failure thrown out of the event loop. A player of a jukecord not sure of its
 * hold on the database for a moment (being taken again) writes nothing meanwhile either, but holds as for a database
 * that does not answer, and goes on, writing, once the hold is sure again.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Bus } from '../../src/core/bus.ts';
import { Fence, Halted, Unsure, unlessHalted } from '../../src/core/fence.ts';
import { GuildLanes, timerFailure } from '../../src/core/lanes.ts';
import type { Player, PlayerSnapshot } from '../../src/core/player.ts';
import { Players } from '../../src/core/players.ts';
import { QueueService } from '../../src/core/queue.ts';
import { createLogger } from '../../src/log.ts';
import { FakeClock, FakeMedia, FakeOutput, flush } from '../support/fakes.ts';
import { addTracks, memoryStore } from '../support/store.ts';

const GUILD = '100000000000000001';
const OTHER = '100000000000000002';
const SONG = 180_000;

// Every server's players over an in-memory database with three tracks queued, a fake clock and fake media, and a fence
// the test closes (as a core's lease that went unrenewed closes it), or makes unsure for a while (as an acting hold
// being taken again makes it), with an outage the test answers (the work that waited goes on).
async function setup() {
  const clock = new FakeClock();
  const store = await memoryStore(() => clock.now());
  const bus = new Bus();
  const lanes = new GuildLanes();
  // Whether the jukecord may still act, and whether its hold is sure now: the test says when not.
  let sure = true;
  let held = true;
  const fence = new Fence(
    () => sure,
    () => held,
  );
  // What waits for the database (or for the hold), by who waits: run again once the test says it answers.
  const waiting = new Map<string, () => void>();
  const outage = {
    met(error: unknown, who: string, again: () => void): boolean {
      // Only what a database that does not answer throws: an unsure hold is one of those, a halt is not.
      if (!(error instanceof Unsure)) return false;
      waiting.set(who, again);
      return true;
    },
  };
  const queue = new QueueService(store.queue, bus, lanes, fence);
  const media = new FakeMedia();
  const snapshots: PlayerSnapshot[] = [];
  bus.on('player', (snapshot) => snapshots.push(snapshot));
  const players = new Players({
    lanes,
    queue,
    media,
    history: store.history,
    state: store.playerState,
    bus,
    clock,
    log: createLogger({ level: 'error', sinks: [] }),
    fetchTimeoutMs: 60_000,
    fence,
    outage,
  });
  const tracks = await addTracks(store, 3);
  await queue.add(
    GUILD,
    tracks.map((track) => track.id),
    'end',
    'u1',
  );
  const lose = () => {
    sure = false;
  };
  // The hold not sure (being taken again), and sure again: what waited for it goes on.
  const unsure = () => {
    held = false;
  };
  const sureAgain = () => {
    held = true;
    const all = [...waiting.values()];
    waiting.clear();
    for (const again of all) again();
  };
  return { clock, store, queue, media, snapshots, players, lose, unsure, sureAgain, waiting };
}

// The server's player with its first track playing, ready.
async function playing(context: Awaited<ReturnType<typeof setup>>): Promise<Player> {
  const player = context.players.get(GUILD);
  assert.equal(await player.play(), true);
  context.media.finish(SONG);
  await flush();
  assert.equal(player.snapshot().status, 'playing');
  return player;
}

// What the database holds of the server's player, its history and its queue.
async function written(context: Awaited<ReturnType<typeof setup>>) {
  const state = (await context.store.playerState.all()).find((row) => row.guildId === GUILD) ?? null;
  return {
    state: state && { trackId: state.trackId, status: state.status, positionMs: Math.round(state.positionMs) },
    plays: (await context.store.history.list(GUILD)).length,
    queued: await context.queue.size(GUILD),
  };
}

describe('a player halted as jukecord stops', () => {
  it('stands where it stopped: nothing moves on by itself, a command changes nothing, and the stop saves that place', async () => {
    const context = await setup();
    const output = new FakeOutput();
    const player = await playing(context);
    await player.attach(output);
    await context.clock.advance(30_000);
    context.players.halt();
    const told = context.snapshots.length;
    // Its sound pauses with its clock, and no timer is left to fire.
    assert.deepEqual(output.calls.at(-1), { kind: 'pause' });
    assert.equal(context.clock.pending(), 0);
    // Long past the end of the track: it did not end, nor move on, nor write the play.
    await context.clock.advance(10 * 60_000);
    assert.equal(player.snapshot().status, 'playing');
    assert.equal(player.snapshot().positionMs, 30_000);
    // A command changes nothing, and says so.
    assert.equal(await player.skip(), false);
    assert.equal(await player.seek(90_000), false);
    assert.equal(await player.pause(), false);
    assert.equal(context.snapshots.length, told);
    assert.deepEqual(await written(context), {
      state: { trackId: 1, status: 'playing', positionMs: 0 },
      plays: 0,
      queued: 2,
    });
    // The stop's save, after the halt: where it stopped, and nothing else.
    await context.players.checkpointAll();
    assert.deepEqual(await written(context), {
      state: { trackId: 1, status: 'playing', positionMs: 30_000 },
      plays: 0,
      queued: 2,
    });
    // An output leaving as the bot leaves voice still stops its stream, and sets no timer again.
    await player.detach(output);
    assert.deepEqual(output.calls.at(-1), { kind: 'stop' });
    assert.equal(context.clock.pending(), 0);
  });

  it('stops the fetch of a track getting ready, and what the fetch answers after does nothing', async () => {
    const context = await setup();
    const player = context.players.get(GUILD);
    assert.equal(await player.play(), true);
    const fetch = context.media.last();
    context.players.halt();
    // Aborted: its programs are killed (media/process.ts), so nothing of it outlives jukecord.
    assert.equal(fetch.signal.aborted, true);
    const told = context.snapshots.length;
    fetch.resolve({ file: '/cache/1.opus', durationMs: SONG, fromCache: false });
    await flush();
    await context.clock.advance(2 * 60_000);
    assert.equal(player.snapshot().status, 'loading');
    assert.equal(context.snapshots.length, told);
    // Saved as a track that was getting ready: paused, at its start.
    await context.players.checkpointAll();
    assert.deepEqual((await written(context)).state, { trackId: 1, status: 'paused', positionMs: 0 });
  });

  it('halts a player made after the halt from its start', async () => {
    const context = await setup();
    const [track] = await addTracks(context.store, 1, 'other');
    assert.ok(track);
    await context.queue.add(OTHER, [track.id], 'end', null);
    context.players.halt();
    assert.equal(await context.players.get(OTHER).play(), false);
    assert.equal(context.media.calls.length, 0);
  });
});

describe('a player of a jukecord that may no longer act', () => {
  it('writes nothing: no play, no queue change, no state, not even the stop’s save', async () => {
    const context = await setup();
    const player = await playing(context);
    await context.clock.advance(30_000);
    const before = await written(context);
    const told = context.snapshots.length;
    // The jukecord may no longer act (a core frozen past its lease, waking up): the track's end comes due at once.
    context.lose();
    await context.clock.advance(SONG);
    assert.equal(context.snapshots.length, told);
    assert.deepEqual(await written(context), before);
    // Halted by the first turn that met the closed fence (the track's end): it did not move on, and stays there.
    assert.equal(player.snapshot().track?.id, 1);
    assert.equal(context.clock.pending(), 0);
    // The stop that follows saves nothing either: another jukecord's state is the one that counts now.
    await context.players.checkpointAll();
    assert.deepEqual(await written(context), before);
    // Its queue refuses every change, and still reads.
    await assert.rejects(context.queue.add(GUILD, [1], 'end', 'u1'), Halted);
    await assert.rejects(context.queue.shift(GUILD), Halted);
    assert.equal(await context.queue.size(GUILD), before.queued);
  });

  it('stops a change that finds halfway that it may no longer act, with nothing thrown out of the event loop', async () => {
    const context = await setup();
    const player = await playing(context);
    // The play goes into the history at the end of the track; right after that write the fence closes, so the next
    // write of the same change (taking the next track out of the queue) finds it closed.
    const add = context.store.history.add.bind(context.store.history);
    context.store.history.add = async (play) => {
      const made = await add(play);
      context.lose();
      return made;
    };
    const told = context.snapshots.length;
    await context.clock.advance(SONG);
    // The play was written while it could be; nothing after it: the queue as it was, the player as it was, no state.
    assert.deepEqual(await written(context), {
      state: { trackId: 1, status: 'playing', positionMs: 0 },
      plays: 1,
      queued: 2,
    });
    assert.equal(context.snapshots.length, told);
    assert.equal(player.snapshot().track?.id, 1);
  });

  it('lets the stop through where a timer’s work meets it, and any other failure as before', () => {
    const failure = timerFailure(undefined, 'player', () => {});
    // Nothing is thrown out of the event loop for it (a test fails on an error thrown there).
    failure(new Halted());
    assert.doesNotThrow(() => unlessHalted(new Halted()));
    assert.throws(() => unlessHalted(new Error('a bug')), /a bug/);
  });
});

describe('a player of a jukecord not sure of its hold on the database for a moment', () => {
  it('writes nothing meanwhile, holds at the end of its track, and moves on, writing, once the hold is sure again', async () => {
    const context = await setup();
    const player = await playing(context);
    await context.clock.advance(30_000);
    const before = await written(context);
    // The hold is being taken again (its connection lost): the track's end comes meanwhile.
    context.unsure();
    await context.clock.advance(SONG);
    await flush();
    // Nothing written: no play, the queue as it was, no state; and not halted: it holds at the end of the track.
    assert.deepEqual(await written(context), before);
    assert.equal(player.snapshot().track?.id, 1);
    assert.equal(context.waiting.size, 1);
    // A change asked of its queue meanwhile is told to ask again (the database does not answer, for now).
    await assert.rejects(context.queue.add(GUILD, [1], 'end', 'u1'), Unsure);
    // The hold is sure again: the play goes into the history, and the next track starts.
    context.sureAgain();
    await flush();
    context.media.finish(SONG);
    await flush();
    const after = await written(context);
    assert.equal(after.plays, 1);
    assert.equal(after.queued, 1);
    assert.equal(player.snapshot().track?.id, 2);
  });
});

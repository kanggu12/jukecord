import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type ActionContext, Actions, type VoiceControl } from '../../src/app/actions.ts';
import { ActionError } from '../../src/app/errors.ts';
import { Bus } from '../../src/core/bus.ts';
import { GuildLanes } from '../../src/core/lanes.ts';
import { Players } from '../../src/core/players.ts';
import { QueueService } from '../../src/core/queue.ts';
import type { Track } from '../../src/core/types.ts';
import { createLogger } from '../../src/log.ts';
import type { Resolver } from '../../src/media/resolver.ts';
import { FakeClock, FakeMedia, flush } from '../support/fakes.ts';
import { addTracks, memoryStore } from '../support/store.ts';

const GUILD = '100000000000000001';
const DJ: ActionContext = { guildId: GUILD, userId: '300000000000000001', mayControl: true, mayManage: false };
const LISTENER: ActionContext = { guildId: GUILD, userId: '300000000000000002', mayControl: false, mayManage: false };

// Actions over a real queue and players, with a resolver that answers from a fixed table.
async function setup() {
  const clock = new FakeClock();
  const store = await memoryStore(() => clock.now());
  const bus = new Bus();
  const lanes = new GuildLanes();
  const queue = new QueueService(store.queue, bus, lanes);
  const media = new FakeMedia();
  const log = createLogger({ level: 'error', sinks: [] });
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
  const tracks = await addTracks(store, 4);
  const table = new Map<string, Track[]>([
    ['one', tracks.slice(0, 1)],
    ['two', tracks.slice(1, 2)],
    ['list', tracks.slice(2, 4)],
  ]);
  const resolver = {
    resolve: async (input: string) => {
      const found = table.get(input);
      if (!found) throw new Error('nothing was found');
      return found;
    },
  } as unknown as Resolver;
  const actions = new Actions({ lanes, store, queue, players, resolver, log });
  return { clock, store, queue, media, players, actions, tracks };
}

// The error code an action throws.
async function code(fn: () => unknown): Promise<string> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof ActionError) return error.code;
    throw error;
  }
  return 'none';
}

describe('Actions', () => {
  it('takes one address at a time, and says so of two pasted together', async () => {
    const { actions } = await setup();
    const two = 'https://site.example/a https://site.example/b';
    // As one, they were an address the site answered 404 for.
    for (const add of [() => actions.add(DJ, two), () => actions.playNow(DJ, two)])
      await assert.rejects(
        add,
        (error: unknown) =>
          error instanceof ActionError && error.code === 'invalid' && error.message === 'add one address at a time',
      );
  });

  it('adds and starts playing when idle; a playlist adds all of its tracks', async () => {
    const { actions, media, queue } = await setup();
    const {
      items: [item],
    } = await actions.add(DJ, 'one');
    assert.equal(item?.addedBy, DJ.userId);
    // The first track became current at once and left the queue.
    assert.equal(media.last().track.title, 'Track 1');
    await actions.add(DJ, 'list');
    assert.deepEqual(
      (await queue.list(GUILD)).map((entry) => entry.track.title),
      ['Track 3', 'Track 4'],
    );
  });

  it('says whether the first track added began playing at once, which is in the queue no more', async () => {
    const { actions, media, players } = await setup();
    // Nothing playing: the track added plays at once (it was said to be "added at 1").
    const first = await actions.add(DJ, 'one');
    assert.equal(first.started, true);
    // Playing: what is added waits in the queue, at the place it says.
    const second = await actions.add(DJ, 'list');
    assert.deepEqual([second.started, second.items.map((item) => item.position)], [false, [0, 1]]);
    // Play now plays the first at once, whatever played.
    media.finish(180_000);
    await flush();
    assert.equal((await actions.playNow(DJ, 'two')).started, true);
    // A stopped player with a queue starts the queue's first, which is not the one added at the end.
    await players.get(GUILD).stop();
    const behind = await actions.add(DJ, 'one');
    assert.equal(behind.started, false);
    assert.equal(actions.nowPlaying(DJ).track?.title, 'Track 3');
    // Its place is the one after the start, which took the first track off the queue: it said "Added at 3" (position
    // 2) for a track then at 2.
    const queue = await actions.queue(DJ);
    assert.deepEqual(
      [behind.items[0]?.position, queue.items.findIndex((entry) => entry.id === behind.items[0]?.id)],
      [1, 1],
    );
  });

  it('gives a play-now’s places as they are once it plays: the rest one place nearer the front', async () => {
    const { actions } = await setup();
    await actions.add(DJ, 'one');
    // A list played now while a track plays: its first skips the current one and leaves the queue.
    const now = await actions.playNow(DJ, 'list');
    assert.equal(now.started, true);
    const queue = await actions.queue(DJ);
    // The second of the list is first in the queue: it was said at 2, its place before the first left.
    assert.deepEqual([now.items[1]?.position, queue.items.findIndex((entry) => entry.id === now.items[1]?.id)], [0, 0]);
  });

  it('plays now by putting the track first and skipping the current one', async () => {
    const { actions, media } = await setup();
    await actions.add(DJ, 'one');
    media.finish(180_000);
    await flush();
    await actions.playNow(DJ, 'two');
    assert.equal(actions.nowPlaying(DJ).track?.title, 'Track 2');
  });

  it('turns lookup failures and impossible requests into codes the ways in can show', async () => {
    const { actions } = await setup();
    assert.equal(await code(() => actions.add(DJ, 'missing')), 'not-found');
    assert.equal(await code(() => actions.skip(DJ)), 'conflict');
    assert.equal(await code(() => actions.seek(DJ, -1)), 'invalid');
    assert.equal(await code(() => actions.remove(DJ, 999)), 'not-found');
    assert.equal(await code(() => actions.playlistLoad(DJ, 'nope')), 'not-found');
    // Without a bot, voice is unavailable rather than broken.
    assert.equal(await code(() => actions.join(DJ, null)), 'unavailable');
  });

  it('lets everyone look but only people allowed to change the music change it', async () => {
    const { actions } = await setup();
    assert.equal(await code(() => actions.add(LISTENER, 'one')), 'forbidden');
    assert.equal(await code(() => actions.clear(LISTENER)), 'forbidden');
    assert.deepEqual((await actions.queue(LISTENER)).items, []);
    assert.equal(actions.nowPlaying(LISTENER).status, 'idle');
  });

  it('saves the current track with the queue and loads it back', async () => {
    const { actions, media, queue } = await setup();
    await actions.add(DJ, 'one');
    await actions.add(DJ, 'list');
    media.finish(180_000);
    await flush();
    const saved = await actions.playlistSave(DJ, 'Friday');
    assert.equal(saved.size, 3);
    await actions.clear(DJ);
    await actions.playlistLoad(DJ, 'Friday');
    assert.deepEqual(
      (await queue.list(GUILD)).map((item) => item.track.title),
      ['Track 1', 'Track 3', 'Track 4'],
    );
    assert.equal(await code(() => actions.playlistRename(DJ, 'Friday', 'Friday')), 'none');
    await actions.playlistDelete(DJ, 'Friday');
    assert.deepEqual(await actions.playlists(DJ), []);
  });

  it('never gives a queue a version newer than the tracks beside it', async () => {
    const { actions, queue, tracks } = await setup();
    const add = () => queue.add(GUILD, [tracks[0]?.id ?? 0], 'end', null);
    await add();
    // A change that lands while the list is read (a database server takes milliseconds over it): the list read is the
    // one before it.
    const list = queue.list.bind(queue);
    queue.list = async (guild) => {
      const read = await list(guild);
      await add();
      return read;
    };
    const read = await actions.queue(DJ);
    assert.equal(read.items.length, 1);
    // The older version with it, so the change's own message brings the panel the newer queue: with the newer one a
    // panel kept the older tracks until the queue's next change.
    assert.equal(read.version, queue.version(GUILD) - 1);
  });

  it('joins and leaves through the voice control once the bot provides one', async () => {
    const { actions } = await setup();
    const calls: string[] = [];
    const voice: VoiceControl = {
      join: async (_guild, channel) => {
        calls.push(`join ${channel}`);
        return { channelId: channel ?? '400000000000000001', name: 'Lounge' };
      },
      leave: () => {
        calls.push('leave');
        return true;
      },
      channel: () => null,
      channels: () => [{ id: '400000000000000001', name: 'Lounge', people: 2 }],
    };
    actions.setVoice(voice, () => true);
    assert.equal((await actions.join(DJ, null)).name, 'Lounge');
    await actions.leave(DJ);
    assert.deepEqual(calls, ['join null', 'leave']);
    assert.equal(actions.status().discord, true);
  });
});

describe('Actions resume', () => {
  it('continues a paused track, starts the queue after a stop, and says why when it cannot', async () => {
    const { actions } = await setup();
    await assert.rejects(async () => actions.resume(DJ), /the queue is empty/);
    await actions.add(DJ, 'list');
    await actions.stop(DJ);
    assert.equal(actions.nowPlaying(DJ).status, 'idle');
    // After a stop the play key starts the queue again.
    assert.equal((await actions.resume(DJ)).status, 'loading');
    // While it gets ready it is on its way to playing, which is what is said (it is not playing yet).
    await assert.rejects(() => actions.resume(DJ), /^ActionError: the track is getting ready$/);
  });

  it('says a paused track is already paused, not that nothing is playing', async () => {
    const { actions, media } = await setup();
    await actions.add(DJ, 'one');
    media.finish(180_000);
    await flush();
    await actions.pause(DJ);
    // A second press of Pause (/pause twice, two people at once, an old card's key).
    await assert.rejects(() => actions.pause(DJ), /^ActionError: it is already paused$/);
    await actions.resume(DJ);
    await assert.rejects(() => actions.resume(DJ), /^ActionError: it is already playing$/);
    // Paused while it loads: it starts paused, which a second pause also says.
    await actions.add(DJ, 'two');
    await actions.skip(DJ);
    await actions.pause(DJ);
    await assert.rejects(() => actions.pause(DJ), /^ActionError: it is already paused$/);
    // And with nothing at all, nothing is playing.
    await actions.stop(DJ);
    await assert.rejects(() => actions.pause(DJ), /^ActionError: nothing is playing$/);
  });
});

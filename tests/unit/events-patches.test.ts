/**
 * The live hub's queue messages to connections that take patches (patches=1) and to those that do not: the first get
 * the whole queue in their state and patches after it (the whole queue again only when they hold another version than
 * a patch is from, or for a shuffle), the others the whole queue at every change, byte for byte as before; a guest's
 * patches name who added a track by name only, as its whole queue does.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';
import { EventHub } from '../../src/web/events.ts';

// The panel's module, loaded as the test runs (type-checked with the panel's own settings).
const { applyQueuePatch } = (await import(new URL('../../panel/src/queue-patch.ts', import.meta.url).href)) as {
  applyQueuePatch: (queue: Queue, patch: unknown) => Queue | null;
};

interface Item {
  id: number;
  position: number;
  title: string;
  addedBy: string | null;
  addedByName: string | null;
}
interface Queue {
  items: Item[];
  version: number;
}

// An item of the nth track, added by a person (every third one by the host).
const item = (id: number): Item => ({
  id,
  position: -1,
  title: `Track ${id}`,
  addedBy: id % 3 ? '200000000000000001' : null,
  addedByName: id % 3 ? 'Person' : null,
});

// The hub with what is around it replaced (as tests/unit/events-hub.test.ts does): a queue a test changes, numbered
// 0..n-1 as the store keeps it, announced on the bus by the test.
function hub() {
  const handlers = new Map<string, (payload: { guildId: string }) => unknown>();
  const bus = {
    on: (name: string, fn: (payload: { guildId: string }) => unknown) => handlers.set(name, fn),
    off: () => {},
    emit: () => {},
  };
  const state = { items: [] as Item[], version: 1 };
  const actions = {
    nowPlaying: (context: { guildId: string }) => ({ guildId: context.guildId }),
    queue: () => ({ items: state.items.map((entry, position) => ({ ...entry, position })), version: state.version }),
    voiceChannels: () => ({ current: null, channels: [] }),
    skipVotes: () => ({ on: false, votes: 0, needed: 0, voted: false }),
    skipVoters: () => new Set<string>(),
    currentSound: () => ({ volume: 100, preset: 'off' }),
  };
  const events = new EventHub({
    bus,
    actions,
    access: {
      context: async (_principal: unknown, guildId: string) => ({
        guildId,
        userId: null,
        mayControl: true,
        mayManage: false,
      }),
    },
    presenter: { player: (value: unknown) => value, queue: (value: unknown) => value },
    users: { get: (id: string) => ({ id, name: `Person ${id}`, avatar: null }) },
    log: { debug: () => {}, info: () => {}, warn: () => {} },
    queueVersion: () => state.version,
    limits: { total: 10_000, perLogin: 10_000, perAddress: 10_000 },
    queueEveryMs: 0,
  } as unknown as ConstructorParameters<typeof EventHub>[0]);
  // A change of the queue, announced as the queue service announces one.
  const change = (items: readonly number[]) => {
    state.items = items.map(item);
    state.version += 1;
    handlers.get('queue')?.({ guildId: 'G' });
  };
  return { events, state, change };
}

// A socket that keeps what the hub writes: each frame's text (gzip unpacked) and the message in it.
function socket() {
  const listeners = new Map<string, (data: unknown) => void>();
  const texts: string[] = [];
  const sent: Record<string, unknown>[] = [];
  const fake = {
    OPEN: 1,
    readyState: 1,
    bufferedAmount: 0,
    on: (name: string, fn: (data: unknown) => void) => listeners.set(name, fn),
    send: (data: Buffer, options: { binary?: boolean } = {}) => {
      const text = options.binary ? zlib.gunzipSync(data).toString('utf8') : data.toString('utf8');
      texts.push(text);
      sent.push(JSON.parse(text) as Record<string, unknown>);
    },
    close: () => {},
    ping: () => {},
    terminate: () => {},
  };
  // The queue this connection holds, kept as the panel keeps it: the state's, then each whole queue or patch applied.
  const held = (): Queue | null => {
    let queue: Queue | null = null;
    for (const message of sent) {
      if (message.type === 'state' || message.type === 'queue') queue = message.queue as Queue;
      if (message.type === 'queue-patch') queue = queue ? applyQueuePatch(queue, message) : null;
    }
    return queue;
  };
  return { fake, texts, sent, held, of: (type: string) => sent.filter((message) => message.type === type) };
}

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const host = { principal: { kind: 'host' } } as never;

// The queue as the hub's source has it now, as a whole message carries it.
const whole = (state: { items: Item[]; version: number }): Queue => ({
  items: state.items.map((entry, position) => ({ ...entry, position })),
  version: state.version,
});

describe('queue patches over the live connection', () => {
  it('sends a connection that takes them patches after its state, and one that does not the whole queue as before', async () => {
    const { events, state, change } = hub();
    state.items = [1, 2, 3, 4, 5, 6, 7, 8].map(item);
    const panel = socket();
    const script = socket();
    await events.attach(panel.fake as never, host, { guild: 'G', patches: true });
    await events.attach(script.fake as never, host, { guild: 'G' });
    await settle(10);
    // A move to the front, two added, one taken out, each its own message.
    for (const items of [
      [8, 1, 2, 3, 4, 5, 6, 7],
      [8, 1, 9, 10, 2, 3, 4, 5, 6, 7],
      [1, 9, 10, 2, 3, 4, 5, 6, 7],
    ]) {
      change(items);
      await settle(10);
      // The patched queue is the queue, item for item.
      assert.deepEqual(panel.held(), whole(state));
    }
    assert.equal(panel.of('queue').length, 0, 'no whole queue after the state');
    assert.deepEqual(
      panel.of('queue-patch').map((message) => [message.from, message.to]),
      [
        [1, 2],
        [2, 3],
        [3, 4],
      ],
    );
    assert.deepEqual(panel.of('queue-patch')[0]?.moved, [{ id: 8, index: 0 }]);
    // The other connection: the whole queue each time, the same bytes as the message always was.
    assert.equal(script.of('queue-patch').length, 0);
    assert.equal(script.of('queue').length, 3);
    assert.equal(script.texts.at(-1), `{"v":1,"guild":"G","queue":${JSON.stringify(whole(state))},"type":"queue"}`);
    events.close();
  });

  it('sends the whole queue to a connection that holds another version than a patch is from, and for a shuffle', async () => {
    const { events, state, change } = hub();
    state.items = Array.from({ length: 20 }, (_, index) => item(index + 1));
    const early = socket();
    await events.attach(early.fake as never, host, { guild: 'G', patches: true });
    await settle(10);
    // Changes held back for the next message (a quarter second apart at most, here until the test lets the timer run):
    // a connection that subscribes meanwhile gets the newer queue in its state.
    const order = state.items.map((entry) => entry.id);
    state.items = [...order.slice(1), order[0] as number].map(item);
    state.version += 1;
    const late = socket();
    await events.attach(late.fake as never, host, { guild: 'G', patches: true });
    await settle(10);
    change([...order.slice(2), order[0] as number, order[1] as number]);
    await settle(10);
    // The early one gets a patch from the version it holds; the late one, holding the one between, the whole queue.
    assert.equal(early.of('queue-patch').length, 1);
    assert.equal(late.of('queue').length, 1);
    assert.deepEqual(early.held(), whole(state));
    assert.deepEqual(late.held(), whole(state));
    // A shuffle: the whole queue, to both.
    change([...state.items.map((entry) => entry.id)].reverse());
    await settle(10);
    assert.equal(early.of('queue').length, 1);
    assert.equal(late.of('queue').length, 2);
    assert.deepEqual(early.held(), whole(state));
    // And patches again after it.
    change([...state.items.map((entry) => entry.id)].slice(1));
    await settle(10);
    assert.equal(early.of('queue-patch').length, 2);
    assert.deepEqual(early.held(), whole(state));
    assert.deepEqual(late.held(), whole(state));
    events.close();
  });

  it("names who added a track by name only in a guest's patches, as in its whole queue", async () => {
    const { events, state, change } = hub();
    state.items = [1, 2, 3, 4, 5].map(item);
    const guest = socket();
    await events.attach(guest.fake as never, { principal: { kind: 'guest' } } as never, { guild: 'G', patches: true });
    await settle(10);
    change([1, 2, 3, 4, 5, 7]);
    await settle(10);
    const patch = guest.of('queue-patch')[0] as { added: { item: Item }[] } | undefined;
    assert.equal(patch?.added[0]?.item.addedBy, 'someone');
    assert.equal(patch?.added[0]?.item.addedByName, 'Person');
    // The guest's queue as a guest's whole queue would have it.
    assert.deepEqual(
      guest.held()?.items.map((entry) => entry.addedBy),
      whole(state).items.map((entry) => (entry.addedBy === null ? null : 'someone')),
    );
    events.close();
  });
});

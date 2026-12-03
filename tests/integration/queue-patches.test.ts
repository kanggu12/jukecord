/**
 * The queue's patches over a real live connection: a client that asks for them (patches=1) and applies them with the
 * panel's module holds, after every kind of change, exactly the queue the API reads; a client that does not ask gets
 * the whole queue in every queue message, as it always did.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import WebSocketClient from 'ws';
import { inOrder } from '../support/store.ts';
import { exampleTrack, GUILD, HOST_TOKEN, type TestServer, testServer } from '../support/web.ts';

// The panel's module, loaded as the test runs (type-checked with the panel's own settings).
const { applyQueuePatch } = (await import(new URL('../../panel/src/queue-patch.ts', import.meta.url).href)) as {
  applyQueuePatch: (queue: Queue, patch: unknown) => Queue | null;
};

interface Queue {
  items: { id: number; position: number }[];
  version: number;
}

// A live connection that keeps the queue as the panel does: the state's, then each whole queue or patch, gzip frames
// unpacked, strictly in the order they came (unpacking one takes a moment); and every message's type, in order.
class Holder {
  readonly socket: WebSocketClient;
  readonly types: string[] = [];
  queue: Queue | null = null;
  gaps = 0;
  readonly ready: Promise<void>;
  // Each message waits for the one before it.
  private order: Promise<void> = Promise.resolve();

  constructor(url: string) {
    this.socket = new WebSocketClient(url, { headers: { authorization: `Bearer ${HOST_TOKEN}` } });
    this.ready = new Promise((resolve) => {
      this.socket.on('message', (data: Buffer, binary: boolean) => {
        this.order = this.order.then(async () => {
          const text = binary
            ? await new Response(
                new Blob([new Uint8Array(data)]).stream().pipeThrough(new DecompressionStream('gzip')),
              ).text()
            : data.toString('utf8');
          const message = JSON.parse(text) as { type: string; queue?: Queue };
          this.types.push(message.type);
          if (message.type === 'state' || message.type === 'queue') this.queue = message.queue ?? null;
          if (message.type === 'queue-patch') {
            const next = this.queue ? applyQueuePatch(this.queue, message) : null;
            if (next) this.queue = next;
            else this.gaps += 1;
          }
          if (message.type === 'state') resolve();
        });
      });
    });
  }

  close(): void {
    this.socket.close();
  }
}

describe('queue patches over a live connection', () => {
  let server: TestServer;
  let tracks: number[];

  before(async () => {
    server = await testServer({ listen: true });
    const many = Array.from({ length: 60 }, (_, index) => exampleTrack(`patch${index}`));
    tracks = await inOrder(many, async (track) => (await server.store.tracks.upsert(track)).id);
  });
  after(() => server.close());

  // The queue as the API reads it.
  const read = async (): Promise<Queue> =>
    (await (
      await fetch(`${server.url}/api/v1/guilds/${GUILD}/queue`, { headers: { authorization: `Bearer ${HOST_TOKEN}` } })
    ).json()) as Queue;

  // Waits until both connections hold the queue's version as the API reads it (or 3 s pass).
  const caughtUp = async (holders: readonly Holder[]): Promise<Queue> => {
    const deadline = Date.now() + 3000;
    for (;;) {
      const now = await read();
      if (holders.every((holder) => holder.queue?.version === now.version) || Date.now() > deadline) return now;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  it('keeps the patched queue equal to the queue after adds, moves, removals, a shuffle and a clear', async () => {
    await server.queue.add(GUILD, tracks.slice(0, 40), 'end', null);
    const ws = server.url.replace('http://', 'ws://');
    const panel = new Holder(`${ws}/api/v1/events?guild=${GUILD}&gzip=1&patches=1`);
    const script = new Holder(`${ws}/api/v1/events?guild=${GUILD}`);
    await Promise.all([panel.ready, script.ready]);
    const items = async () => (await server.queue.list(GUILD)).map((item) => item.id);
    const changes: [string, () => Promise<unknown>][] = [
      ['a move to the front', async () => server.queue.move(GUILD, (await items()).at(-1) as number, 0)],
      ['a move to the end', async () => server.queue.move(GUILD, (await items())[0] as number, 39)],
      ['tracks added next', () => server.queue.add(GUILD, tracks.slice(40, 45), 'next', null)],
      ['tracks added at a place', () => server.queue.add(GUILD, tracks.slice(45, 50), 20, null)],
      ['a removal', async () => server.queue.remove(GUILD, (await items())[10] as number)],
      ['the next one taken to play', () => server.queue.shift(GUILD)],
      ['a shuffle', () => server.queue.shuffle(GUILD)],
      ['a move after the shuffle', async () => server.queue.move(GUILD, (await items())[5] as number, 30)],
      [
        'duplicates added and removed',
        async () => {
          await server.queue.add(GUILD, tracks.slice(0, 3), 'end', null);
          await server.queue.dedupe(GUILD);
        },
      ],
      ['a clear', () => server.queue.clear(GUILD)],
      ['tracks added to the empty queue', () => server.queue.add(GUILD, tracks.slice(0, 4), 'end', null)],
    ];
    for (const [what, change] of changes) {
      await change();
      const now = await caughtUp([panel, script]);
      assert.deepEqual(panel.queue, now, what);
      assert.deepEqual(script.queue, now, what);
    }
    // The panel had patches for most of them (the shuffle and the clear whole); the other, whole queues only.
    assert.equal(panel.gaps, 0);
    assert.ok(panel.types.filter((type) => type === 'queue-patch').length >= changes.length - 3, panel.types.join());
    assert.ok(panel.types.includes('queue'), 'the shuffle and the clear come whole');
    assert.equal(script.types.includes('queue-patch'), false);
    panel.close();
    script.close();
  });
});

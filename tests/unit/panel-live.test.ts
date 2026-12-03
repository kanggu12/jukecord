/**
 * The panel's live connection as jukecord turns it away (1013, full): when it knocks again; and one that is gone without
 * either end being told: that the panel finds out.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

// The panel's module, loaded as the test runs: it is the browser's code (window, WebSocket), type-checked with the
// panel's own settings (panel/tsconfig.json), which a static import would bring into the server's check without them.
const { Live } = (await import(new URL('../../panel/src/live.ts', import.meta.url).href)) as {
  Live: new (handlers: unknown) => { show(guild: string): void; close(): void };
};

// What the panel's browser globals were before a test stood in for them.
const browserGlobals = globalThis as Record<string, unknown>;
const saved = { window: browserGlobals.window, location: browserGlobals.location, WebSocket: browserGlobals.WebSocket };
const random = Math.random;
afterEach(() => {
  Object.assign(globalThis, saved);
  Math.random = random;
  mock.timers.reset();
});

// A browser that records its sockets and the waits the panel sets, and runs none of them.
function browser() {
  const sockets: { onclose: ((event: { code: number; reason: string }) => void) | null }[] = [];
  const waits: number[] = [];
  class FakeSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 0;
    binaryType = '';
    url: string;
    onopen = null;
    onmessage = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    constructor(url: string) {
      this.url = url;
      sockets.push(this);
    }
    send() {}
    close() {}
  }
  Object.assign(globalThis, {
    WebSocket: FakeSocket,
    location: { protocol: 'http:', host: 'jukecord.example' },
    window: {
      setTimeout: (_fn: () => void, ms: number) => waits.push(ms),
      clearTimeout: () => {},
      setInterval: () => 0,
      clearInterval: () => {},
    },
  });
  return { sockets, waits };
}

describe("the panel's live connection", () => {
  it('knocks again no sooner than the fifteen seconds jukecord gives the tabs it asks whether they are still there', () => {
    const { sockets, waits } = browser();
    // The shortest share each panel draws.
    Math.random = () => 0;
    const handlers = new Proxy({}, { get: () => () => {} });
    const live = new Live(handlers);
    live.show('100000000000000001');
    // Turned away: jukecord is full. It asks the tabs that hold the places whether they are there, and closes the ones
    // that do not answer within fifteen seconds (src/web/events.ts): a knock before then finds no room again.
    sockets[0]?.onclose?.({ code: 1013, reason: 'jukecord is full' });
    assert.ok((waits.at(-1) ?? 0) >= 15_000, `knocked again after ${waits.at(-1)} ms`);
  });

  it('gives up a connection that says nothing any more, and makes another', () => {
    const { sockets } = browser();
    mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    Object.assign(globalThis, { window: globalThis });
    const said: string[] = [];
    const handlers = new Proxy(
      {},
      { get: (_, name) => (value: unknown) => (name === 'status' ? said.push(String(value)) : undefined) },
    );
    const live = new Live(handlers);
    live.show('100000000000000001');
    const first = sockets[0] as unknown as {
      readyState: number;
      onopen: () => void;
      onmessage: (event: { data: string }) => void;
    };
    first.readyState = 1;
    first.onopen();
    // A quiet server that answers is left alone, however long.
    for (let second = 0; second < 120; second += 1) {
      mock.timers.tick(1000);
      if (second % 15 === 14) first.onmessage({ data: '{"type":"pong"}' });
    }
    assert.equal(sockets.length, 1);
    // Then the network is gone, and no close ever comes: within 35 seconds (a ping's turn, and the wait for its answer)
    // the panel says so and knocks again.
    assert.ok(!said.includes('closed'));
    for (let second = 0; second < 37; second += 1) mock.timers.tick(1000);
    assert.ok(said.includes('closed'));
    assert.equal(sockets.length, 2);
    live.close();
  });
});

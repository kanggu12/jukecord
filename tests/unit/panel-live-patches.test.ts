/**
 * The panel's live connection and the queue's patches: it asks for them (patches=1), and asks for the whole state again
 * once for a gap, however many patches come before the state does.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

// The panel's module, loaded as the test runs (the browser's code, type-checked with the panel's own settings).
const { Live } = (await import(new URL('../../panel/src/live.ts', import.meta.url).href)) as {
  Live: new (handlers: unknown) => { show(guild: string): void; again(): void };
};

// What the panel's browser globals were before a test stood in for them.
const browserGlobals = globalThis as Record<string, unknown>;
const saved = { window: browserGlobals.window, location: browserGlobals.location, WebSocket: browserGlobals.WebSocket };
afterEach(() => {
  Object.assign(globalThis, saved);
});

// A browser whose sockets keep what the panel sends; nothing it waits for runs.
function browser() {
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 0;
    binaryType = '';
    url: string;
    sent: Record<string, unknown>[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose = null;
    constructor(url: string) {
      this.url = url;
      sockets.push(this);
    }
    send(text: string) {
      this.sent.push(JSON.parse(text) as Record<string, unknown>);
    }
    close() {}
  }
  Object.assign(globalThis, {
    WebSocket: FakeSocket,
    location: { protocol: 'http:', host: 'jukecord.example' },
    window: { setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {} },
  });
  return sockets;
}

// Lets the messages handed to a socket be handled (the panel handles them one after another, asynchronously).
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("the panel's live connection and queue patches", () => {
  it('asks for patches, and for the whole state again once per gap until the state comes', async () => {
    const sockets = browser();
    const guild = '100000000000000001';
    const live = new Live(new Proxy({}, { get: () => () => {} }));
    live.show(guild);
    const socket = sockets[0];
    assert.ok(socket);
    assert.equal(new URL(socket.url).searchParams.get('patches'), '1');
    socket.readyState = 1;
    socket.onopen?.();
    const subscribes = () => socket.sent.filter((message) => message.type === 'subscribe').length;
    const before = subscribes();
    // Three gaps before the state comes: one subscribe, not three (a run of them would pass the rate jukecord allows).
    live.again();
    live.again();
    live.again();
    assert.equal(subscribes(), before + 1);
    // The state came: the next gap asks again.
    socket.onmessage?.({ data: JSON.stringify({ v: 1, type: 'state', guild }) });
    await settle();
    live.again();
    assert.equal(subscribes(), before + 2);
  });
});

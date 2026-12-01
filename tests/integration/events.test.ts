/**
 * Live updates over a real WebSocket: the hello, the whole state on subscribe, changes in the order they happen,
 * listeners, the clock exchange, and the refusals (no login, another site's page).
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { after, before, describe, it } from 'node:test';
import WebSocketClient from 'ws';
import { DEFAULT_LIVE_LIMITS, EVENTS_VERSION, LIVE_SENDS, TOO_MUCH_SENT } from '../../src/web/events.ts';
import { inOrder } from '../support/store.ts';
import {
  ALICE,
  BOB,
  DJ_ROLE,
  exampleTrack,
  GUILD,
  HOST_TOKEN,
  OTHER_GUILD,
  sessionFor,
  type TestServer,
  testServer,
} from '../support/web.ts';

// A WebSocket client that collects messages and hands them out by type, in the order they came. Binary messages are
// gzip, unpacked as the panel does (DecompressionStream, one message after another in the order they arrived).
class Socket {
  readonly messages: Record<string, unknown>[] = [];
  readonly socket: WebSocket;
  // How each message came: true for a binary (gzip) frame.
  readonly binary: boolean[] = [];
  // Messages not handed out yet, and the waits for messages not come yet.
  private readonly inbox: Record<string, unknown>[] = [];
  private readonly waiting: { type: string; resolve: (message: Record<string, unknown>) => void }[] = [];
  // Unpacking is asynchronous: each message waits for the one before it.
  private order: Promise<void> = Promise.resolve();
  readonly closed: Promise<{ code: number; reason: string }>;

  constructor(url: string, headers: Record<string, string>) {
    // Node's WebSocket takes headers through this non-standard option (undici); browsers send cookies themselves.
    this.socket = new WebSocket(url, { headers } as unknown as string[]);
    this.socket.binaryType = 'arraybuffer';
    this.closed = new Promise((resolve) => {
      this.socket.addEventListener('close', (event) => resolve({ code: event.code, reason: event.reason }));
    });
    this.socket.addEventListener('message', (event) => {
      const data = event.data as string | ArrayBuffer;
      this.order = this.order.then(async () => {
        const text =
          typeof data === 'string'
            ? data
            : await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
        const message = JSON.parse(text) as Record<string, unknown>;
        this.binary.push(typeof data !== 'string');
        this.messages.push(message);
        const index = this.waiting.findIndex((entry) => entry.type === message.type);
        const [entry] = index >= 0 ? this.waiting.splice(index, 1) : [];
        if (entry) entry.resolve(message);
        else this.inbox.push(message);
      });
    });
  }

  /** The oldest message of this type not handed out yet, waiting up to 3 s for one. */
  next(type: string): Promise<Record<string, unknown>> {
    const index = this.inbox.findIndex((message) => message.type === type);
    if (index >= 0) return Promise.resolve(this.inbox.splice(index, 1)[0] as Record<string, unknown>);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no "${type}" message within 3 s`)), 3000);
      this.waiting.push({
        type,
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
      });
    });
  }

  send(message: Record<string, unknown>): void {
    this.socket.send(JSON.stringify(message));
  }

  close(): void {
    this.socket.close();
  }
}

describe('live updates', () => {
  let server: TestServer;
  let base: string;

  before(async () => {
    server = await testServer({ listen: true, found: { two: [exampleTrack('a'), exampleTrack('b')] } });
    base = server.url.replace('http://', 'ws://');
    server.directory.join(GUILD, ALICE);
    await server.store.users.upsert({ id: ALICE, name: 'Alice', avatar: 'av' });
  });
  after(() => server.close());

  it('does not compress per connection, even for a client that offers it', async () => {
    // The upgrade by hand, to read the extension the server agreed to (a WebSocket object hides it).
    const headers = await new Promise<http.IncomingHttpHeaders>((resolve, reject) => {
      const request = http.request(`${server.url}/api/v1/events`, {
        headers: {
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-version': '13',
          'sec-websocket-key': crypto.randomBytes(16).toString('base64'),
          'sec-websocket-extensions': 'permessage-deflate; client_max_window_bits',
          authorization: `Bearer ${HOST_TOKEN}`,
        },
      });
      request.on('upgrade', (response, socket) => {
        socket.destroy();
        resolve(response.headers);
      });
      request.on('response', (response) => reject(new Error(`no upgrade: ${response.statusCode}`)));
      request.on('error', reject);
      request.end();
    });
    // Declined: big messages are compressed once for everyone instead (see the gzip test below).
    assert.equal(headers['sec-websocket-extensions'], undefined);
  });

  it('says hello, sends the whole state on subscribe, then each change', async () => {
    const socket = new Socket(`${base}/api/v1/events`, { authorization: `Bearer ${HOST_TOKEN}` });
    const hello = await socket.next('hello');
    assert.equal(hello.v, EVENTS_VERSION);
    assert.equal(typeof hello.serverTime, 'number');
    socket.send({ type: 'subscribe', guild: GUILD });
    const state = await socket.next('state');
    assert.deepEqual(Object.keys(state).sort(), [
      'guild',
      'listeners',
      'player',
      'queue',
      'sound',
      'type',
      'v',
      'voice',
      'votes',
    ]);
    const added = socket.next('queue');
    const playerEvent = socket.next('player');
    await server.actions.add({ guildId: GUILD, userId: ALICE, mayControl: true, mayManage: false }, 'two');
    // Both tracks queued, then the first taken out to play, in one moment: one message with the queue as it ended,
    // its version counting both changes.
    const latest = (await added).queue as { items: { addedByName: string }[]; version: number };
    assert.equal(latest.items.length, 1);
    assert.equal(latest.items[0]?.addedByName, 'Alice');
    assert.equal(latest.version, (state.queue as { version: number }).version + 2);
    const player = (await playerEvent).player as { status: string; track: { title: string } };
    assert.equal(player.status, 'loading');
    assert.equal(player.track.title, 'Track a');
    // A change in another server does not reach this connection.
    const before = socket.messages.length;
    server.bus.emit('queue', { guildId: OTHER_GUILD, version: 1 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(socket.messages.length, before);
    socket.close();
  });

  it('answers pings with the server time and tells everyone who listens', async () => {
    const { cookie } = await sessionFor(server, ALICE);
    const alice = new Socket(`${base}/api/v1/events?guild=${GUILD}`, { cookie, origin: server.url });
    await alice.next('state');
    const host = new Socket(`${base}/api/v1/events?guild=${GUILD}`, { authorization: `Bearer ${HOST_TOKEN}` });
    await host.next('state');
    alice.send({ type: 'ping', t: 123 });
    const pong = await alice.next('pong');
    assert.equal(pong.t, 123);
    assert.equal(typeof pong.serverTime, 'number');
    const announced = host.next('listeners');
    alice.send({ type: 'listening', on: true });
    const listeners = (await announced).listeners as { people: { name: string }[]; count: number };
    assert.deepEqual(listeners, { people: [{ id: ALICE, name: 'Alice', avatar: 'av' }], count: 1 });
    // Closing the page counts as no longer listening.
    const gone = host.next('listeners');
    alice.close();
    assert.deepEqual(((await gone).listeners as { count: number }).count, 0);
    host.close();
  });

  it('sends a big state and queue as gzip to a panel that says it can decompress, and as text otherwise', async () => {
    // A queue of a hundred tracks is about 30 KB of JSON: over the size below which messages stay text.
    const many = Array.from({ length: 100 }, (_, index) => exampleTrack(`big${index}`));
    const stored = await inOrder(many, async (track) => (await server.store.tracks.upsert(track)).id);
    await server.queue.add(OTHER_GUILD, stored, 'end', null);
    const packed = new Socket(`${base}/api/v1/events?guild=${OTHER_GUILD}&gzip=1`, {
      authorization: `Bearer ${HOST_TOKEN}`,
    });
    const plain = new Socket(`${base}/api/v1/events?guild=${OTHER_GUILD}`, { authorization: `Bearer ${HOST_TOKEN}` });
    const [packedState, plainState] = await Promise.all([packed.next('state'), plain.next('state')]);
    // The same state either way; only the frame differs.
    assert.deepEqual(packedState, plainState);
    assert.equal((packedState.queue as { items: unknown[] }).items.length, 100);
    const first = packed.messages.indexOf(packedState);
    assert.equal(packed.binary[first], true);
    assert.equal(plain.binary[plain.messages.indexOf(plainState)], false);
    // A change goes out the same way, and a small message (the pong) stays text for both.
    const changed = Promise.all([packed.next('queue'), plain.next('queue')]);
    await server.queue.shuffle(OTHER_GUILD);
    const [packedQueue, plainQueue] = await changed;
    assert.deepEqual(packedQueue, plainQueue);
    packed.send({ type: 'ping', t: 1 });
    await packed.next('pong');
    assert.equal(packed.binary.at(-1), false);
    packed.close();
    plain.close();
    await server.queue.clear(OTHER_GUILD);
  });

  it('refuses a connection without a login, and a cookie from another site', async () => {
    const anonymous = new Socket(`${base}/api/v1/events`, {});
    assert.equal((await anonymous.closed).code, 4401);
    const { cookie } = await sessionFor(server, ALICE);
    const foreign = new Socket(`${base}/api/v1/events`, { cookie, origin: 'https://evil.example' });
    assert.equal((await foreign.closed).code, 4403);
  });

  it('refuses to subscribe to a server the login cannot open', async () => {
    const { cookie } = await sessionFor(server, ALICE);
    const socket = new Socket(`${base}/api/v1/events`, { cookie, origin: server.url });
    await socket.next('hello');
    socket.send({ type: 'subscribe', guild: OTHER_GUILD });
    const error = await socket.next('error');
    assert.equal(error.code, 'forbidden');
    socket.close();
  });
});

describe('live updates end with the login', () => {
  it('closes a browser connection when its session logs out', async () => {
    const server = await testServer({ listen: true });
    try {
      server.directory.join(GUILD, ALICE);
      const { cookie, csrf } = await sessionFor(server, ALICE);
      const socket = new Socket(`${server.url.replace('http://', 'ws://')}/api/v1/events?guild=${GUILD}`, {
        cookie,
        origin: server.url,
      });
      await socket.next('state');
      const logout = await fetch(`${server.url}/auth/logout`, {
        method: 'POST',
        headers: { cookie, 'x-jukecord-csrf': csrf },
      });
      assert.equal(logout.status, 204);
      assert.equal((await socket.closed).code, 4401);
    } finally {
      await server.close();
    }
  });
});

describe('live connections from an address that failed to log in too often', () => {
  it('turn away a credential that does not work with 1013, and let one that works in', async () => {
    const server = await testServer({ listen: true });
    try {
      for (let i = 0; i < 20; i += 1) {
        await fetch(`${server.url}/api/v1/me`, { headers: { authorization: 'Bearer jkc_wrong' } });
      }
      const base = `${server.url.replace('http://', 'ws://')}/api/v1/events`;
      const wrong = new Socket(base, { authorization: 'Bearer jkc_wrong' });
      assert.deepEqual(await wrong.closed, {
        code: 1013,
        reason: 'too many failed logins from this address; try again in 10 minutes',
      });
      const host = new Socket(base, { authorization: `Bearer ${HOST_TOKEN}` });
      await host.next('hello');
      host.close();
    } finally {
      await server.close();
    }
  });
});

// A live connection whose browser is gone without a goodbye (the network lost, a laptop shut): the upgrade is made,
// and then nothing more is read or answered, pings included. Resolves once the upgrade is through.
function silentTab(url: string, cookie: string): Promise<net.Socket> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), hostname, () => {
      socket.write(
        'GET /api/v1/events HTTP/1.1\r\n' +
          `Host: ${hostname}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n` +
          `Cookie: ${cookie}\r\nOrigin: ${url}\r\n\r\n`,
      );
    });
    socket.once('data', (data) => {
      if (!data.toString('latin1').startsWith('HTTP/1.1 101')) reject(new Error(data.toString('latin1')));
      // From here on it is silent.
      socket.pause();
      resolve(socket);
    });
    socket.on('error', () => {});
  });
}

describe('live connections are capped', () => {
  it('make room for a tab of a login whose other tabs are gone without a goodbye, within moments', async () => {
    const server = await testServer({ listen: true, live: { perLogin: 2, probeMs: 300 } });
    const silent: net.Socket[] = [];
    const sockets: Socket[] = [];
    try {
      server.directory.join(GUILD, ALICE);
      const alice = await sessionFor(server, ALICE);
      // Two tabs whose browser lost the network: they still hold the login's two places.
      silent.push(await silentTab(server.url, alice.cookie), await silentTab(server.url, alice.cookie));
      const base = `${server.url.replace('http://', 'ws://')}/api/v1/events`;
      const open = () => {
        const socket = new Socket(base, { cookie: alice.cookie, origin: server.url });
        sockets.push(socket);
        return socket;
      };
      // The browser comes back: its new tab is over the cap for now, and that wakes the two up with a ping.
      assert.deepEqual(await open().closed, {
        code: 1013,
        reason: 'too many live connections for this login; close a tab or two',
      });
      // They do not answer, so they are let go; the next try, as the panel makes it by itself, gets in.
      await new Promise((resolve) => setTimeout(resolve, 600));
      await open().next('hello');
      assert.equal(server.web.hub.counts().connections, 1);
    } finally {
      for (const socket of sockets) socket.close();
      for (const socket of silent) socket.destroy();
      await server.close();
    }
  });

  it('keep a tab that stalls for a moment, and give a tab the time a phone on a slow line takes to answer', async () => {
    // Fifteen seconds to answer a probe by default: a pong takes a fraction of a second from a browser that is there,
    // but a phone in a tunnel, or a ping stuck behind a big message, can stall for several. Five closed a tab that
    // stalled for six, and its reconnect was then refused because the tab knocking had taken its place.
    assert.ok((DEFAULT_LIVE_LIMITS.probeMs ?? 0) >= 15_000, `${DEFAULT_LIVE_LIMITS.probeMs} ms`);
    // The same at a smaller scale: a probe of 1.2 s, and a tab whose line stalls for 0.6 s of it.
    const server = await testServer({ listen: true, live: { perLogin: 2, probeMs: 1200 } });
    const clients: WebSocketClient[] = [];
    try {
      server.directory.join(GUILD, ALICE);
      const alice = await sessionFor(server, ALICE);
      const base = `${server.url.replace('http://', 'ws://')}/api/v1/events?guild=${GUILD}`;
      const tab = () =>
        new Promise<WebSocketClient>((resolve) => {
          const client = new WebSocketClient(base, { headers: { cookie: alice.cookie, origin: server.url } });
          clients.push(client);
          client.on('error', () => {});
          client.once('open', () => resolve(client));
        });
      const phone = await tab();
      await tab();
      // The phone's line stalls: it reads nothing (pings included, which ws answers as it reads them).
      (phone as unknown as { _socket: net.Socket })._socket.pause();
      const knock = new Socket(base, { cookie: alice.cookie, origin: server.url });
      assert.equal((await knock.closed).code, 1013);
      await new Promise((resolve) => setTimeout(resolve, 600));
      (phone as unknown as { _socket: net.Socket })._socket.resume();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      // The probe is over: the phone answered in time and keeps its place; the login still has its two tabs.
      assert.equal(phone.readyState, WebSocketClient.OPEN);
      assert.equal(server.web.hub.counts().connections, 2);
    } finally {
      for (const client of clients) client.terminate();
      await server.close();
    }
  });

  it('in all, per login and per address, closing the one over a cap with 1013 and why; the host counts in all only', async () => {
    const server = await testServer({ listen: true, live: { total: 4, perLogin: 2, perAddress: 3 } });
    const sockets: Socket[] = [];
    try {
      server.directory.join(GUILD, ALICE);
      const base = `${server.url.replace('http://', 'ws://')}/api/v1/events`;
      const open = (headers: Record<string, string>) => {
        const socket = new Socket(base, headers);
        sockets.push(socket);
        return socket;
      };
      // Two tabs of one login, and a third: over the cap for that login.
      const first = await sessionFor(server, ALICE);
      const asFirst = { cookie: first.cookie, origin: server.url };
      await open(asFirst).next('hello');
      await open(asFirst).next('hello');
      assert.deepEqual(await open(asFirst).closed, {
        code: 1013,
        reason: 'too many live connections for this login; close a tab or two',
      });
      // Another login from the same address: its first tab fits, the next is one too many from this address.
      const second = await sessionFor(server, ALICE);
      const asSecond = { cookie: second.cookie, origin: server.url };
      await open(asSecond).next('hello');
      assert.deepEqual(await open(asSecond).closed, {
        code: 1013,
        reason: 'too many live connections from this address; close a tab or two',
      });
      // The host is not held to those two caps, only to the total: the fourth connection fits, the fifth does not.
      await open({ authorization: `Bearer ${HOST_TOKEN}` }).next('hello');
      assert.deepEqual(await open({ authorization: `Bearer ${HOST_TOKEN}` }).closed, {
        code: 1013,
        reason: 'jukecord has as many live connections as it allows',
      });
      // Three refusals, one line in the log (a crowd knocking again and again must not fill it).
      const told = server.logs.records.filter((record) => record.msg === 'refused live connections');
      assert.equal(told.length, 1);
      // A tab closed frees its place.
      const [tab] = sockets;
      tab?.close();
      await tab?.closed;
      await new Promise((resolve) => setTimeout(resolve, 50));
      await open(asFirst).next('hello');
      assert.equal(server.web.hub.counts().connections, 4);
    } finally {
      for (const socket of sockets) socket.close();
      await server.close();
    }
  });
});

describe('what one live connection may send', () => {
  // A connection's end, waited for a few seconds at most: one left open is said to be.
  const ending = (socket: Socket) =>
    Promise.race([socket.closed, new Promise((resolve) => setTimeout(() => resolve('still open'), 3000))]);

  // A token of the host's for a dashboard, which is held to a login's limits.
  async function readToken(server: TestServer): Promise<string> {
    const made = await fetch(`${server.url}/api/v1/tokens`, {
      method: 'POST',
      headers: { authorization: `Bearer ${HOST_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'dashboard', scope: 'read' }),
    });
    return ((await made.json()) as { token: string }).token;
  }

  it('closes a connection that floods subscribes (1008, with why), after the few a person switching servers sends', async () => {
    const server = await testServer({ listen: true });
    const sockets: Socket[] = [];
    try {
      const base = `${server.url.replace('http://', 'ws://')}/api/v1/events`;
      const headers = { authorization: `Bearer ${await readToken(server)}` };
      // Five at once, as a person clicking through servers: each answered.
      const person = new Socket(base, headers);
      sockets.push(person);
      await person.next('hello');
      for (let i = 0; i < 5; i += 1) person.send({ type: 'subscribe', guild: GUILD });
      await person.next('state');
      // A loop sending them as fast as it can: closed after the same five, and not answered past them.
      const flood = new Socket(base, headers);
      sockets.push(flood);
      await flood.next('hello');
      for (let i = 0; i < 200; i += 1) flood.send({ type: 'subscribe', guild: GUILD });
      assert.deepEqual(await ending(flood), { code: 1008, reason: TOO_MUCH_SENT });
      assert.ok(flood.messages.filter((message) => message.type === 'state').length <= LIVE_SENDS.subscribe.burst);
      // The person's connection is not touched by the other's flood.
      assert.equal(person.socket.readyState, WebSocket.OPEN);
      // Pings past the panel's three at once, and any message past twenty at once, are closed the same way.
      const pinging = new Socket(base, headers);
      sockets.push(pinging);
      await pinging.next('hello');
      for (let i = 0; i < 3; i += 1) pinging.send({ type: 'ping', t: i });
      await pinging.next('pong');
      pinging.send({ type: 'ping', t: 3 });
      assert.deepEqual(await ending(pinging), { code: 1008, reason: TOO_MUCH_SENT });
      const chatty = new Socket(base, headers);
      sockets.push(chatty);
      await chatty.next('hello');
      for (let i = 0; i < 21; i += 1) chatty.send({ type: 'listening', on: i % 2 === 0 });
      assert.deepEqual(await ending(chatty), { code: 1008, reason: TOO_MUCH_SENT });
    } finally {
      for (const socket of sockets) socket.close();
      await server.close();
    }
  });

  it("holds a listening link's guest to the same, and counts subscribes against the login's reads", async () => {
    // Reads at one in ten seconds, three at once, so a few subscribes use them up whatever the machine's pace.
    const server = await testServer({ listen: true, rates: { reads: { perSecond: 0.1, burst: 3 } } });
    const sockets: Socket[] = [];
    try {
      const base = `${server.url.replace('http://', 'ws://')}/api/v1/events`;
      // A guest of a listening link floods: closed as any connection is.
      const made = await fetch(`${server.url}/api/v1/guilds/${GUILD}/listen-links`, {
        method: 'POST',
        headers: { authorization: `Bearer ${HOST_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ days: 1 }),
      });
      const code = new URL(((await made.json()) as { url: string }).url).hash.slice(1);
      const used = await fetch(`${server.url}/auth/listen`, {
        method: 'POST',
        headers: { origin: server.url, 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const cookie = String(used.headers.get('set-cookie')).split(';')[0] ?? '';
      const guest = new Socket(`${base}?guild=${GUILD}`, { cookie, origin: server.url });
      sockets.push(guest);
      await guest.next('state');
      for (let i = 0; i < 200; i += 1) guest.send({ type: 'subscribe', guild: GUILD });
      assert.deepEqual(await ending(guest), { code: 1008, reason: TOO_MUCH_SENT });
      // A token's subscribes are reads: the one in the address and two more use the three up, and one of the next is
      // told to come back later (1013), as a read is answered 429 (five sent at once are what a connection may send).
      const headers = { authorization: `Bearer ${await readToken(server)}` };
      const reader = new Socket(`${base}?guild=${GUILD}`, headers);
      sockets.push(reader);
      await reader.next('state');
      for (let i = 0; i < 5; i += 1) reader.send({ type: 'subscribe', guild: GUILD });
      assert.deepEqual(await ending(reader), {
        code: 1013,
        reason: 'too many requests at once; try again in a moment',
      });
      // The host's own connection is held to no rate of reads, only to what a connection may send.
      const host = new Socket(`${base}?guild=${GUILD}`, { authorization: `Bearer ${HOST_TOKEN}` });
      sockets.push(host);
      await host.next('state');
      for (let i = 0; i < 4; i += 1) host.send({ type: 'subscribe', guild: GUILD });
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(host.socket.readyState, WebSocket.OPEN);
    } finally {
      for (const socket of sockets) socket.close();
      await server.close();
    }
  });
});

describe('the caps of live connections and a token the host made', () => {
  it('holds such a token to the per-login cap as a login of its own, and the host token to the total only', async () => {
    const server = await testServer({ listen: true, live: { total: 10, perLogin: 2, perAddress: 10 } });
    const sockets: Socket[] = [];
    try {
      // A read-only token the host made for a stream overlay: the host's in what it may do, a login for the caps.
      const made = await fetch(`${server.url}/api/v1/tokens`, {
        method: 'POST',
        headers: { authorization: `Bearer ${HOST_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'overlay', scope: 'read' }),
      });
      const overlay = { authorization: `Bearer ${((await made.json()) as { token: string }).token}` };
      const base = `${server.url.replace('http://', 'ws://')}/api/v1/events`;
      const open = (headers: Record<string, string>) => {
        const socket = new Socket(base, headers);
        sockets.push(socket);
        return socket;
      };
      await open(overlay).next('hello');
      await open(overlay).next('hello');
      // The third is one too many for that login: such a token took every place there was (up to the total). Waited
      // for a few seconds at most: one let in stays open, and is said to be.
      const third = open(overlay);
      const outcome = await Promise.race([
        third.closed,
        new Promise((resolve) => setTimeout(() => resolve('still open'), 3000)),
      ]);
      assert.deepEqual(outcome, {
        code: 1013,
        reason: 'too many live connections for this login; close a tab or two',
      });
      // The host token itself is held to the total alone.
      for (let i = 0; i < 4; i += 1) await open({ authorization: `Bearer ${HOST_TOKEN}` }).next('hello');
      assert.equal(server.web.hub.counts().connections, 6);
    } finally {
      for (const socket of sockets) socket.close();
      await server.close();
    }
  });
});

describe('the cap of live connections, changed while jukecord runs (JUKECORD_LIVE_MAX applies at once)', () => {
  it('keeps the connections open under a lower cap and lets new ones in under a higher one', async () => {
    const server = await testServer({ listen: true, live: { total: 3, perLogin: 10, perAddress: 10 } });
    const sockets: Socket[] = [];
    try {
      const base = `${server.url.replace('http://', 'ws://')}/api/v1/events`;
      const open = () => {
        const socket = new Socket(base, { authorization: `Bearer ${HOST_TOKEN}` });
        sockets.push(socket);
        return socket;
      };
      await open().next('hello');
      await open().next('hello');
      // Lowered under what is open: both stay, a third is refused.
      server.web.hub.setTotal(2);
      assert.equal(server.web.hub.counts().connections, 2);
      assert.deepEqual(await open().closed, {
        code: 1013,
        reason: 'jukecord has as many live connections as it allows',
      });
      // Raised: the next one fits.
      server.web.hub.setTotal(5);
      await open().next('hello');
      assert.equal(server.web.hub.counts().connections, 3);
    } finally {
      for (const socket of sockets) socket.close();
      await server.close();
    }
  });
});

describe('votes to skip, live', () => {
  it('counts a browser listening as a person who may vote, and tells every panel how the vote stands', async () => {
    const server = await testServer({
      listen: true,
      found: { two: [exampleTrack('va'), exampleTrack('vb')] },
    });
    const sockets: Socket[] = [];
    try {
      const base = server.url.replace('http://', 'ws://');
      // Alice has no DJ role in a server that has one; Bob is in the bot's voice channel.
      server.directory.join(GUILD, ALICE);
      await server.store.settings.setDjRole(GUILD, DJ_ROLE);
      server.voice.inVoice.set(GUILD, [BOB]);
      const host = { guildId: GUILD, userId: null, mayControl: true, mayManage: true };
      await server.actions.add(host, 'two');
      server.media.finish(180_000);
      const watcher = new Socket(`${base}/api/v1/events?guild=${GUILD}`, { authorization: `Bearer ${HOST_TOKEN}` });
      sockets.push(watcher);
      const state = await watcher.next('state');
      assert.deepEqual(state.votes, { on: true, votes: 0, needed: 1, voted: false });
      // Not listening yet: Alice may not vote.
      const alice = { guildId: GUILD, userId: ALICE, mayControl: false, mayManage: false };
      await assert.rejects(() => server.actions.skip(alice), /only people listening can vote to skip/);
      // Her browser listens along: she counts among the people listening.
      const { cookie } = await sessionFor(server, ALICE);
      const browser = new Socket(`${base}/api/v1/events?guild=${GUILD}`, { cookie, origin: server.url });
      sockets.push(browser);
      await browser.next('state');
      browser.send({ type: 'listening', on: true });
      await watcher.next('listeners');
      assert.deepEqual(server.web.hub.listeningPeople(GUILD), [ALICE]);
      // Alice in a browser, Bob and a third person in voice: three people, two votes needed.
      server.voice.inVoice.set(GUILD, [BOB, '300000000000000003']);
      const told = watcher.next('votes');
      const hers = browser.next('votes');
      assert.deepEqual((await server.actions.skip(alice)).votes, { votes: 1, needed: 2 });
      // Every panel hears how the vote stands; only Alice's hears that the vote is hers.
      assert.deepEqual((await told).votes, { on: true, votes: 1, needed: 2, voted: false });
      assert.deepEqual((await hers).votes, { on: true, votes: 1, needed: 2, voted: true });
      // A page of hers opened again (a reload, another tab) has it in its state.
      const again = new Socket(`${base}/api/v1/events?guild=${GUILD}`, { cookie, origin: server.url });
      sockets.push(again);
      assert.deepEqual((await again.next('state')).votes, { on: true, votes: 1, needed: 2, voted: true });
    } finally {
      for (const socket of sockets) socket.close();
      await server.close();
    }
  });
});

describe('the voice sound, live', () => {
  it('sends the sound with the state and each change of it to every panel', async () => {
    const server = await testServer({ listen: true });
    try {
      const base = server.url.replace('http://', 'ws://');
      const panel = new Socket(`${base}/api/v1/events?guild=${GUILD}`, { authorization: `Bearer ${HOST_TOKEN}` });
      try {
        assert.deepEqual((await panel.next('state')).sound, { volume: 100, preset: 'off' });
        const told = panel.next('sound');
        await server.actions.sound({ guildId: GUILD, userId: null, mayControl: true, mayManage: true }, 'bright');
        assert.deepEqual((await told).sound, { volume: 100, preset: 'bright' });
      } finally {
        panel.close();
      }
    } finally {
      await server.close();
    }
  });
});

/**
 * A TCP proxy between the tests and a database server that, on asking, does what a pooler in transaction mode does
 * between two transactions (PgBouncer's transaction pooling, a cloud database's proxy): the statements a client sends
 * from then on run on another session of the server's, while the session it had, and whatever it holds there (its
 * locks), stays open for the pooler, which keeps it. The client is told nothing: its connection to the proxy goes on.
 *
 * The other session is logged in by the proxy itself, with the address's user and password, through the database's
 * own driver, whose connection is then taken over byte for byte: the client's next statement goes to it, its answers
 * back to the client. A connection with TLS cannot be handed over so (its keys are the client's); the tests skip it.
 */
import net from 'node:net';
import type { ServerAddress } from '../../src/store/address.ts';

/** A proxy on 127.0.0.1 to one server. */
export interface PoolerProxy {
  /** Where the proxy listens. */
  readonly port: number;
  /**
   * Hands every client's connection to a new session of the server's, between two of its statements (once it has been
   * quiet a moment), keeping the session it had open, as a pooler keeps it.
   */
  handOver(): Promise<void>;
  /** Ends every connection both ways, the sessions kept among them, and stops listening. */
  close(): Promise<void>;
}

// One client's connection through the proxy: the client's end, the session's end it is wired to now, and when either
// last said something (by the steady clock).
interface Pair {
  readonly client: net.Socket;
  server: net.Socket;
  heardAt: number;
}

// How long a connection is quiet before it is handed over: between two of its statements, never within one.
const QUIET_MS = 150;

// A new session of the server's, logged in with the address's user and password by the driver of its kind, and the
// socket it is on, taken from the driver (nothing of the driver's listens to it any more).
async function newSession(address: ServerAddress): Promise<net.Socket> {
  let socket: net.Socket;
  if (address.kind === 'postgres') {
    const { default: pg } = await import('pg');
    const client = new pg.Client({
      host: address.host,
      port: address.port,
      user: address.user,
      ...(address.password === null ? {} : { password: address.password }),
      database: address.database,
      // The schema the address names, as the client's own session had it.
      ...(address.schema === null ? {} : { options: `-c search_path=${address.schema}` }),
    });
    await client.connect();
    socket = (client as unknown as { connection: { stream: net.Socket } }).connection.stream;
  } else {
    const { default: mysql } = await import('mysql2/promise');
    const connection = await mysql.createConnection({
      host: address.host,
      port: address.port,
      user: address.user,
      ...(address.password === null ? {} : { password: address.password }),
      database: address.database,
    });
    socket = (connection as unknown as { connection: { stream: net.Socket } }).connection.stream;
  }
  // The driver's own listeners go: what the session says from now on is the client's.
  for (const event of ['data', 'end', 'close', 'error', 'timeout']) socket.removeAllListeners(event);
  socket.setTimeout(0);
  socket.on('error', () => {});
  return socket;
}

/** Starts a proxy to the server `address` names. */
export async function poolerProxy(address: ServerAddress): Promise<PoolerProxy> {
  const pairs: Pair[] = [];
  // The sessions handed away, kept open as a pooler keeps its connections to the server, until close.
  const kept: net.Socket[] = [];
  // Wires a session's end to a client: what it says goes to the client, and it goes with the client.
  const wire = (pair: Pair, server: net.Socket): void => {
    server.on('data', (data) => {
      // Only the session the client is wired to now speaks to it.
      if (pair.server !== server) return;
      pair.heardAt = performance.now();
      if (!pair.client.destroyed) pair.client.write(data);
    });
    // The server ended it (a session ended, the server stopping): the client's end too, while it is the client's.
    server.on('close', () => {
      if (pair.server === server) pair.client.destroy();
    });
  };
  const proxy = net.createServer((client) => {
    const server = net.connect(address.port, address.host);
    server.on('error', () => {});
    client.on('error', () => {});
    const pair: Pair = { client, server, heardAt: performance.now() };
    pairs.push(pair);
    wire(pair, server);
    client.on('data', (data) => {
      pair.heardAt = performance.now();
      pair.server.write(data);
    });
    // The client gone: the session it is wired to now ends too; one handed away stays, kept.
    client.on('close', () => pair.server.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', () => resolve()));
  return {
    port: (proxy.address() as net.AddressInfo).port,
    handOver: async () => {
      for (const pair of pairs) {
        if (pair.client.destroyed) continue;
        const session = await newSession(address);
        // Between two statements: once neither side has said anything for a moment.
        while (performance.now() - pair.heardAt < QUIET_MS) await new Promise((resolve) => setTimeout(resolve, 20));
        kept.push(pair.server);
        pair.server = session;
        wire(pair, session);
      }
    },
    close: async () => {
      for (const pair of pairs) {
        pair.client.destroy();
        pair.server.destroy();
      }
      for (const session of kept) session.destroy();
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
    },
  };
}

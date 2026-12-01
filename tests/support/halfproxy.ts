/**
 * A TCP proxy between the tests and a database server that cuts connections on the client's side alone, as a proxy, a
 * load balancer or a NAT that forgot a flow does: the client sees its connection reset, while the server keeps its end
 * open, and with it the session and its locks, until its own idle limit ends it. Or, on asking, the database restarting
 * as the client behind it meets it: every session ended (the server lets their locks go), and no connection taken for a
 * while, where every other client of the server goes on reaching it.
 */
import net from 'node:net';

/** A proxy on 127.0.0.1 to one server. */
export interface HalfProxy {
  /** Where the proxy listens. */
  readonly port: number;
  /** Resets every connection made through it on the client's side, keeping each server's side open. */
  cutClients(): void;
  /** Takes no new connection from now on (a client cut off cannot come back through it); those made stay. */
  refuse(): void;
  /**
   * Ends every connection made through it both ways, as a database that restarts ends its sessions, and turns new ones
   * away (reset at once) until up(): the client finds its database gone, and its sessions with their locks.
   */
  down(): void;
  /** Takes new connections through to the server again: the database is back. */
  up(): void;
  /** Ends every connection both ways, and stops listening. */
  close(): Promise<void>;
}

/** Starts a proxy to the server at `host` and `port`. */
export async function halfProxy(host: string, port: number): Promise<HalfProxy> {
  // Each connection through it: the client's end, the server's end, and whether it was cut on purpose.
  const pairs: { client: net.Socket; server: net.Socket; cut: boolean }[] = [];
  // Whether the database is down for the clients behind it (see down): a new connection is reset at once.
  let isDown = false;
  const proxy = net.createServer((client) => {
    if (isDown) {
      client.on('error', () => {});
      client.resetAndDestroy();
      return;
    }
    const server = net.connect(port, host);
    const pair = { client, server, cut: false };
    pairs.push(pair);
    // A reset or a refusal is what a test makes happen: nothing to throw.
    client.on('error', () => {});
    server.on('error', () => {});
    client.on('data', (data) => server.write(data));
    server.on('data', (data) => {
      if (!client.destroyed) client.write(data);
    });
    // The client gone by itself: the server's end too. Cut on purpose: the server's end stays open, as it would.
    client.on('close', () => {
      if (!pair.cut) server.destroy();
    });
    // The server ended it (its idle limit, a session ended): the client's end goes too.
    server.on('close', () => client.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', () => resolve()));
  return {
    port: (proxy.address() as net.AddressInfo).port,
    cutClients: () => {
      for (const pair of pairs) {
        if (pair.client.destroyed) continue;
        pair.cut = true;
        pair.client.resetAndDestroy();
      }
    },
    refuse: () => {
      proxy.close();
    },
    down: () => {
      isDown = true;
      // Both ends of each: the server ends the session as its client goes, and lets its locks go with it.
      for (const pair of pairs.splice(0)) {
        pair.client.destroy();
        pair.server.destroy();
      }
    },
    up: () => {
      isDown = false;
    },
    close: async () => {
      for (const pair of pairs) {
        pair.client.destroy();
        pair.server.destroy();
      }
      // Already closed by refuse: an error that says so, which is no trouble here.
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
    },
  };
}

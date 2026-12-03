/**
 * The way out for yt-dlp: a small HTTP proxy on 127.0.0.1 that yt-dlp is told to use (--proxy), which connects only
 * to addresses on the public internet.
 *
 * The check before a lookup (address.ts) sees the address someone typed and nothing after it. yt-dlp then follows
 * redirects, opens a playlist's entries and fetches the media, and a name can answer differently the second time it
 * is asked. Every one of those connections comes through here: the name is resolved here, the address is checked
 * here, and the connection goes to that very address, so nothing yt-dlp does can reach the machine itself, the home
 * network, or the other containers and pods. A refused connection gets the same answer whatever is behind it, so the
 * refusal says nothing about the network either.
 *
 * HTTPS comes as CONNECT host:port (the proxy carries the encrypted bytes and sees no content); plain HTTP comes as a
 * request with a full address, which is passed on with the proxy's own headers removed.
 *
 * Behind a proxy the environment names (proxy.ts: HTTPS_PROXY, HTTP_PROXY, NO_PROXY), each connection is checked the
 * same way first, and then asked of that proxy by name instead of made directly: an address on a private network, or
 * a name this machine's name servers place on one, is refused before the proxy hears of it. A name they cannot answer
 * for (only the proxy reaches the internet's name servers) goes to the proxy, which looks it up.
 */
import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import type { Logger } from '../log.ts';
import { isPrivateAddress, type Lookup, NoAnswerError, resolveAll } from './address.ts';
import { DIRECT, type ProxyRules, shownProxy, tunnel, viaProxy } from './proxy.ts';

/** The running proxy: its address for yt-dlp's --proxy, and a way to stop it. */
export interface EgressGuard {
  readonly url: string;
  /**
   * What the proxy the environment names said when it last did not carry a connection, if that was at `since` or
   * after and it has carried none since (it does not answer, or wants a login of its own); null otherwise. A run of
   * yt-dlp cut off at its time limit asks it: yt-dlp tries again and again, quietly, and its time limit said only
   * that getting the track took too long.
   */
  troubleSince(since: number): string | null;
  close(): Promise<void>;
}

export interface EgressOptions {
  readonly log: Logger;
  /** Resolves a name to its addresses (tests replace it); the system resolver by default. */
  readonly lookup?: Lookup;
  /** Whether an address may be connected to (tests replace it); public addresses only by default. */
  readonly allowed?: (address: string) => boolean;
  /** How long a connection may sit without a byte either way (default two minutes). */
  readonly idleMs?: number;
  /** How long one address may take to accept a connection before the next is tried (default ten seconds). */
  readonly connectMs?: number;
  /** The proxy each connection goes through, as the environment names it (proxy.ts); none by default. */
  readonly proxy?: ProxyRules;
}

// The answer to a refused connection: the same words for every refusal, whatever the address hides.
const REFUSED = 'jukecord does not fetch from private networks';
// The answer for a name with no address at all (a mistyped site), which is not a refusal.
const UNKNOWN = 'no such site';
// The answer when no name server answered at all: this machine is off the internet (core/reasons.ts knows the words).
const OFFLINE = 'jukecord cannot reach the internet';

// The answer when the proxy did not carry a connection: the same words, then the proxy's own (no password, one line).
function throughProxy(error: unknown): string {
  const said = error instanceof Error ? error.message : String(error);
  return `${OFFLINE}: ${said}`.replace(/[\r\n]+/g, ' ').slice(0, 300);
}

// Headers that belong to one hop (to the proxy) and must not travel on (RFC 9110 7.6.1).
const HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** Starts the proxy on 127.0.0.1 at a free port. */
export async function startEgressGuard(options: EgressOptions): Promise<EgressGuard> {
  const log = options.log;
  // DNS asked directly with a time limit (address.ts), not the system resolver on Node's shared worker threads.
  const lookup = options.lookup ?? ((host, proxied) => resolveAll(host, proxied));
  const allowed = options.allowed ?? ((address: string) => !isPrivateAddress(address));
  const idleMs = options.idleMs ?? 120_000;
  const connectMs = options.connectMs ?? 10_000;
  const proxies = options.proxy ?? DIRECT;
  // Open tunnels: the HTTP server lets go of a socket once it is a tunnel, so closing has to end them by hand.
  const tunnels = new Set<Duplex>();
  // The proxy's last failure to carry a connection (its words, and when), and when it last carried one (troubleSince).
  let failure: { readonly at: number; readonly said: string } | null = null;
  let carried = 0;
  const proxyFailed = (said: string): void => {
    failure = { at: Date.now(), said };
  };
  const proxyCarried = (): void => {
    carried = Date.now();
  };

  // Where a host leads: its allowed addresses, IPv4 first (a container often has no IPv6 route, and a name answers
  // with both), or why there are none (no address at all, or only private ones). Through a proxy (`proxied`), the
  // checks are the same, every address of the name public, and a name the name servers here cannot answer for is let
  // through to the proxy, which reaches the ones that can (its addresses then empty: the proxy connects by name).
  const target = async (
    host: string,
    proxied: boolean,
  ): Promise<{ addresses: string[] } | { status: 403 | 502; reason: string }> => {
    // "[::1]" in an address is "::1" to the resolver.
    const bare = host.replace(/^\[|\]$/g, '');
    let addresses: string[];
    try {
      addresses = net.isIP(bare) ? [bare] : await lookup(bare, proxied);
    } catch (error) {
      if (proxied) return { addresses: [] };
      return { status: 502, reason: error instanceof NoAnswerError ? OFFLINE : UNKNOWN };
    }
    if (addresses.length === 0) return proxied ? { addresses: [] } : { status: 502, reason: UNKNOWN };
    const usable = addresses.filter((candidate) => allowed(candidate));
    // Through a proxy, one private address of the name is enough to refuse: the proxy looks the name up itself, and
    // could take that one.
    if (usable.length > 0 && (!proxied || usable.length === addresses.length)) {
      return { addresses: [...usable].sort((a, b) => net.isIP(a) - net.isIP(b)) };
    }
    log.debug('refused a connection', { host: bare });
    return { status: 403, reason: REFUSED };
  };

  const server = http.createServer((request, response) => {
    // A plain HTTP request through a proxy names the full address ("GET http://host/path").
    let url: URL;
    try {
      url = new URL(request.url ?? '');
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (url.protocol !== 'http:') {
      response.writeHead(400).end();
      return;
    }
    const port = Number(url.port || 80);
    const proxy = proxies.forTarget('http:', url.hostname.replace(/^\[|\]$/g, ''), port);
    void target(url.hostname, proxy !== null).then((found) => {
      if (!('addresses' in found)) {
        response.writeHead(found.status, found.reason).end();
        return;
      }
      // Plain HTTP goes to the first address only: a request body already sent cannot be sent to a second one.
      const address = found.addresses[0];
      // The request goes on to the checked address, with the name it asked for in Host and this hop's headers gone.
      const headers: http.OutgoingHttpHeaders = {};
      for (const [name, value] of Object.entries(request.headers)) {
        if (!HOP_HEADERS.has(name) && value !== undefined) headers[name] = value;
      }
      headers.host = url.host;
      // Through the proxy: the full address on the request line, as a client of a proxy sends it; directly, the
      // checked address with the path.
      const through = proxy ? viaProxy(proxy, url, {}) : null;
      // Whether the proxy took the connection: an error before it did is the proxy's, not the site's.
      let reached = false;
      const upstream = (through?.client ?? http).request(
        {
          ...(through
            ? { ...through.options, headers: { ...headers, ...through.options.headers } }
            : { host: address, port, path: `${url.pathname}${url.search}`, headers }),
          method: request.method,
          setHost: false,
        },
        (answer) => {
          // The proxy's own refusal (407: it wants a login of its own), which no site gives: said with the proxy's words,
          // as a tunnel it refused is. Passed on as it came, it read as the site's refusal.
          if (proxy && answer.statusCode === 407) {
            answer.resume();
            const said = answer.statusMessage ? ` ${answer.statusMessage}` : '';
            const refusal = `the proxy ${shownProxy(proxy)} answered 407${said} for ${url.host}`;
            proxyFailed(refusal);
            response.writeHead(502, throughProxy(refusal));
            response.end();
            return;
          }
          // Through the proxy, an answer of the site's: the proxy carries connections.
          if (proxy) proxyCarried();
          const back: http.OutgoingHttpHeaders = {};
          for (const [name, value] of Object.entries(answer.headers)) {
            if (!HOP_HEADERS.has(name) && value !== undefined) back[name] = value;
          }
          response.writeHead(answer.statusCode ?? 502, answer.statusMessage, back);
          answer.pipe(response);
          // The site's answer ended before it was whole (the site went away, or went quiet and was cut off): the answer
          // to yt-dlp cannot be finished either, so its connection is closed, which tells yt-dlp the body is short.
          // Ending it normally instead would leave yt-dlp waiting for the rest of a body that never comes.
          answer.on('close', () => {
            if (!answer.complete) response.destroy();
          });
        },
      );
      // The connection made: what fails from here on is the site's (through the proxy, or directly).
      upstream.on('socket', (socket) => socket.once('connect', () => (reached = true)));
      // A quiet site is cut off; the error below then ends the answer to yt-dlp too.
      upstream.setTimeout(idleMs, () => upstream.destroy(new Error('the site went quiet')));
      upstream.on('error', (error) => {
        // The site did not answer: a plain 502, as any proxy would say. Once the answer has begun, there is no status
        // left to give: the connection to yt-dlp is closed instead.
        if (response.headersSent) {
          response.destroy();
          return;
        }
        // The proxy itself did not take the connection: said with its address, as a tunnel it did not carry is.
        if (proxy && !reached) {
          const away = `the proxy ${shownProxy(proxy)} did not answer (${error.message})`;
          proxyFailed(away);
          response.writeHead(502, throughProxy(away));
        } else response.writeHead(502);
        response.end();
      });
      // yt-dlp gave up (a skip): the request to the site is not needed any more.
      response.on('close', () => {
        if (!response.writableFinished) upstream.destroy();
      });
      request.pipe(upstream);
    });
  });

  // Carries a tunnel's bytes both ways once its far end is connected (to the checked address, or through the proxy):
  // a quiet tunnel is cut off, and either end closing closes the other.
  const carry = (client: Duplex, upstream: Duplex, head: Buffer): void => {
    const timed = upstream as Duplex & { setTimeout?: (ms: number, then: () => void) => void };
    timed.setTimeout?.(idleMs, () => upstream.destroy());
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    // Bytes the client sent after the CONNECT line (a TLS hello, sometimes) go first.
    if (head.length > 0) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
    client.on('close', () => upstream.destroy());
    // The site's side closed without ending (it reset, or went quiet and was cut off): yt-dlp's side is closed too, or
    // it would wait on a tunnel that carries nothing any more. A clean end is passed on by the pipe.
    upstream.on('close', () => {
      if (!upstream.readableEnded) client.destroy();
    });
    upstream.on('error', () => client.destroy());
  };

  // HTTPS: "CONNECT host:443". The proxy opens a TCP connection to the checked address and carries bytes both ways.
  server.on('connect', (request: http.IncomingMessage, client: Duplex, head: Buffer) => {
    const authority = request.url ?? '';
    const split = authority.lastIndexOf(':');
    const host = split > 0 ? authority.slice(0, split) : '';
    const port = Number(authority.slice(split + 1));
    client.on('error', () => client.destroy());
    tunnels.add(client);
    client.on('close', () => tunnels.delete(client));
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    const bare = host.replace(/^\[|\]$/g, '');
    const proxy = proxies.forTarget('https:', bare, port);
    void target(host, proxy !== null).then((found) => {
      if (!('addresses' in found)) {
        client.end(`HTTP/1.1 ${found.status} ${found.reason}\r\n\r\n`);
        return;
      }
      // Through the proxy: a tunnel of its to the name (checked above), carried as a direct one is.
      if (proxy) {
        tunnel(proxy, bare, port, { timeoutMs: connectMs }).then(
          (upstream) => {
            proxyCarried();
            if (client.destroyed) {
              upstream.destroy();
              return;
            }
            carry(client, upstream, head);
          },
          (error: unknown) => {
            log.debug('the proxy did not carry a connection', { host: bare, reason: String(error) });
            // Kept for a run of yt-dlp that its time limit ends meanwhile (troubleSince).
            proxyFailed(error instanceof Error ? error.message : String(error));
            if (client.writable) client.end(`HTTP/1.1 502 ${throughProxy(error)}\r\n\r\n`);
          },
        );
        return;
      }
      // Each allowed address in turn until one takes the connection, as a browser does with a name's addresses.
      const attempt = (index: number): void => {
        const address = found.addresses[index];
        if (address === undefined || client.destroyed) {
          if (client.writable) client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          return;
        }
        const upstream = net.connect({ host: address, port });
        let connected = false;
        // A short wait for the connection itself, the long one for a quiet connection after it.
        upstream.setTimeout(connectMs, () => upstream.destroy(new Error('no answer')));
        upstream.once('connect', () => {
          connected = true;
          // yt-dlp gave up while this address was being tried: nothing to carry.
          if (client.destroyed) {
            upstream.destroy();
            return;
          }
          carry(client, upstream, head);
        });
        upstream.on('error', () => {
          // Not connected yet: the next address. Connected: both ends close.
          if (!connected) attempt(index + 1);
          else client.destroy();
        });
      };
      attempt(0);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as net.AddressInfo).port;
  log.debug('yt-dlp goes through the address guard', { port });
  return {
    url: `http://127.0.0.1:${port}`,
    troubleSince: (since) => (failure && failure.at >= since && failure.at >= carried ? failure.said : null),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        // Open requests and tunnels (a download in progress) end too, or close() would wait for them.
        server.closeAllConnections();
        for (const tunnel of tunnels) tunnel.destroy();
      }),
  };
}

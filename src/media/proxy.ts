/**
 * The proxy the environment names, for jukecord's own requests to the internet: yt-dlp's (through the address guard,
 * egress.ts), the covers, the lyrics, other services' links, the doctor's look at yt-dlp's releases. Behind a network
 * whose only way out is a proxy (a school's, an office's), every track failed with "cannot reach the internet" while
 * curl, given the same variables, reached the sites.
 *
 * The variables are read as curl reads them: HTTPS_PROXY for https addresses, HTTP_PROXY for http ones (lowercase
 * first; curl reads http_proxy in lowercase alone, a defence for CGI programs, which jukecord is not), ALL_PROXY for
 * either when its own is not set, and NO_PROXY for the hosts that are reached directly: a name and every name under
 * it ("example.com" and ".example.com" alike), an IP address or a range of them ("10.0.0.0/8"), optionally with a
 * port, and "*" for every host. A proxy is an http:// or https:// address, with a user and password in it when it
 * asks for them; a SOCKS proxy is not one jukecord speaks, and is said so at the start.
 *
 * Node's own support (NODE_USE_ENV_PROXY) is not used: it sends every request of the process's global agent and fetch
 * through the proxy, the command's to 127.0.0.1 and a split's edge to its core among them unless NO_PROXY names them,
 * and it connects by its own lookup, past the address that jukecord checked (checked on Node 24.22 and 26.13).
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { type Duplex, PassThrough } from 'node:stream';
import tls from 'node:tls';

/** A proxy to go through. */
export interface HttpProxy {
  /** Its address, http: or https:, without a user or password. */
  readonly url: URL;
  /** The Proxy-Authorization its user and password make (Basic), or null when the address gives none. */
  readonly authorization: string | null;
}

/** Which requests go through which proxy, as the environment says. */
export interface ProxyRules {
  /** The proxy a request to this scheme, host and port goes through, or null to connect directly. */
  forTarget(scheme: 'http:' | 'https:', host: string, port: number): HttpProxy | null;
  /** The proxies and the exceptions in words (no password), for the start's line; null when none is set. */
  readonly described: string | null;
  /** What the environment names that jukecord cannot use (a SOCKS proxy, an address that does not read). */
  readonly problems: readonly string[];
}

/** No proxy at all: every request connects directly. */
export const DIRECT: ProxyRules = { forTarget: () => null, described: null, problems: [] };

/** A proxy that did not carry a request: it did not answer, or answered with a refusal (its status). */
export class ProxyError extends Error {
  override name = 'ProxyError';
  readonly status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}

/** A proxy's address as people may see it: without its user or password. */
export function shownProxy(proxy: HttpProxy): string {
  return proxy.url.href.replace(/\/$/, '');
}

// One exception of NO_PROXY: a name (and every name under it), an address or a range, and the port it is for (null:
// any).
type Exception =
  | { readonly kind: 'name'; readonly name: string; readonly port: number | null }
  | {
      readonly kind: 'range';
      readonly base: bigint;
      readonly bits: number;
      readonly v6: boolean;
      readonly port: number | null;
    };

// An IP address as a number (IPv4 in 32 bits, IPv6 in 128), for the ranges of NO_PROXY.
function addressNumber(address: string): { value: bigint; v6: boolean } | null {
  if (net.isIPv4(address)) {
    return {
      value: address.split('.').reduce((total, part) => (total << 8n) + BigInt(Number(part)), 0n),
      v6: false,
    };
  }
  if (!net.isIPv6(address)) return null;
  // The eight groups, "::" standing for the zero groups it leaves out (an IPv4 tail is read by its own rule).
  const [head = '', tail] = address.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups =
    tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right];
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return { value: groups.reduce((total, group) => (total << 16n) + BigInt(Number.parseInt(group, 16)), 0n), v6: true };
}

// The exceptions NO_PROXY names, in the order written ("*" handled by the caller).
function exceptionsOf(text: string): Exception[] {
  const exceptions: Exception[] = [];
  for (const raw of text.split(/[,\s]+/)) {
    let entry = raw.trim().toLowerCase();
    if (!entry) continue;
    // A port after the host ("example.com:8443", "[::1]:8795"), for that port alone.
    let port: number | null = null;
    const withPort = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(entry);
    if (withPort) {
      entry = withPort[1] ?? entry;
      port = Number(withPort[2]);
    }
    // An IPv6 address's brackets, around it alone or before a range's prefix ("[2001:db8::]/32").
    entry = entry.replace(/[[\]]/g, '');
    // An address, or a range of them in CIDR form.
    const [base = '', bits] = entry.split('/');
    const number = addressNumber(base);
    if (number) {
      const width = number.v6 ? 128 : 32;
      const prefix = bits === undefined ? width : Number(bits);
      if (Number.isInteger(prefix) && prefix >= 0 && prefix <= width) {
        exceptions.push({ kind: 'range', base: number.value, bits: prefix, v6: number.v6, port });
      }
      continue;
    }
    // A name: "example.com", ".example.com" and "*.example.com" all mean it and every name under it, as curl reads them.
    exceptions.push({ kind: 'name', name: entry.replace(/^\*?\./, ''), port });
  }
  return exceptions;
}

// Whether NO_PROXY's exceptions take a host and port in.
function excepted(exceptions: readonly Exception[], host: string, port: number): boolean {
  const bare = host
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  const number = addressNumber(bare);
  return exceptions.some((exception) => {
    if (exception.port !== null && exception.port !== port) return false;
    if (exception.kind === 'name') return bare === exception.name || bare.endsWith(`.${exception.name}`);
    if (!number || number.v6 !== exception.v6) return false;
    const width = exception.v6 ? 128 : 32;
    const shift = BigInt(width - exception.bits);
    return number.value >> shift === exception.base >> shift;
  });
}

/** The proxy rules the environment gives (see the module comment); none set is DIRECT. */
export function proxyRules(env: NodeJS.ProcessEnv = process.env): ProxyRules {
  // A variable as curl reads it: lowercase first, then uppercase; empty counts as unset (as jukecord's own settings).
  const read = (name: string): string | null => env[name]?.trim() || env[name.toUpperCase()]?.trim() || null;
  const problems: string[] = [];
  // A proxy's address: http:// when it names no scheme, as curl takes "squid:3128"; http and https alone.
  const parse = (name: string): HttpProxy | null => {
    const text = read(name);
    if (text === null) return null;
    let url: URL;
    try {
      url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
    } catch {
      problems.push(`${name.toUpperCase()} is not an address of a proxy; jukecord connects directly`);
      return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      problems.push(
        `${name.toUpperCase()} names a ${url.protocol.replace(':', '').toUpperCase()} proxy, which jukecord does not speak (http:// and https:// it does); jukecord connects directly`,
      );
      return null;
    }
    // Its user and password go into a header of their own, and nowhere else.
    const user = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    const authorization = user || password ? `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` : null;
    url.username = '';
    url.password = '';
    return { url, authorization };
  };
  const all = parse('all_proxy');
  const forHttps = parse('https_proxy') ?? all;
  const forHttp = parse('http_proxy') ?? all;
  if (!forHttps && !forHttp) return { ...DIRECT, problems };
  const noProxy = read('no_proxy') ?? '';
  // "*" alone: no host goes through a proxy (curl's way of turning it off).
  const everyHost = noProxy.split(/[,\s]+/).some((entry) => entry.trim() === '*');
  const exceptions = exceptionsOf(noProxy);
  const shown = [
    forHttps ? `https through ${shownProxy(forHttps)}` : null,
    forHttp ? `http through ${shownProxy(forHttp)}` : null,
    noProxy ? `not for ${noProxy}` : null,
  ].filter(Boolean);
  return {
    forTarget: (scheme, host, port) => {
      if (everyHost || excepted(exceptions, host, port)) return null;
      return scheme === 'https:' ? forHttps : forHttp;
    },
    described: shown.join('; '),
    problems,
  };
}

/**
 * Opens a tunnel through a proxy to host:port (CONNECT), for a connection that is TLS end to end with the site: the
 * proxy carries the bytes and sees none of them. The proxy's own refusal (403, 502 ...) is a ProxyError with its
 * status; a proxy that does not answer, one without.
 */
export function tunnel(
  proxy: HttpProxy,
  host: string,
  port: number,
  options: { readonly signal?: AbortSignal; readonly timeoutMs?: number } = {},
): Promise<Duplex> {
  return new Promise<Duplex>((resolve, reject) => {
    const authority = net.isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`;
    const client = proxy.url.protocol === 'https:' ? https : http;
    const request = client.request({
      host: proxy.url.hostname.replace(/^\[|\]$/g, ''),
      port: Number(proxy.url.port || (proxy.url.protocol === 'https:' ? 443 : 80)),
      method: 'CONNECT',
      path: authority,
      headers: { host: authority, ...(proxy.authorization ? { 'proxy-authorization': proxy.authorization } : {}) },
      // A connection of its own: the tunnel is the request's alone.
      agent: false,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.timeoutMs ? { timeout: options.timeoutMs } : {}),
    });
    request.once('connect', (answer, socket, head) => {
      if (answer.statusCode !== 200) {
        socket.destroy();
        reject(
          new ProxyError(
            `the proxy ${shownProxy(proxy)} answered ${answer.statusCode}${answer.statusMessage ? ` ${answer.statusMessage}` : ''} for ${authority}`,
            answer.statusCode ?? null,
          ),
        );
        return;
      }
      // Bytes the site sent with the proxy's answer already belong to the conversation that follows.
      if (head.length > 0) socket.unshift(head);
      resolve(socket);
    });
    request.once('timeout', () => request.destroy(new Error('it did not answer in time')));
    request.once('error', (error) =>
      reject(new ProxyError(`the proxy ${shownProxy(proxy)} did not answer (${error.message})`, null)),
    );
    request.end();
  });
}

/**
 * The options of a plain http request sent to a proxy, which fetches it (the full address on the request line): its
 * host and port, the address as the path, the site's name in Host, and the proxy's authorization.
 */
export function viaProxy(
  proxy: HttpProxy,
  url: URL,
  headers: Readonly<Record<string, string>>,
): { client: typeof http; options: http.RequestOptions } {
  return {
    client: proxy.url.protocol === 'https:' ? (https as unknown as typeof http) : http,
    options: {
      host: proxy.url.hostname.replace(/^\[|\]$/g, ''),
      port: Number(proxy.url.port || (proxy.url.protocol === 'https:' ? 443 : 80)),
      path: url.href,
      headers: {
        ...headers,
        host: url.host,
        ...(proxy.authorization ? { 'proxy-authorization': proxy.authorization } : {}),
      },
      agent: false,
    },
  };
}

/**
 * A request through a proxy, made as a direct one is (an answer to the callback, errors on the request): an https
 * address through a tunnel of the proxy's, with TLS to the site inside it (its certificate checked against the site's
 * name, as a direct connection checks it), an http one sent to the proxy with the full address.
 */
export function requestThrough(
  proxy: HttpProxy,
  url: URL,
  options: {
    readonly method?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly signal?: AbortSignal;
    /** Certificates to trust besides the system's (the tests' own made-up sites). */
    readonly ca?: string;
  },
  answered: (response: http.IncomingMessage) => void,
): http.ClientRequest {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol === 'https:') {
    const port = Number(url.port || 443);
    return https.request(
      url,
      {
        method: options.method ?? 'GET',
        headers: { ...options.headers },
        ...(options.signal ? { signal: options.signal } : {}),
        // The connection is the tunnel's, with TLS to the site made in it. No agent: with one (even agent: false, a
        // new one), Node would make the agent's own connection and never ask this.
        createConnection: ((_: unknown, done: (error: Error | null, socket?: Duplex) => void) => {
          tunnel(proxy, host, port, options.signal ? { signal: options.signal } : {}).then(
            (socket) =>
              done(
                null,
                tls.connect({
                  socket,
                  host,
                  // The site's name for its certificate and for SNI (an address is checked as itself, and sends none).
                  ...(net.isIP(host) ? {} : { servername: host }),
                  ...(options.ca ? { ca: options.ca } : {}),
                }),
              ),
            // Node reads the socket only when there is no error; an ended stream stands in for it here.
            (error: unknown) =>
              done(error instanceof Error ? error : new Error(String(error)), new PassThrough().end()),
          );
          return undefined;
        }) as unknown as http.RequestOptions['createConnection'],
      },
      answered,
    );
  }
  const through = viaProxy(proxy, url, { ...options.headers });
  return through.client.request(
    {
      ...through.options,
      method: options.method ?? 'GET',
      ...(options.signal ? { signal: options.signal } : {}),
    },
    answered,
  );
}

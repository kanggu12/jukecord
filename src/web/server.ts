/**
 * The web server: the API, the live updates, the audio for browsers, logging in, the health and metrics endpoints,
 * and the panel's files.
 *
 * The API's routes are registered from the operation table (src/web/api.ts); this file adds what every route shares:
 * who is calling, whether they may, the CSRF check for panel changes, turning errors into answers, and the security
 * headers. Nothing here knows about music; that all happens in the handlers and the actions behind them.
 */
import fs from 'node:fs';
import type { Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import { hostLike, personOf } from '../app/access.ts';
import { ActionError } from '../app/errors.ts';
import type { Health } from '../app/health.ts';
import { LdapError } from '../auth/ldap.ts';
import { levelOf, sameLdapGroup, sameOidcGroup } from '../auth/levels.ts';
import { OidcError, SSO_COOKIE } from '../auth/oidc.ts';
import type { Cache } from '../cache/cache.ts';
import { MemoryCache } from '../cache/memory.ts';
import { MEMORY_BUCKETS, MEMORY_ENTRIES } from '../cache/open.ts';
import type { Bus } from '../core/bus.ts';
import { steadyNow } from '../core/clock.ts';
import type { Players } from '../core/players.ts';
import type { QueueService } from '../core/queue.ts';
import type { Track } from '../core/types.ts';
import type { Logger } from '../log.ts';
import type { CopyKind, MediaCache } from '../media/cache.ts';
import type { Covers } from '../media/covers.ts';
import { MetricsGate, negotiate } from '../metrics/http.ts';
import { MetricsRegistry } from '../metrics/registry.ts';
import { httpMetrics, methodLabel, routeLabel, statusClass } from '../metrics/web.ts';
import { ConnectionError, DATABASE_DOWN, DATABASE_RETRY_MS } from '../store/network.ts';
import type { Outage } from '../store/outage.ts';
import { StoreError } from '../store/store.ts';
import { formatSize } from '../util/units.ts';
import { API, API_PREFIX, OPERATIONS, type OperationName, type OperationSpec, type Permission } from './api.ts';
import {
  addressFailures,
  addressKey,
  type Caller,
  CSRF_HEADER,
  cookie,
  DiscordLoginError,
  entryFailures,
  hostItself,
  memberKey,
  nameFailures,
  notLoggedIn,
  parseCookies,
  SESSION_COOKIE,
  safeNext,
  wayOffWords,
} from './auth.ts';
import { DEFAULT_LIVE_LIMITS, type ElsewhereListeners, EventHub, type LiveLimits } from './events.ts';
import { audioFormat, type Files, MediaFiles } from './files.ts';
import { HANDLERS, type HandlerDeps, type HandlerInput } from './handlers.ts';
import { CHANGES, COVERS, FETCHES, Limit, Pressure, type Rate, READS, SEARCHES } from './limits.ts';
import { openApiDocument } from './openapi.ts';
import { BUSY, failure, later, TOO_MANY_READS } from './replies.ts';
import { type FieldSchema, misfit } from './schemas.ts';

/** One process (or a core's own use): its players, its queue and its media, which the routes read themselves. */
export interface LocalMedia {
  readonly players: Players;
  readonly queue: QueueService;
  readonly cache: MediaCache;
  /** Makes a cached track's copy of a kind, for Safari (Media.copy). */
  readonly copy: (track: Track, kind: CopyKind, signal: AbortSignal) => Promise<string | null>;
  /** The tracks' covers, served from the cache and fetched once (src/media/covers.ts). */
  readonly covers: Covers;
  readonly edge?: undefined;
}

/** An edge of a split jukecord: the core has the players, the queue and the media (see roles/edge.ts). */
export interface EdgeMedia {
  readonly edge: {
    /** The core's audio and covers, streamed from its internal port. */
    readonly files: Files;
    /** A server's queue version as the bus last told it (the live updates keep a server's queue per version). */
    readonly queueVersion: (guildId: string) => number;
    /** Who listens in the other edges' browsers, shown and counted with this edge's own. */
    readonly elsewhere: ElsewhereListeners;
    /** Tells the other edges to end the connections a logout or a revoked link ends here. */
    readonly endings: NonNullable<ConstructorParameters<typeof EventHub>[0]['endings']>;
    /** Whether the core has fallen behind, which sheds what can wait here too (the core does the work). */
    readonly behind: () => boolean;
  };
  readonly players?: undefined;
  readonly queue?: undefined;
  readonly cache?: undefined;
  readonly copy?: undefined;
  readonly covers?: undefined;
}

export type WebServerOptions = WebServerCommon & (LocalMedia | EdgeMedia);

interface WebServerCommon {
  readonly host: string;
  readonly port: number;
  /** Where people reach the panel, without a trailing slash (login links and Discord's way back are built on it). */
  readonly publicUrl: string;
  /** Whether to believe X-Forwarded-* headers (true, a hop count, or the proxies' addresses). */
  readonly trustProxy: boolean | number | string;
  /** The built panel (panel/dist), or null to serve only the API. */
  readonly panelDir: string | null;
  readonly deps: HandlerDeps;
  readonly bus: Bus;
  readonly log: Logger;
  /** How many live connections there may be (in all, per login, per address); tests and the settings change it. */
  readonly live?: Partial<LiveLimits>;
  /** Whether jukecord can serve, part by part (for /readyz, src/app/health.ts). */
  readonly health: Health;
  /** Where every number of jukecord is kept, for /metrics; a server made on its own (a test's) makes its own. */
  readonly metrics?: MetricsRegistry;
  /** The token that lets a scraper read /metrics from anywhere (JUKECORD_METRICS_TOKEN); none: the address rule. */
  readonly metricsToken?: string | null;
  /** The database not answering while the live updates make a message (one process): waited out (store/outage.ts). */
  readonly outage?: Outage;
  /**
   * Hears, at most once a minute per cap, that connections were turned away at one: every connection's, one
   * address's, or the live connections' (for app/alerts.ts).
   */
  readonly turnedAway?: (cap: TurnedAway) => void;
  /**
   * Where the rates are counted (and whatever else browsers' requests share): the process's shared cache, which several
   * edges keep on one Redis or Valkey server. Without it the server keeps one in its memory.
   */
  readonly sharedCache?: Cache;
  /** The rates changes are held to, and the clock they are counted on (tests set both). */
  readonly rates?: {
    readonly changes?: Rate;
    readonly fetches?: Rate;
    readonly reads?: Rate;
    readonly searches?: Rate;
    readonly now?: () => number;
    /** Covers that are not cached yet, which jukecord fetches when asked. */
    readonly covers?: Rate;
  };
  /** Whether jukecord has fallen behind and sheds what can wait (tests set it; by default the event loop says). */
  readonly behind?: () => boolean;
  /**
   * How long a request may take to arrive, how long a connection may stand still, and how many connections there may
   * be (tests shorten and lower them).
   */
  readonly timeouts?: {
    readonly requestMs?: number;
    readonly headersMs?: number;
    readonly checkEveryMs?: number;
    readonly idleMs?: number;
    readonly maxConnections?: number;
    readonly maxConnectionsPerAddress?: number;
    /** The same from one address when proxies are trusted: a reverse proxy carries many browsers (default 2048). */
    readonly maxConnectionsPerProxy?: number;
    /** How long an audio request waits for a copy being made before it is told to ask again (default 5 s). */
    readonly copyWaitMs?: number;
  };
}

/** Connections turned away at a cap since the log last said so: which cap, how many, the cap, and the address. */
export interface TurnedAway {
  readonly cap: 'connections' | 'address' | 'live';
  readonly count: number;
  readonly limit: number;
  readonly address?: string;
}

export interface WebServer {
  readonly app: FastifyInstance;
  readonly hub: EventHub;
  /** The token a scraper of /metrics shows from now on (the settings' JUKECORD_METRICS_TOKEN applies at once). */
  setMetricsToken(token: string | null): void;
  /** Starts listening; returns the address. */
  listen(): Promise<string>;
  close(): Promise<void>;
}

// What the live connection's address may say: the server to show at once, whether the browser takes gzip, and
// whether it takes the queue's changes as patches.
interface LiveQuery {
  guild?: string;
  gzip?: string;
  patches?: string;
}

// The changes that start a fetch somebody waits for (yt-dlp and ffmpeg, at once): the tighter rate applies to them.
const FETCHING: ReadonlySet<OperationName> = new Set(['skip', 'play-now', 'jump', 'remove-current']);

// The most a request's body may hold, but for an operation that says more (an imported file): requests are small JSON.
const BODY_LIMIT = 64 * 1024;

// The body of a change that takes no fields: an empty object, and no field beside it (see the routes below).
const NO_FIELDS = Type.Object({}, { additionalProperties: false });

// What a guest of a listening link may ask for: the player and the queue of its server and the lyrics of what plays,
// who it is and which server it opens, and the status. Anything else is refused before it is looked at, whatever its
// access would allow a login; the audio and the live updates check the guest's server on their own.
const GUEST_MAY: ReadonlySet<OperationName> = new Set(['now-playing', 'queue', 'lyrics', 'me', 'guilds', 'status']);
const GUEST_ONLY = 'a guest can only look and listen';

// What a refusal says when a login or an address sends changes faster than the rates allow (BUSY and TOO_MANY_READS
// are in replies.ts, which the audio and the covers answer with too).
const TOO_MANY_CHANGES = 'too many changes at once; try again in a moment';
const TOO_MANY_SKIPS = 'too many skips at once; try again in a moment';
const TOO_MANY_SEARCHES = 'too many searches at once; try again in a moment';

// The metrics' text, compressed off the main thread for a scraper that takes gzip (Prometheus always does): a few tens
// of kilobytes become a few.
const gzipped = promisify(zlib.gzip);

// HTTP/1.1 lets a client send requests one after another without waiting for the answers (pipelining). Browsers never
// do; undici with pipelining and benchmark tools do. A client that sends many in one go and reads nothing had each one
// answered, and each answer held in memory for a reader that never came: a few connections of small requests filled
// the heap. So at most this many answers are made at a time on one connection; the requests after them wait their turn
// without being made, up to PIPELINED_HELD more, and the ones past that are refused at once (a small 429 each, after
// which Node stops reading the connection until its answers are taken). Closing the connection instead lost every
// answer, the first sixteen too, without a word in the log.
const PIPELINED_MAX = 16;
const PIPELINED_HELD = 112;

// A request that does not fit its operation's schema, as Fastify reports it: where (the query, the path, the body) and
// the validator's findings, the first of which is the one that counts.
interface Unfit {
  readonly validationContext?: string;
  readonly validation?: readonly {
    readonly keyword: string;
    readonly instancePath: string;
    readonly params: Record<string, unknown>;
    readonly message?: string;
  }[];
  readonly message: string;
}

// What such a request is told: the field and what it may be ("level is debug, info, warn or error", "limit is 1 to
// 200"), read from the operation's own schema. The validator's words named its path, once for every choice.
function unfit(error: Unfit, request: FastifyRequest): string {
  const first = error.validation?.[0];
  if (!first) return error.message;
  if (first.keyword === 'required') return `${String(first.params.missingProperty)} is missing`;
  // A field the operation does not take, named with where it sits (a field inside a field by both, with a dot): it was
  // dropped without a word, so a typo ran the operation with its defaults, and a login link's scope sent in the body
  // made a link for the host.
  if (first.keyword === 'additionalProperties') {
    const inside = first.instancePath.split('/').filter(Boolean);
    // A query's are its parameters, a body's its fields.
    const what = error.validationContext === 'querystring' ? 'a parameter' : 'a field';
    return `${[...inside, String(first.params.additionalProperty)].join('.')} is not ${what} of this operation`;
  }
  const where = error.validationContext === 'querystring' ? 'querystring' : (error.validationContext ?? 'body');
  // The body as a whole is not an object (an array, a text, a number): there is no field to name. It was told
  // " must be object", a sentence with no subject.
  if (where === 'body' && first.instancePath === '') return 'the body must be a JSON object';
  const name = first.instancePath.split('/').find(Boolean) ?? '';
  const schema = (
    request.routeOptions.schema as Record<string, { properties?: Record<string, FieldSchema> }> | undefined
  )?.[where];
  const field = schema?.properties?.[name];
  const part = (where === 'querystring' ? request.query : where === 'params' ? request.params : request.body) as
    | Record<string, unknown>
    | undefined;
  const problem = misfit(field, part?.[name]);
  if (problem) return `${name} ${problem}`;
  // A pattern (an ID): what the field's description says it is.
  if (field?.description) return `${name} is ${field.description.charAt(0).toLowerCase()}${field.description.slice(1)}`;
  return `${name} ${first.message ?? 'is not right'}`;
}

// A body's schema as far as untyped reads it: its type or the types it may be, its fields, what a list holds.
interface BodySchema {
  readonly type?: string;
  readonly anyOf?: readonly BodySchema[];
  readonly properties?: Readonly<Record<string, BodySchema>>;
  readonly items?: BodySchema;
}

// The first null, or yes or no, in a body where its field takes neither, as the request is told; null when there is none.
function untyped(schema: BodySchema | undefined, value: unknown, name: string): string | null {
  if (!schema) return null;
  if (value === null || typeof value === 'boolean') {
    const types = (schema.anyOf ?? [schema]).map((each) => each.type);
    // Types not said (a list of words) are the validator's to check.
    if (types.some((type) => type === undefined || type === (value === null ? 'null' : 'boolean'))) return null;
    return value === null ? `${name} cannot be null` : `${name} cannot be ${value}`;
  }
  if (typeof value !== 'object') return null;
  for (const [key, part] of Object.entries(value)) {
    const inside = Array.isArray(value) ? schema.items : schema.properties?.[key];
    const problem = untyped(inside, part, Array.isArray(value) ? name : key);
    if (problem) return problem;
  }
  return null;
}

// What a request is told whose body Fastify refused before it reached its operation, in jukecord's words, by Fastify's
// code: a body that is no JSON, one larger than the operation takes (with the limit, which the answer did not say), one
// of another type, or one shorter or longer than its Content-Length; null for any other refusal, said as it is.
function bodyRefusal(code: string | undefined, request: FastifyRequest): string | null {
  if (code === 'FST_ERR_CTP_INVALID_JSON_BODY') return 'the body is not valid JSON';
  if (code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
    // The operation's own limit (an imported file's is larger), else every request's.
    const limit = request.routeOptions.bodyLimit ?? BODY_LIMIT;
    return `the body is larger than the ${sizeWords(limit)} this request may carry`;
  }
  if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE')
    return 'the body must be JSON, sent with Content-Type: application/json';
  if (code === 'FST_ERR_CTP_INVALID_CONTENT_LENGTH') return 'the body is not as long as its Content-Length says';
  return null;
}

// A size in whole binary units where it is one ("64 KiB", "2 MiB"), as the settings say sizes.
function sizeWords(bytes: number): string {
  return formatSize(bytes).replace(/\.0 /, ' ');
}

// What went wrong, in the words of its error, for the log.
function reasonOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

// What a try held back after too many failed logins is told: what failed too often (this address, or the name typed
// at the directory form), and when it may try again, in whole minutes, the end of the window that began at its first
// failure. It said ten minutes whatever was left of them, and nothing a script could wait by.
function tooManyWords(waitMs: number, by: 'address' | 'name'): string {
  const minutes = Math.max(1, Math.ceil(waitMs / 60_000));
  const from = by === 'name' ? 'for this name' : 'from this address';
  return `too many failed logins ${from}; try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

// The refusal of a try held back (429), with Retry-After: the command line exits 4 on it, as for every "try again".
function tooMany(reply: FastifyReply, waitMs: number, by: 'address' | 'name' = 'address'): FastifyReply {
  return later(reply, 'too-many', tooManyWords(waitMs, by), waitMs);
}

// The login page's address for a try held back, with when it may try again in seconds (the page says it in its words).
function tooManyPage(waitMs: number): string {
  return `/login?error=too-many&retry=${Math.max(1, Math.ceil(waitMs / 1000))}`;
}

// The key a caller's changes are counted under: its session, or its API token.
function loginKey(caller: Caller): string {
  return caller.sessionHash ? `session ${caller.sessionHash}` : `token ${caller.tokenId ?? 'host'}`;
}

// The keys a logged-in caller's reads are counted under: the person behind it, whatever login or token they use, or
// the login itself for one that is nobody's (a friend, a guest, a token of the host's). The API's GETs and the live
// connections' subscribes share them.
function readKeys(caller: Caller): string[] {
  const person = personOf(caller.principal);
  return [person !== null ? `person ${person}` : `login ${loginKey(caller)}`];
}

// OpenAPI paths use {name}; Fastify uses :name.
function routePath(spec: OperationSpec): string {
  return `${API_PREFIX}${spec.path.replace(/\{(\w+)\}/g, ':$1')}`;
}

// A plain copy of a schema for Fastify (TypeBox keeps a hidden key that the validator need not see).
function plain<T>(schema: T | undefined): T | undefined {
  return schema === undefined ? undefined : (JSON.parse(JSON.stringify(schema)) as T);
}

// Whether a caller may call an operation with this access (the server's own rules come later, in the action).
// What a refusal by permission says: the host for what only it may do; what a friend's login may not do, as a friend
// logs in with a link and has no token to change; otherwise the token it takes ("an admin token", "a control token").
function forbiddenFor(access: Permission, caller: Caller): string {
  // The host's own: a login of the host's (its token of a smaller scope, which /me calls the host's) lacks the admin
  // scope, and is told so; anyone else is not the host.
  if (access === 'host') return hostLike(caller.principal) ? 'this needs an admin token' : 'this needs the host';
  if (caller.principal.kind === 'friend') {
    return access === 'admin'
      ? "a friend cannot change the server's settings or tokens"
      : 'a friend who may only look and listen cannot change the music';
  }
  // A member's level is their groups' word: said so, with what that level lets them do (a member who may only look
  // and listen was told their groups let them change the music, which they cannot).
  if (caller.principal.kind === 'member') {
    if (caller.scope === 'read')
      return access === 'admin'
        ? "your groups let you look and listen, not change the music or the server's settings"
        : 'your groups let you look and listen, not change the music';
    return "your groups let you change the music, not the server's settings or tokens";
  }
  return `this needs ${access === 'admin' ? 'an' : 'a'} ${access} token`;
}

function permission(access: Permission, caller: Caller | null): 'ok' | 'unauthorized' | 'forbidden' {
  if (access === 'public') return 'ok';
  if (!caller) return 'unauthorized';
  if (access === 'read') return 'ok';
  if (access === 'control') return caller.scope === 'read' ? 'forbidden' : 'ok';
  if (access === 'admin') return caller.scope === 'admin' ? 'ok' : 'forbidden';
  // What only the host may do: the host, and a login whose groups gave it the admin level (src/app/access.ts).
  return hostLike(caller.principal) && caller.scope === 'admin' ? 'ok' : 'forbidden';
}

/** What is wrong with the panel's build in a folder: none there, or one older than the panel's source beside it. */
export type PanelBuildProblem = 'missing' | 'stale';

// The words of each, for the start's log and the page a browser is sent instead of the panel. Restarted: the panel's
// files are found at the start.
const UNBUILT: Readonly<Record<PanelBuildProblem, string>> = {
  missing: 'the panel is not built here: run npm run build in jukecord’s folder, then start jukecord again',
  stale:
    'the panel built here is older than its source (panel/src): run npm run build in jukecord’s folder, then start jukecord again',
};

// The newest change of a file, or of any file in a folder (and its folders), in milliseconds; 0 for none there.
function newest(at: string): number {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(at);
  } catch {
    return 0;
  }
  if (!stat.isDirectory()) return stat.mtimeMs;
  return fs.readdirSync(at).reduce((latest, name) => Math.max(latest, newest(path.join(at, name))), stat.mtimeMs);
}

/**
 * Whether the panel's build in `dir` (panel/dist) can be served: null when it is there and at least as new as the
 * panel's own source beside it (panel/src, its stylesheet, its page and its theme script); "missing" without one (npm
 * run build not run, from source); "stale" for one older than its source (a git pull, an edit, since the build). The
 * image and the release's programs carry the build alone, with no source to be older than.
 */
export function panelBuildProblem(dir: string): PanelBuildProblem | null {
  let built: number;
  try {
    built = fs.statSync(path.join(dir, 'index.html')).mtimeMs;
  } catch {
    return 'missing';
  }
  const panel = path.dirname(dir);
  const source = Math.max(
    ...['src', 'style.css', 'index.html', 'theme.js'].map((name) => newest(path.join(panel, name))),
  );
  return source > built ? 'stale' : null;
}

export async function createWebServer(options: WebServerOptions): Promise<WebServer> {
  const { deps, log } = options;
  const { auth } = deps;
  // Every number for /metrics, and who may read them.
  const registry = options.metrics ?? new MetricsRegistry();
  const gate = new MetricsGate(options.metricsToken ?? null);
  const http = httpMetrics(registry);
  // A hop count becomes "trust the nearest n proxies"; Fastify's types take that only as a function.
  const hops = options.trustProxy;
  const trustProxy =
    typeof hops === 'number' ? (_address: string, hop: number) => hop < hops : (hops as boolean | string);
  const timeouts = options.timeouts ?? {};
  const app = Fastify({
    logger: false,
    trustProxy,
    // An address Fastify cannot read (a broken %-escape): answered in jukecord's shape, as every refusal is.
    frameworkErrors: (error, _request, reply) => {
      const misspelt = error.code === 'FST_ERR_BAD_URL';
      void failure(reply, 'invalid', misspelt ? 'the address has a broken % in it' : 'the address is too long');
    },
    // Requests are small JSON; a megabyte body is a mistake or an attack.
    bodyLimit: BODY_LIMIT,
    // A request must have arrived whole within 30 s, its headers within 15 s, or it is answered 408 and its connection
    // closed: a client that sends slowly (or never finishes) held its connection and its memory for good before. Only
    // the request is timed: sending the answer is not (audio to a phone on a slow line takes as long as it takes),
    // nor is a WebSocket once upgraded (tests/integration/server-limits.test.ts shows both).
    requestTimeout: timeouts.requestMs ?? 30_000,
    // A connection on which nothing has moved either way for two minutes is closed: an answer whose reader stopped
    // taking it (a client that reads the headers of a long audio answer, then nothing) held its connection for good,
    // and enough of them would take every place under the cap below. A reader that is slow but reads keeps it; a
    // browser that paused its audio asks again with a Range request when it plays on. A WebSocket is not timed this
    // way: the ws library clears the timeout when it takes the connection over, and the hub pings it every 30 s.
    connectionTimeout: timeouts.idleMs ?? 120_000,
    http: {
      headersTimeout: timeouts.headersMs ?? 15_000,
      // How often Node looks for requests over their time; the default (30 s) would let one run a minute.
      connectionsCheckingInterval: timeouts.checkEveryMs ?? 5_000,
    },
    ajv: {
      // Unknown body fields are refused (the schemas say additionalProperties: false), never dropped: a dropped field
      // let a typo or a field in the wrong place pass as set. Query strings become numbers.
      customOptions: { removeAdditional: false, coerceTypes: 'array', useDefaults: true, allErrors: false },
    },
  });
  // A JSON body says its own types: a null or a yes or no where the field takes neither is refused, before it is read as
  // a number or a text (a null volume was 0, which muted the voice channel).
  app.addHook('preValidation', async (request) => {
    // The body as a whole is the validator's: it says that it must be an object.
    if (typeof request.body !== 'object' || request.body === null) return;
    const problem = untyped(request.routeOptions.schema?.body as BodySchema | undefined, request.body, 'body');
    if (problem) throw new ActionError('invalid', problem);
  });
  // A body that is empty carries no field, whatever type its Content-Type names: many clients send
  // "Content-Type: application/json" with every request, and an empty one was refused ("Body cannot be empty ..."),
  // where the API takes a change with no body as {}. Without the type, Fastify reads it as no body at all.
  app.addHook('onRequest', async (request) => {
    const length = request.headers['content-length'];
    // An empty one says so with a length of 0, or with neither a length nor chunks (HTTP/1.1 has no body then).
    const none = length === '0' || (length === undefined && request.headers['transfer-encoding'] === undefined);
    if (none) delete request.headers['content-type'];
  });
  // The same for a JSON body of spaces only, or an empty one whose length was not said beforehand (chunked): no body.
  // Anything else is read as Fastify reads JSON, a prototype's poisoning refused.
  const json = app.getDefaultJsonParser('error', 'error');
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    if (String(body).trim() === '') {
      done(null, undefined);
      return;
    }
    // Fastify's own parser answers through `done` (its type allows a promise, which it never returns here).
    void json(request, String(body), done);
  });
  // At most this many connections at once, of every kind (requests, audio, WebSockets): one more is closed as it
  // arrives. Live connections have their own, lower cap (see events.ts), so the rest always has room.
  app.server.maxConnections = timeouts.maxConnections ?? 4096;
  // A connection turned away at that cap: the idle ones (kept open between requests) are closed, so the next one finds
  // room, and the log says so at most once a minute.
  let turnedAway = 0;
  let turnedAwayToldAt = Number.NEGATIVE_INFINITY;
  app.server.on('drop', () => {
    app.server.closeIdleConnections();
    turnedAway += 1;
    if (steadyNow() - turnedAwayToldAt < 60_000) return;
    log.warn('turned connections away at the cap, and closed the idle ones', {
      count: turnedAway,
      cap: app.server.maxConnections,
    });
    options.turnedAway?.({ cap: 'connections', count: turnedAway, limit: app.server.maxConnections });
    turnedAway = 0;
    turnedAwayToldAt = steadyNow();
  });
  // And at most this many from one address (an IPv6 address counts by its /56, as the other limits do): one client with
  // ordinary keep-alive connections could otherwise hold every place under the cap above, the health checks' too.
  // Behind a trusted proxy every connection comes from the proxy, which carries every browser: it may take all but a
  // sixteenth of the places (3,840 of 4,096), and the rest stay for the others (the platform's health checks, a direct
  // client, a second proxy). Half of them, as first tried, halved what a deployment behind an ingress could take.
  // Without the trust a proxy on the same machine, or Docker's own (inside a container a client of the host comes from
  // the bridge's gateway), puts every browser on one address's share; the log says so, with the setting that changes
  // it.
  const trusting = hops !== false && hops !== 0 && hops !== '';
  const perAddressMax = trusting
    ? (timeouts.maxConnectionsPerProxy ?? app.server.maxConnections - Math.floor(app.server.maxConnections / 16))
    : (timeouts.maxConnectionsPerAddress ?? 256);
  const fromAddress = new Map<string, number>();
  // Connections turned away at that cap since the log last said so, and when that was.
  let refusedHere = 0;
  let refusedHereToldAt = Number.NEGATIVE_INFINITY;
  // Before the HTTP server's own listener, so a connection over the cap gets no parser at all.
  app.server.prependListener('connection', (socket: Socket) => {
    const key = addressKey(socket.remoteAddress);
    const count = (fromAddress.get(key) ?? 0) + 1;
    if (count > perAddressMax) {
      socket.destroy();
      // Said at most once a minute, as the cap above says it, with the address and how many.
      refusedHere += 1;
      if (steadyNow() - refusedHereToldAt >= 60_000) {
        options.turnedAway?.({ cap: 'address', count: refusedHere, limit: perAddressMax, address: key });
        log.warn('turned connections away from one address at its cap', {
          count: refusedHere,
          cap: perAddressMax,
          address: key,
          ...(trusting
            ? {}
            : {
                hint: 'behind a reverse proxy, set JUKECORD_TRUST_PROXY: each browser then counts by its own address, and the proxy gets a higher cap',
              }),
        });
        refusedHere = 0;
        refusedHereToldAt = steadyNow();
      }
      return;
    }
    fromAddress.set(key, count);
    socket.once('close', () => {
      const left = (fromAddress.get(key) ?? 1) - 1;
      if (left > 0) fromAddress.set(key, left);
      else fromAddress.delete(key);
    });
  });
  const hub = new EventHub({
    bus: options.bus,
    actions: deps.actions,
    access: deps.access,
    presenter: deps.presenter,
    users: deps.store.users,
    log: log.child('events'),
    metrics: registry,
    // The queue's change counter, read without the queue (an edge: as the bus last said it): the hub keeps each
    // server's queue message per version.
    queueVersion: (guildId) => (options.edge ? options.edge.queueVersion(guildId) : options.queue.version(guildId)),
    // An edge's: the other edges' listeners, the endings they must hear, and reads that are the core's commands.
    ...(options.edge ? { elsewhere: options.edge.elsewhere, endings: options.edge.endings, remote: true } : {}),
    stillValid: (caller) => auth.stillValid(caller),
    // A subscribe reads a server's whole state: counted as a GET is, by the same keys, the host itself held to none.
    // Asked only once a connection subscribes, long after the rates below are made.
    readRate: (caller) => (hostItself(caller) ? Promise.resolve(0) : reads.spend(readKeys(caller))),
    limits: { ...DEFAULT_LIVE_LIMITS, ...options.live },
    ...(options.outage ? { outage: options.outage } : {}),
    // Only the cap of every live connection is jukecord's trouble; one login's or one address's is that person's.
    ...(options.turnedAway
      ? {
          refused: (count: number, limit: number) => options.turnedAway?.({ cap: 'live', count, limit }),
        }
      : {}),
  });

  // Aborted when the server closes: work shared by several requests (a copy for Safari) stops with jukecord, not with one
  // of the requests.
  const stopping = new AbortController();
  // The rates of changes, per login and per address, counted in the shared cache (a cache of its own when none is
  // given, on the steady clock unless a test gives one), and whether the event loop has fallen behind.
  const ownCache = options.sharedCache
    ? null
    : new MemoryCache({
        capacity: MEMORY_ENTRIES,
        buckets: MEMORY_BUCKETS,
        ...(options.rates?.now ? { now: options.rates.now } : {}),
      });
  const shared = options.sharedCache ?? (ownCache as MemoryCache);
  const changes = new Limit(shared, 'changes', options.rates?.changes ?? CHANGES, log);
  const fetches = new Limit(shared, 'fetches', options.rates?.fetches ?? FETCHES, log);
  const reads = new Limit(shared, 'reads', options.rates?.reads ?? READS, log);
  // Covers asked for that jukecord must fetch first (a cached one costs what a file of the panel costs, and is free).
  const coverFetches = new Limit(shared, 'covers', options.rates?.covers ?? COVERS, log);
  const searches = new Limit(shared, 'searches', options.rates?.searches ?? SEARCHES, log);
  const pressure = options.behind ? null : new Pressure();
  // An edge sheds what can wait when the core is behind as well: the core does the work it would ask.
  const coreBehind = options.edge?.behind ?? (() => false);
  const ownBehind = options.behind ?? (() => pressure?.behind ?? false);
  const behind = () => ownBehind() || coreBehind();

  // The audio and the covers: from this process's media cache, or (an edge) streamed from the core's.
  const files: Files = options.edge
    ? options.edge.files
    : new MediaFiles({
        players: options.players,
        queue: options.queue,
        store: deps.store,
        cache: options.cache,
        copy: options.copy,
        covers: options.covers,
        searched: async (context, address) => deps.actions.searched(context, address),
        coverRate: coverFetches,
        behind,
        stopping: stopping.signal,
        ...(timeouts.copyWaitMs !== undefined ? { copyWaitMs: timeouts.copyWaitMs } : {}),
      });

  // Answers under way on each connection, and the requests waiting for a place among them (see PIPELINED_MAX). An
  // upgrade to a WebSocket keeps its place, and the connection then carries no more requests.
  interface Line {
    underWay: number;
    readonly held: ((go: boolean) => void)[];
  }
  const lines = new WeakMap<Socket, Line>();
  // Requests refused past what a connection holds, since the log last said so, and when that was.
  let refusedPipelined = 0;
  let refusedPipelinedToldAt = Number.NEGATIVE_INFINITY;
  app.addHook('onRequest', async (request, reply) => {
    const socket = request.raw.socket;
    let line = lines.get(socket);
    if (!line) {
      const made: Line = { underWay: 0, held: [] };
      lines.set(socket, made);
      // A connection that closes lets go of the requests it held: nobody is left to answer.
      socket.once('close', () => {
        for (const release of made.held.splice(0)) release(false);
      });
      line = made;
    }
    // Every place taken, or others already waiting (a newer request does not pass them): this one waits too.
    if (line.underWay >= PIPELINED_MAX || line.held.length > 0) {
      if (line.held.length >= PIPELINED_HELD) {
        // Said in the log at most once a minute, with how many since it last said so.
        refusedPipelined += 1;
        if (steadyNow() - refusedPipelinedToldAt >= 60_000) {
          log.warn('refused requests sent one after another on one connection, past what it holds at once', {
            count: refusedPipelined,
            cap: PIPELINED_MAX + PIPELINED_HELD,
          });
          refusedPipelined = 0;
          refusedPipelinedToldAt = steadyNow();
        }
        return later(reply, 'rate-limited', TOO_MANY_READS, 1000);
      }
      const held = line.held;
      const go = await new Promise<boolean>((resolve) => held.push(resolve));
      // The connection closed while it waited: nothing is made for it.
      if (!go) {
        reply.hijack();
        return;
      }
      // Otherwise it has the place of the answer that went out (handed on below), and the count stays as it is.
    } else {
      line.underWay += 1;
    }
    const own = line;
    // An answer out: its place goes to the request waiting longest, or is free again.
    reply.raw.once('close', () => {
      const next = own.held.shift();
      if (next) next(true);
      else own.underWay -= 1;
    });
  });

  // Every answer counted by its status class, and timed by its method, route and class. The live connection is left
  // out of the times: its "answer" lasts as long as the panel stays open.
  const live = `${API_PREFIX}/events`;
  app.addHook('onResponse', async (request, reply) => {
    const status = reply.statusCode;
    const group = statusClass(status);
    http.responses.inc({ class: group });
    const template = request.routeOptions.url;
    if (template === live) return;
    http.duration.observe(reply.elapsedTime / 1000, {
      method: methodLabel(request.method),
      route: routeLabel(template, status),
      class: group,
    });
  });

  // Security headers on everything; the content security policy on pages.
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'same-origin');
    reply.header('x-frame-options', 'DENY');
    const type = String(reply.getHeader('content-type') ?? '');
    if (type.startsWith('text/html')) {
      // The WebSocket address is named outright: older Safari does not count ws: as 'self'.
      const host = String(request.headers.host ?? '').replace(/[^A-Za-z0-9.:[\]-]/g, '');
      const sockets = host ? ` ws://${host} wss://${host}` : '';
      reply.header(
        'content-security-policy',
        [
          "default-src 'self'",
          "script-src 'self'",
          "style-src 'self'",
          // Covers and search results' pictures come from jukecord itself; people's avatars and the servers' icons
          // from Discord's own address, and nothing from anywhere else.
          "img-src 'self' data: https://cdn.discordapp.com",
          "media-src 'self' blob:",
          `connect-src 'self'${sockets}`,
          "font-src 'self'",
          "object-src 'none'",
          "base-uri 'none'",
          "frame-ancestors 'none'",
          "form-action 'self'",
        ].join('; '),
      );
    }
    // API answers change with every request; nothing between the browser and jukecord should keep them.
    if (request.url.startsWith(API_PREFIX) && !reply.getHeader('cache-control'))
      reply.header('cache-control', 'no-store');
    return payload;
  });

  // Every error becomes {"error":{"code","message"}} with the matching status; only unexpected ones are logged.
  app.setErrorHandler((error, request, reply) => {
    // A refusal of a busy moment says when to ask again (Retry-After), as the server's own busy answers do.
    if (error instanceof ActionError) {
      if (error.retryAfterMs !== null) return later(reply, error.code, error.message, error.retryAfterMs);
      // A change of the host's settings that their rules refuse: every problem, with the settings it is about (an
      // edge's refusal from the core carries them too).
      if (error.problems) return failure(reply, error.code, error.message, error.problems);
      return failure(reply, error.code, error.message);
    }
    if (error instanceof StoreError) return failure(reply, 'invalid', error.message);
    // The database not answering (gone, lost under the request, or past its time limit): jukecord's trouble for now,
    // not the request's, so 503 with when to ask again rather than a 500. The pool and /readyz already say it, so it
    // is not logged once per request.
    if (error instanceof ConnectionError) return later(reply, 'unavailable', DATABASE_DOWN, DATABASE_RETRY_MS);
    const fastifyError = error as { validation?: unknown; statusCode?: number; message: string; code?: string };
    if (fastifyError.validation) return failure(reply, 'invalid', unfit(fastifyError as Unfit, request));
    // Fastify's own refusals (bad JSON, body too large, wrong content type) carry a 4xx status: said in jukecord's
    // words, which the panel and the bot say in Korean too (Fastify's English reached people as it was).
    if (fastifyError.statusCode && fastifyError.statusCode >= 400 && fastifyError.statusCode < 500) {
      const said = bodyRefusal(fastifyError.code, request) ?? fastifyError.message;
      return reply.code(fastifyError.statusCode).send({ error: { code: 'invalid', message: said } });
    }
    log.error('a request failed', { method: request.method, url: request.url.split('?')[0], error });
    return reply
      .code(500)
      .send({ error: { code: 'internal', message: 'something went wrong in jukecord (see its log)' } });
  });

  await app.register(fastifyWebsocket, {
    options: {
      maxPayload: 4096,
      // No compression per connection: it kept zlib's state for every open panel (about a quarter of a MiB each) and
      // compressed a thousand-track queue again for each one, about 3 ms of a processor per panel per change, which
      // 200 panels at three changes a second used up. A big message is compressed once instead and the same bytes go
      // to every panel that can decompress them (see events.ts).
      perMessageDeflate: false,
    },
  });
  // The panel's files when it is built, and as new as its source; otherwise only sendFile (for the audio) is set up,
  // and the page says to build it (the not-found handler below). From source without npm run build, the start said
  // the panel was up and a browser met a 404 in JSON; a build older than its source ran an old panel on a new API.
  const unbuilt = options.panelDir ? panelBuildProblem(options.panelDir) : null;
  const panelDir = options.panelDir && unbuilt === null ? options.panelDir : null;
  if (unbuilt !== null) log.warn(UNBUILT[unbuilt]);
  await app.register(fastifyStatic, {
    // Without the panel, a folder that exists (sendFile needs a root; an edge has no media cache to name).
    root: panelDir ?? (options.edge ? os.tmpdir() : options.cache.dir),
    serve: panelDir !== null,
    prefix: '/',
    // Each file is a route; anything else falls through to the panel's page (see the not-found handler).
    wildcard: false,
    index: false,
    cacheControl: false,
    // The build's .br and .gz copies, sent to a browser that takes them (scripts/build-panel.ts makes them).
    preCompressed: true,
    // The font's pieces carry their content's hash in their names, so a browser keeps them for a year; everything else
    // is revalidated on every load (ETag), so a new version is seen at once. A route that set its own (the audio,
    // through sendFile) keeps it.
    setHeaders: (reply, file) => {
      if (reply.getHeader('cache-control')) return;
      reply.header('cache-control', /[\\/]fonts[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  });

  // Who is calling. A credential that does not work counts as a failed login for its address, and a dead session
  // cookie is removed so the browser stops sending it. An address that failed too often is refused (`blocked`) only
  // for such a credential: one that works still gets in, so a household behind one address is not locked out for ten
  // minutes by a browser with a stale cookie or by someone guessing. Guessing gains nothing from that: every secret is
  // 32 random bytes, and a wrong one is answered the same way as before. `refused` is what a request that names nobody
  // is told (401): why what it carried does not let it in.
  const identify = async (
    request: FastifyRequest,
    reply?: FastifyReply,
  ): Promise<{ caller: Caller | null; blocked: boolean; waitMs: number; refused: string }> => {
    const { caller, wayOff } = await auth.whoCalls({
      authorization: request.headers.authorization,
      cookie: request.headers.cookie,
    });
    // A browser's login whose way of logging in is not set up here now (SSO turned off for a moment) is said as such,
    // where it was "the login has ended".
    const refused = wayOff !== null ? wayOffWords(wayOff) : notLoggedIn(request.headers);
    const session = request.headers.cookie?.includes(`${SESSION_COOKIE}=`) ?? false;
    // A request without any credential is not a failed login (a public page, or a "log in first"). Nor is such a
    // login, which is no guess: its browser keeps it, as jukecord does, so it lets in again once its way is back. Its
    // cookie was removed at its first request and each counted, so twenty panels behind one address kept everyone
    // there from logging in for ten minutes.
    if (caller || wayOff !== null || (!request.headers.authorization && !session))
      return { caller, blocked: false, waitMs: 0, refused };
    // Counted, and whether the address was blocked before this failure, as before: the attempt after the twentieth is
    // the first one refused.
    const blocked = await auth.limiter.fail([addressFailures(request.ip)]);
    if (reply && session) reply.header('set-cookie', await auth.endSession(null));
    // How long it waits, for the refusal to say (read only for an address held back).
    const waitMs = blocked ? await auth.limiter.wait([addressFailures(request.ip)]) : 0;
    return { caller: null, blocked, waitMs, refused };
  };

  // The API, one route per operation.
  for (const name of OPERATIONS) {
    const spec: OperationSpec = API[name];
    const handler = HANDLERS[name] as (input: HandlerInput<OperationSpec>) => unknown;
    // What the body may hold: the operation's fields, or, for a change that takes none, nothing at all, so a field sent
    // to it is refused as any unknown field is rather than ignored. A read takes no body to check.
    const body = spec.body ?? (spec.method === 'GET' ? undefined : NO_FIELDS);
    // What the query may hold: the operation's parameters and no other, as for a body's fields. A parameter misspelt or
    // put in the wrong place was dropped without a word (wrapped?year=2030 answered this year, a queue add with
    // ?at=next added at the end).
    const query = spec.query ? { ...plain(spec.query), additionalProperties: false } : NO_FIELDS;
    app.route({
      method: spec.method,
      url: routePath(spec),
      // An operation that takes a file may take more than the usual 64 KiB.
      ...(spec.bodyLimit ? { bodyLimit: spec.bodyLimit } : {}),
      schema: {
        ...(spec.params ? { params: plain(spec.params) } : {}),
        querystring: plain(query),
        ...(body ? { body: plain(body) } : {}),
        response: { 200: plain(spec.response) },
      },
      // A request without a body (or with JSON's null) is one that sets no field: checked as {}, so an operation whose
      // fields are all optional takes it, and one that needs a field says which ("input is missing"); it was told
      // " must be object".
      ...(body
        ? {
            preValidation: async (request: FastifyRequest) => {
              if (request.body === undefined || request.body === null) request.body = {};
            },
          }
        : {}),
      handler: async (request, reply) => {
        const { caller, blocked, waitMs, refused } = await identify(request, reply);
        if (blocked) return tooMany(reply, waitMs);
        const verdict = permission(spec.access, caller);
        // No login, or one that names nobody now: each said as what it is (a token not valid was "log in first").
        if (verdict === 'unauthorized') return failure(reply, 'unauthorized', refused);
        if (caller?.principal.kind === 'guest' && !GUEST_MAY.has(name)) return failure(reply, 'forbidden', GUEST_ONLY);
        if (verdict === 'forbidden' && caller) return failure(reply, 'forbidden', forbiddenFor(spec.access, caller));
        // A panel change must carry the session's CSRF token (see src/web/auth.ts).
        if (
          caller &&
          spec.method !== 'GET' &&
          !auth.csrfOk(caller, request.headers[CSRF_HEADER] as string | undefined)
        ) {
          return failure(reply, 'forbidden', "the change came without the panel's CSRF token; reload the panel");
        }
        // A change from anyone but the host itself (its token, its browsers: a token it made counts as a login of its
        // own, see hostItself) waits while jukecord is behind, and is held to the rates: one token from its login's
        // bucket and one from its address's (and from the tighter buckets for a change that starts a fetch). Nothing
        // is taken from any bucket unless every one has a token, so a refusal costs nothing.
        // A change the actions then refuse (no DJ role, an item gone) gives its address's token back: the others behind
        // that address (a household, an office) are not held back by one person's refusals; that person's login still is.
        // A refusal after a lookup on the site (a search that found nothing) cost a lookup, and keeps it spent: a person
        // with several logins or tokens behind one address otherwise had no brake from the address at all.
        let giveBack: (() => Promise<void>) | null = null;
        if (spec.method !== 'GET' && caller && !hostItself(caller)) {
          if (behind()) return later(reply, 'busy', BUSY, 2000);
          const keys = [`login ${loginKey(caller)}`, `address ${addressKey(request.ip)}`];
          const fetching = FETCHING.has(name);
          // Each kind takes from all its buckets or none; a kind that took while the other refused gives its token
          // back, so a refusal costs nothing, and the wait is the longer of the two.
          const forFetch = fetching ? await fetches.spend(keys) : 0;
          const forChange = await changes.spend(keys);
          if (forFetch > 0 || forChange > 0) {
            if (fetching && forFetch === 0) await fetches.refund(keys);
            if (forChange === 0) await changes.refund(keys);
            const wait = Math.max(forFetch, forChange);
            return later(reply, 'rate-limited', forFetch > 0 ? TOO_MANY_SKIPS : TOO_MANY_CHANGES, wait);
          }
          const address = keys.slice(1);
          giveBack = async () => {
            await changes.refund(address);
            if (fetching) await fetches.refund(address);
          };
        }
        // A read from anyone but the host itself is held to the wider rate of reads: a logged-in one by the person
        // behind it alone, whatever login or token they use (a token the host made, by itself); one without a login by
        // its address. Many people share an address
        // (a household, an office, Docker's bridge, a proxy not trusted): counted by it, fifteen panels opening at
        // once behind one were refused, and a refused /me shows the panel's start-failed page.
        if (spec.method === 'GET' && !(caller && hostItself(caller))) {
          const keys = caller ? readKeys(caller) : [`address ${addressKey(request.ip)}`];
          // A search, which starts yt-dlp, is held to its own rate as well, by the same keys (both must have a token).
          const searching = name === 'search';
          const forSearch = searching ? await searches.spend(keys) : 0;
          const forRead = await reads.spend(keys);
          if (forSearch > 0 || forRead > 0) {
            if (searching && forSearch === 0) await searches.refund(keys);
            if (forRead === 0) await reads.refund(keys);
            const wait = Math.max(forSearch, forRead);
            return later(reply, 'rate-limited', forSearch > 0 ? TOO_MANY_SEARCHES : TOO_MANY_READS, wait);
          }
        }
        const params = (request.params ?? {}) as Record<string, unknown>;
        // Aborted when the caller goes away before its answer is sent (a search whose words were typed over), so the
        // work it started can stop.
        const gone = new AbortController();
        reply.raw.once('close', () => {
          if (!reply.raw.writableFinished) gone.abort();
        });
        try {
          const context =
            typeof params.guild === 'string' && caller
              ? await deps.access.context(caller.principal, params.guild)
              : null;
          return await handler({
            params: params as never,
            query: (request.query ?? {}) as never,
            body: (request.body ?? {}) as never,
            caller,
            context: context as never,
            deps,
            signal: gone.signal,
            live: hub,
            databaseAnswers: async () => (await options.health.read()).parts.database?.state !== 'down',
          });
        } catch (error) {
          if ((error instanceof ActionError && !error.spent) || error instanceof StoreError) await giveBack?.();
          throw error;
        }
      },
    });
  }

  // The audio of a prepared track, for browsers playing along. Only a track that a server the caller can open is
  // playing or has queued: a login cannot walk the track numbers and make ffmpeg convert the whole cache. Range
  // requests let a browser seek without downloading it all.
  app.get<{ Params: { guild: string; track: string }; Querystring: { format?: string } }>(
    `${API_PREFIX}/guilds/:guild/tracks/:track/audio`,
    async (request, reply) => {
      // Sending audio is the heaviest thing jukecord does for a browser; while it is behind, the browser asks again in
      // a moment (the panel does not take this for a format it cannot play).
      if (behind()) return later(reply, 'busy', BUSY, 2000);
      // An address that failed too often is refused here too, for a credential that does not work.
      const { caller, blocked, waitMs, refused } = await identify(request, reply);
      if (blocked) return tooMany(reply, waitMs);
      if (!caller) return failure(reply, 'unauthorized', refused);
      const context = await deps.access.context(caller.principal, request.params.guild);
      // From this process's media cache, or the core's (files.ts): the same checks, files and refusals.
      const format = audioFormat(request.query.format);
      return files.audio(request, reply, context.guildId, Number(request.params.track), format);
    },
  );

  // The keys a caller's covers are counted under when jukecord must fetch one first; none for the host itself, which
  // is not held to a rate, as for every other request (a token it made is).
  const coverKeys = (request: FastifyRequest, caller: Caller): string[] | null =>
    hostItself(caller) ? null : [`login ${loginKey(caller)}`, `address ${addressKey(request.ip)}`];

  // A track's cover, from jukecord itself: only for a track the server shows somewhere (playing, queued, in its
  // history or in one of its playlists), to a login that can open that server.
  app.get<{ Params: { guild: string; track: string } }>(
    `${API_PREFIX}/guilds/:guild/tracks/:track/cover`,
    async (request, reply) => {
      const { caller, blocked, waitMs, refused } = await identify(request, reply);
      if (blocked) return tooMany(reply, waitMs);
      if (!caller) return failure(reply, 'unauthorized', refused);
      const context = await deps.access.context(caller.principal, request.params.guild);
      const guest = caller.principal.kind === 'guest';
      return files.cover(request, reply, context, guest, Number(request.params.track), coverKeys(request, caller));
    },
  );

  // The picture of a search's result before it is added (the add field's list), from jukecord as a track's cover is,
  // so the browser does not ask the image host either: only for an address a search found in the last half hour, to
  // people who may search. It is kept by the same key as the track the result becomes, so adding it fetches nothing.
  app.get<{ Params: { guild: string }; Querystring: { url?: unknown } }>(
    `${API_PREFIX}/guilds/:guild/search/cover`,
    async (request, reply) => {
      const { caller, blocked, waitMs, refused } = await identify(request, reply);
      if (blocked) return tooMany(reply, waitMs);
      // Held to what the search itself needs, as the operations are: whoever cannot search has no result to see.
      const verdict = permission(API.search.access, caller);
      if (!caller || verdict === 'unauthorized') return failure(reply, 'unauthorized', refused);
      // A guest cannot search (the operations hold guests to GUEST_MAY, and the search is not one of them).
      if (caller.principal.kind === 'guest') return failure(reply, 'forbidden', GUEST_ONLY);
      if (verdict === 'forbidden') return failure(reply, 'forbidden', forbiddenFor(API.search.access, caller));
      const context = await deps.access.context(caller.principal, request.params.guild);
      const address = typeof request.query.url === 'string' ? request.query.url : '';
      return files.searchCover(request, reply, context, address, coverKeys(request, caller));
    },
  );

  // Live updates. A browser's cookie is only accepted from the panel's own pages (another site could otherwise open
  // a connection with it).
  app.get<{ Querystring: LiveQuery }>(`${API_PREFIX}/events`, { websocket: true }, (socket, request) => {
    // What the browser says while its login is read from the database (the "listening" a panel sends as it opens) is
    // kept, in order, and handed to the hub when it takes the connection: nothing it says is lost meanwhile.
    const early: string[] = [];
    const keep = (data: unknown): void => {
      early.push(String(data));
    };
    socket.on('message', keep);
    const take = async (): Promise<void> => {
      // A blocked address with a credential that does not work is told to come back later (1013), which a panel takes
      // as "reconnect after a wait"; one that works gets in.
      const { caller, blocked, waitMs, refused } = await identify(request);
      if (blocked) {
        socket.close(1013, tooManyWords(waitMs, 'address'));
        return;
      }
      if (!caller) {
        socket.close(4401, refused);
        return;
      }
      if (caller.via === 'session' && !sameOrigin(request, options.publicUrl)) {
        socket.close(4403, 'connections come from the panel only');
        return;
      }
      await hub.attach(socket, caller, {
        guild: typeof request.query.guild === 'string' ? request.query.guild : undefined,
        // gzip=1: the panel can decompress (it has DecompressionStream), so big messages may come as gzip frames.
        gzip: request.query.gzip === '1',
        // patches=1: it applies the queue's patches (queue-patch), so the whole queue comes only in its state and
        // after a gap; a client that does not say so gets the whole queue at every change, as before.
        patches: request.query.patches === '1',
        // For the cap per address: the browser's address (behind a trusted proxy, the one it forwarded).
        address: request.ip,
        // Handed over once, as the hub starts listening itself.
        early: () => {
          socket.off('message', keep);
          return early;
        },
      });
    };
    // A login that cannot be read (the database failing) ends the connection with its reason, rather than leaving it
    // open with nobody listening.
    take().catch((error: unknown) => {
      log.warn('could not take a live connection', { error });
      socket.close(1011, 'jukecord could not take the connection');
    });
  });

  // The OpenAPI document of the API, made once: it is the same for every request, and anyone may ask for it (made
  // afresh it cost 3.5 ms of the event loop and 80 KB each time).
  let openApi: Buffer | null = null;
  app.get(`${API_PREFIX}/openapi.json`, async (_request, reply) => {
    openApi ??= Buffer.from(JSON.stringify(openApiDocument(API_PREFIX)));
    return reply.type('application/json; charset=utf-8').send(openApi);
  });

  // Logging in with Discord: off to Discord, and back.
  app.get<{ Querystring: { next?: string } }>('/auth/login', async (request, reply) => {
    if (!auth.discordLogin) return reply.redirect('/login?error=no-discord-login');
    const started = auth.oauthStart(typeof request.query.next === 'string' ? request.query.next : '/');
    return reply.header('set-cookie', started.cookie).redirect(started.location);
  });
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    '/auth/callback',
    async (request, reply) => {
      reply.header('set-cookie', auth.clearOAuthCookie());
      const { code, state, error } = request.query;
      if (error || !code || !state) {
        // An SSO login sent here for the proof of its Discord user, turned back: in as the member it is, unlinked.
        const proof = await auth.takeLinkProof(request.headers.cookie);
        if (proof) {
          const principal = await auth.finishLinkProof(proof, null);
          reply.header('set-cookie', [auth.clearOAuthCookie(), await auth.startSession(principal)]);
          auth.counted('oidc', 'ok');
          log.info('logged in through SSO, its Discord user not proven (turned back at Discord)', { user: proof.name });
          return reply.redirect(proof.next);
        }
        return reply.redirect('/login?error=cancelled');
      }
      // Counted before Discord is asked, and refused when the address failed too often: whether this login works is
      // only known from Discord's answer, and a blocked address must not be able to make jukecord ask Discord over and
      // over (Discord limits how often it may), nor many tries sent at once all get through before any is counted. A
      // try that was no failure is forgiven at the end.
      const keys = [addressFailures(request.ip)];
      if (!(await auth.limiter.enter(keys))) {
        auth.counted('discord', 'blocked');
        return reply.redirect(tooManyPage(await auth.limiter.wait(keys)));
      }
      let failed = false;
      try {
        const { person, next } = await auth.oauthFinish(code, state, request.headers.cookie);
        // An SSO login that came for the proof of the Discord user its provider names: linked when this is that user.
        const proof = await auth.takeLinkProof(request.headers.cookie);
        if (proof) {
          const principal = await auth.finishLinkProof(proof, person);
          if (principal.kind === 'user') deps.access.forget(principal.userId);
          reply.header('set-cookie', [auth.clearOAuthCookie(), await auth.startSession(principal)]);
          auth.counted('oidc', 'ok');
          if (principal.kind === 'user')
            log.info('logged in through SSO as a Discord user, proven', { user: person.name });
          else
            log.warn('an SSO login whose provider names another Discord user than the one who logged in at Discord', {
              user: proof.name,
            });
          return reply.redirect(proof.next);
        }
        await deps.store.users.upsert(person);
        // Asked afresh at every login: someone refused a minute ago may have joined the server since.
        deps.access.forget(person.id);
        // Only people in a server the bot is in get in: the panel is for those servers.
        const guilds = await deps.access.guilds({ kind: 'user', userId: person.id });
        if (guilds.length === 0) {
          auth.counted('discord', 'denied');
          return reply.redirect('/login?error=not-a-member');
        }
        reply.header('set-cookie', [
          auth.clearOAuthCookie(),
          await auth.startSession({ kind: 'user', userId: person.id }),
        ]);
        auth.counted('discord', 'ok');
        log.info('logged in with Discord', { user: person.name });
        return reply.redirect(next);
      } catch (failure) {
        // Just started and not connected to Discord yet: not the person's failure, and not counted as one.
        if (failure instanceof ActionError && failure.code === 'unavailable') {
          auth.counted('discord', 'unavailable');
          return reply.redirect('/login?error=connecting');
        }
        auth.counted('discord', 'failed');
        log.info('a Discord login failed', { reason: failure instanceof Error ? failure.message : String(failure) });
        // A state that is no login of this browser (an old tab, or a link or an image another page points here) is
        // nobody's guess: not counted, or any page could lock its visitors' address out.
        if (failure instanceof DiscordLoginError && failure.code === 'expired')
          return reply.redirect('/login?error=expired');
        failed = true;
        return reply.redirect('/login?error=failed');
      } finally {
        if (!failed) await auth.limiter.forgive(keys);
      }
    },
  );
  // Logging in through the host's identity provider (OIDC): off to the provider, and back. Where the person wanted to
  // go travels with the login on the cache, checked to be a path on this site.
  app.get<{ Querystring: { next?: string; another?: string } }>('/auth/sso', async (request, reply) => {
    const oidc = auth.oidc;
    if (!oidc) return reply.redirect('/login?error=no-sso');
    // Held to a rate per address: each start keeps a login's state on the cache for ten minutes.
    if (!(await auth.mayStartSso(request.ip))) {
      auth.counted('oidc', 'blocked');
      return reply.redirect('/login?error=sso-too-fast');
    }
    try {
      const started = await oidc.start(
        safeNext(typeof request.query.next === 'string' ? request.query.next : '/'),
        // After an account jukecord does not let in: the provider asks for another.
        request.query.another !== undefined,
      );
      const tie = cookie(started.cookie.name, started.cookie.value, {
        maxAgeSeconds: started.cookie.maxAgeMs / 1000,
        secure: auth.secure,
      });
      return reply.header('set-cookie', tie).redirect(started.location);
    } catch (failure) {
      // The provider's document could not be read: its trouble, said on the login page; the next try asks again.
      auth.counted('oidc', 'unavailable');
      log.warn('could not start a login through SSO', { reason: reasonOf(failure) });
      return reply.redirect('/login?error=sso-unavailable');
    }
  });
  app.get('/auth/sso/callback', async (request, reply) => {
    // The cookie that tied the login to this browser has done its job, whatever happens next.
    reply.header('set-cookie', cookie(SSO_COOKIE, '', { maxAgeSeconds: 0, secure: auth.secure }));
    const oidc = auth.oidc;
    const settings = deps.loginSettings?.oidc;
    if (!oidc || !settings) return reply.redirect('/login?error=no-sso');
    // Counted before the provider is asked, and refused when the address failed too often: a blocked address must not
    // be able to make jukecord trade codes on and on, nor many sent at once all be traded before any is counted. A try
    // that was no failure is forgiven at the end.
    const keys = [addressFailures(request.ip)];
    if (!(await auth.limiter.enter(keys))) {
      auth.counted('oidc', 'blocked');
      return reply.redirect(tooManyPage(await auth.limiter.wait(keys)));
    }
    let failed = false;
    // The provider's answer, as it put it after the "?".
    const query = new URLSearchParams(request.raw.url?.split('?')[1] ?? '');
    try {
      const { identity, next } = await oidc.finish(query, parseCookies(request.headers.cookie).get(SSO_COOKIE));
      const level = levelOf(identity.groups, settings.groups, sameOidcGroup);
      // Their Discord user, when the provider names one: linked only to the one this login was proven to be (with
      // Discord login set up and a bot to ask about them); one not proven yet is proven first, at Discord.
      const linked =
        level === null
          ? null
          : await auth.linkedUser(
              memberKey('oidc', identity.subject, identity.issuer),
              identity.discordId,
              deps.directory() !== null,
            );
      if (level !== null && linked === 'unproven' && identity.discordId !== null) {
        const proof = await auth.startLinkProof({
          memberId: memberKey('oidc', identity.subject, identity.issuer),
          name: identity.name,
          discordId: identity.discordId,
          level,
          next,
        });
        log.info('sent an SSO login to Discord, to prove the Discord user its provider names', { user: identity.name });
        return reply
          .header('set-cookie', [cookie(SSO_COOKIE, '', { maxAgeSeconds: 0, secure: auth.secure }), proof.cookie])
          .redirect(proof.location);
      }
      const principal = await auth.admit('oidc', identity, level, linked === 'unproven' ? null : linked);
      if (!principal) {
        auth.counted('oidc', 'denied');
        log.info('refused a login through SSO: in none of the groups jukecord lets in', {
          user: identity.name,
          groups: identity.groups.length,
        });
        return reply.redirect('/login?error=no-group');
      }
      // Asked afresh at a Discord user's login: someone refused a minute ago may have joined a server since.
      if (principal.kind === 'user') deps.access.forget(principal.userId);
      reply.header('set-cookie', [
        cookie(SSO_COOKIE, '', { maxAgeSeconds: 0, secure: auth.secure }),
        await auth.startSession(principal),
      ]);
      auth.counted('oidc', 'ok');
      log.info('logged in through SSO', {
        user: identity.name,
        level: level ?? undefined,
        ...(principal.kind === 'user' ? { discord: true } : {}),
      });
      return reply.redirect(next);
    } catch (failure) {
      const code = failure instanceof OidcError ? failure.code : 'failed';
      // Only a code the provider refused counts, as any failed login does. The provider not answering is not the
      // person's failure, nor is turning back there; nor is a state that is no login of this browser (an old tab, or a
      // link or an image another page points here), or any page could lock its visitors' address out.
      failed = code === 'failed';
      auth.counted('oidc', code === 'unavailable' ? 'unavailable' : code === 'cancelled' ? 'denied' : 'failed');
      log.info('a login through SSO did not go through', { reason: reasonOf(failure) });
      return reply.redirect(`/login?error=sso-${code}`);
    } finally {
      if (!failed) await auth.limiter.forgive(keys);
    }
  });

  // Logging in with an account of the host's directory (LDAP, Active Directory): the login page's form sends the name
  // and the password here, from the panel's own pages only (another site cannot log a browser in as someone). Held
  // back per address and per name before the directory is asked, so neither a guess at one account from many places
  // nor many accounts from one place goes fast.
  app.post<{ Body: { username?: unknown; password?: unknown; next?: unknown } }>(
    '/auth/directory',
    async (request, reply) => {
      if (!sameOrigin(request, options.publicUrl)) {
        return failure(reply, 'forbidden', 'connections come from the panel only');
      }
      const ldap = auth.ldap;
      const settings = deps.loginSettings?.ldap;
      if (!ldap || !settings)
        return failure(reply, 'not-found', 'logging in with a directory account is not set up here');
      const body = request.body ?? {};
      const username = typeof body.username === 'string' ? body.username : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const refused = (status: number, code: string, message: string) =>
        reply.code(status).send({ error: { code, message } });
      // Counted before the directory is asked, and refused when the address or the name failed too often: tries sent
      // at the same moment are each counted before any is answered, so twenty get through however many come at once.
      // A try that was no failure (a person let in, a directory that did not answer) is forgiven at the end.
      const keys = [addressFailures(request.ip), nameFailures('ldap', username)];
      // Held back: by the name when the name failed too often (from anywhere), else by the address, and until when.
      const heldBack = async (byKeys: readonly string[]) => {
        const name = await auth.limiter.wait(byKeys.slice(1));
        const waitMs = Math.max(name, await auth.limiter.wait(byKeys.slice(0, 1)));
        return tooMany(reply, waitMs, name > 0 ? 'name' : 'address');
      };
      if (!(await auth.limiter.enter(keys))) {
        auth.counted('ldap', 'blocked');
        return heldBack(keys);
      }
      let failed = false;
      // What this try is counted under: the address and the name, and the account the name found once it is found.
      const counted = [...keys];
      try {
        const identity = await ldap.login(username, password, {
          // Counted by the account too, before its password is sent: every name that finds it (its mail, another
          // spelling the directory takes) is one count, so twenty guesses at it is all, under whatever names.
          found: async (subject) => {
            const key = entryFailures('ldap', subject);
            if (!(await auth.limiter.enter([key]))) return false;
            counted.push(key);
            return true;
          },
        });
        const level = levelOf(identity.groups, settings.groups, sameLdapGroup);
        const principal = await auth.admit('ldap', identity, level);
        if (!principal) {
          auth.counted('ldap', 'denied');
          log.info('refused a directory login: in none of the groups jukecord lets in', {
            user: identity.name,
            groups: identity.groups.length,
          });
          return refused(403, 'no-group', 'your account is in none of the groups jukecord lets in');
        }
        auth.counted('ldap', 'ok');
        log.info('logged in with a directory account', { user: identity.name, level: level ?? undefined });
        const next = safeNext(typeof body.next === 'string' ? body.next : '/');
        return reply.header('set-cookie', await auth.startSession(principal)).send({ ok: true, next });
      } catch (failure) {
        const code = failure instanceof LdapError ? failure.code : 'unavailable';
        // The name or password the person typed is never in the log, nor in what the panel is told: only why.
        log.info('a directory login did not go through', { reason: code, detail: reasonOf(failure) });
        if (code === 'invalid') return refused(400, 'invalid', 'type your name and your password');
        if (code === 'blocked') {
          auth.counted('ldap', 'blocked');
          // The account the name found failed too often: said as the name's, which tells nothing of the account.
          return heldBack(counted);
        }
        if (code === 'unavailable') {
          auth.counted('ldap', 'unavailable');
          return refused(503, 'directory-down', 'the directory did not answer; try again in a moment');
        }
        if (code === 'ambiguous') {
          auth.counted('ldap', 'denied');
          return refused(409, 'ambiguous', 'the directory has more than one account by that name');
        }
        // More groups than jukecord reads for one account: refused as no group would be, with why (the log says it
        // too), where the account was refused as in none at all.
        if (code === 'groups') {
          auth.counted('ldap', 'denied');
          return refused(403, 'no-group', reasonOf(failure));
        }
        // A refused name or password stays counted against the address and the name; the try after the twentieth is
        // refused before the directory is asked. One answer for a wrong password, an expired one and an account
        // turned off: Active Directory says "expired" or "turned off" only for the right password, so telling them
        // apart would tell whoever guesses that the guess was right. The reason is in the log (above).
        failed = true;
        auth.counted('ldap', 'failed');
        return refused(401, 'wrong-password', 'wrong name or password');
      } finally {
        if (!failed) await auth.limiter.forgive(counted);
      }
    },
  );

  // A one-time login link from `jukecord open`: /auth/link/<code> is the panel's own page, which sends the code here,
  // and the browser becomes the host, or the host's friend with the view or control the link was made for. Opening the
  // address alone uses nothing up: a chat shows a preview of a link sent in it by opening it itself, and the friend it
  // was for found it used. JSON only, which another site's page cannot send.
  app.post<{ Body: { code?: unknown } }>('/auth/link', async (request, reply) => {
    // A link that works logs in even from a blocked address (it was made by the host a moment ago); one that does not
    // counts as a failure, and from a blocked address says so.
    const scope = await auth.useLink(typeof request.body?.code === 'string' ? request.body.code : '');
    if (scope === null) {
      const blocked = await auth.limiter.fail([addressFailures(request.ip)]);
      auth.counted('link', blocked ? 'blocked' : 'failed');
      return blocked
        ? tooMany(reply, await auth.limiter.wait([addressFailures(request.ip)]))
        : failure(reply, 'not-found', 'this login link was used already or has expired');
    }
    auth.counted('link', 'ok');
    log.info(scope === 'admin' ? 'logged in with a login link' : 'a friend logged in with a login link', { scope });
    return reply.header('set-cookie', await auth.startLinkSession(scope)).send({ ok: true });
  });
  // A listening link: /listen#<code> is the panel's own page, which sends the code here (the part after "#" never
  // reaches a server, so no log or proxy sees it). The browser comes in as a guest of the link, unless it is logged
  // in already. Only from the panel's own pages: another site cannot make a browser its guest.
  app.post<{ Body: { code?: unknown } }>('/auth/listen', async (request, reply) => {
    if (!sameOrigin(request, options.publicUrl)) {
      return failure(reply, 'forbidden', 'connections come from the panel only');
    }
    const code = typeof request.body?.code === 'string' ? request.body.code : '';
    const { caller } = await identify(request);
    const used = await auth.useListenLink(code, caller);
    if (used.kind === 'invalid') {
      // A code that does not work is a failed login like any other (a guess at the codes is held back).
      const blocked = await auth.limiter.fail([addressFailures(request.ip)]);
      auth.counted('listen', blocked ? 'blocked' : 'failed');
      return blocked
        ? tooMany(reply, await auth.limiter.wait([addressFailures(request.ip)]))
        : failure(reply, 'not-found', 'this listening link has ended or does not exist');
    }
    if (used.kind === 'full') {
      auth.counted('listen', 'denied');
      return failure(reply, 'conflict', 'this listening link has as many guests as it allows');
    }
    if (used.kind === 'already') return reply.send({ ok: true });
    auth.counted('listen', 'ok');
    log.info('a guest came in with a listening link', { link: used.linkId, guild: used.guildId });
    return reply.header('set-cookie', used.cookie).send({ ok: true });
  });
  app.post('/auth/logout', async (request, reply) => {
    const { caller, blocked, waitMs } = await identify(request);
    if (blocked) return tooMany(reply, waitMs);
    if (caller && !auth.csrfOk(caller, request.headers[CSRF_HEADER] as string | undefined)) {
      return failure(reply, 'forbidden', "the logout came without the panel's CSRF token");
    }
    if (caller?.principal.kind === 'user') deps.access.forget(caller.principal.userId);
    // This browser's live connection ends with its login (on every edge of a split jukecord).
    if (caller?.sessionHash) hub.endSession(caller.sessionHash);
    const ended = await auth.endSession(caller);
    // A login through the host's identity provider logs out there too, when it offers that: the panel goes where the
    // answer says, and the provider sends it back to the login page. Every other logout answers nothing, as before.
    const principal = caller?.principal;
    const throughSso =
      principal !== undefined &&
      ((principal.kind === 'member' && principal.provider === 'oidc') ||
        (principal.kind === 'user' && principal.level !== undefined));
    const next = throughSso ? await auth.oidc?.logoutUrl() : null;
    if (next) return reply.header('set-cookie', ended).send({ next });
    return reply.header('set-cookie', ended).code(204).send();
  });

  // Health: alive (the process answers, nothing checked: a liveness probe must not fail for a database that is down),
  // ready (it can serve: each part's state, kept for a second), and the figures for Prometheus.
  app.get('/healthz', async (_request, reply) => reply.type('text/plain').send('ok\n'));
  app.get('/readyz', async (_request, reply) => {
    const readiness = await options.health.read();
    return reply
      .code(readiness.ready ? 200 : 503)
      .header('cache-control', 'no-store')
      .send(readiness);
  });
  // Metrics are for a scraper beside jukecord (on the same machine, in the same cluster or network), or one that shows
  // the metrics token, not for the internet: a request that came through the reverse proxy (it carries
  // X-Forwarded-For, or the standard Forwarded) or from a public address, without the token, gets the 404 any unknown
  // path gets, so the version and the counts are not handed to everyone (src/metrics/http.ts). The connection's own
  // address decides, not a forwarded one.
  app.get('/metrics', async (request, reply) => {
    const verdict = gate.verdict(request.socket.remoteAddress ?? '', request.headers);
    if (verdict === 'hidden') return reply.code(404).send({ error: { code: 'not-found', message: 'no such path' } });
    if (verdict === 'wrong-token') {
      return failure(reply.header('www-authenticate', 'Bearer'), 'unauthorized', 'the metrics token is not right');
    }
    // Prometheus asks for OpenMetrics first; anything else gets the text format.
    const exposition = negotiate(request.headers.accept);
    const text = await registry.scrape(exposition.format);
    reply.type(exposition.contentType).header('cache-control', 'no-store').header('vary', 'accept, accept-encoding');
    if (!/\bgzip\b/.test(String(request.headers['accept-encoding'] ?? ''))) return reply.send(text);
    return reply.header('content-encoding', 'gzip').send(await gzipped(text));
  });

  // Anything else: the panel's page for a browser asking for a page (the panel draws /stats, /login ... itself), and
  // for / and a login link whatever asks for them (the panel's address itself; a chat's preview, which then has the
  // panel's name to show); a JSON 404 for the rest.
  app.setNotFoundHandler(async (request, reply) => {
    const route = request.url.split('?')[0];
    const wantsPage =
      request.method === 'GET' &&
      (route === '/' || route?.startsWith('/auth/link/') || String(request.headers.accept ?? '').includes('text/html'));
    if (wantsPage && !request.url.startsWith('/api/')) {
      if (panelDir) return reply.header('cache-control', 'no-cache').sendFile('index.html', panelDir);
      // Not built (or built from an older source): what to do, in a plain page, where it said "no such address".
      return reply
        .type('text/html; charset=utf-8')
        .header('cache-control', 'no-store')
        .send(`<!doctype html><title>jukecord</title><p>${UNBUILT[unbuilt ?? 'missing']}.</p>`);
    }
    return failure(reply, 'not-found', `no such address: ${request.method} ${request.url.split('?')[0]}`);
  });

  return {
    app,
    hub,
    setMetricsToken: (token) => gate.setToken(token),
    listen: () => app.listen({ host: options.host, port: options.port }),
    close: async () => {
      hub.close();
      pressure?.stop();
      stopping.abort();
      // A cache of its own goes with the server; a shared one is its owner's to close.
      await ownCache?.close();
      // Fastify closes the idle connections and waits for the answers under way. Audio to a browser lasts as long as
      // the browser takes to read it (a paused <audio> reads nothing for minutes), and jukecord gives its whole stop ten
      // seconds: what is still under way after two is cut.
      const cut = setTimeout(() => app.server.closeAllConnections(), 2000);
      cut.unref();
      try {
        await app.close();
      } finally {
        clearTimeout(cut);
      }
    },
  };
}

// Whether a request comes from the panel's own origin: the address it was sent to, or the public address.
function sameOrigin(request: FastifyRequest, publicUrl: string): boolean {
  const origin = request.headers.origin;
  // Programs do not send Origin; browsers always do on WebSocket. No Origin means no browser, so no cookie risk.
  if (!origin) return true;
  const here = `${request.protocol}://${request.headers.host ?? ''}`;
  return origin === here || origin === new URL(publicUrl).origin;
}

/** The operation names the server answers (for tests). */
export const SERVED: readonly OperationName[] = OPERATIONS;

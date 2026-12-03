/**
 * The panel's side of the API: one function per action it offers, all through one request function that adds the
 * CSRF header and turns errors into exceptions with jukecord's message.
 *
 * PANEL_ACTIONS lists what the panel can do; the parity test (tests/unit/panel-parity.test.ts) checks it against the
 * shared actions, so a feature cannot exist in Discord or the API and be missing here.
 */

import type { SoundPreset } from '../../src/core/sound.ts';

/** Every action the panel offers, by the shared action names. */
export const PANEL_ACTIONS = [
  'add',
  'play-now',
  'skip',
  'remove-current',
  'pause',
  'resume',
  'seek',
  'repeat',
  'stop',
  'now-playing',
  'queue',
  'remove',
  'move',
  'jump',
  'shuffle',
  'dedupe',
  'clear',
  'history',
  'playlists',
  'playlist-save',
  'playlist-load',
  'playlist-rename',
  'playlist-delete',
  'join',
  'leave',
  'voice-channels',
  'stats',
  'settings',
  'dj-role',
  'status',
  // The login's own operations the panel offers (logs and tokens for the menu and the log page).
  'me',
  'guilds',
  'tokens',
  'token-create',
  'token-revoke',
  // Every browser logged in, ending one, and ending every one but this browser's (the host's, in the menu).
  'sessions',
  'session-end',
  'sessions-end',
  'logs',
  'wrapped',
  'alerts-channel',
  'lyrics',
  'stop-after',
  'listen-links',
  'listen-link-create',
  'listen-link-revoke',
  // The host's login links, made in the Invite dialog for a friend (view or control).
  'login-link',
  // How a server's people share the music, and how its voice channel sounds.
  'stay',
  'vote-skip',
  'take-turns',
  'turns-now',
  'person-limit',
  'volume',
  'sound',
  'search',
  'likes',
  'like',
  'unlike',
  'likes-add',
  'autoplay',
  'playlist-export',
  'playlist-import',
  // The host's own settings page: every setting, the tests of an address and of each way of logging in, the database
  // move and the restart.
  'host-settings',
  'host-settings-change',
  'settings-test-database',
  'settings-test-cache',
  'settings-test-bus',
  'settings-test-bot',
  'auth-test-discord',
  'auth-test-oidc',
  'auth-test-ldap',
  'database-move',
  'database-move-status',
  'database-move-switch',
  'database-move-cancel',
  'restart',
  'settings-authorities-import',
  'settings-authorities-remove',
] as const;

export type PanelAction = (typeof PANEL_ACTIONS)[number];

/**
 * The actions whose answers reach the panel over the live connection instead of a request: the player, the queue and
 * the voice channel arrive whole when a server is shown and again with every change (src/web/events.ts).
 */
export const LIVE_ACTIONS: Readonly<Partial<Record<PanelAction, string>>> = {
  'now-playing': 'player',
  queue: 'queue',
  'voice-channels': 'voice',
};

/** One problem of a refused change of settings, by the settings it is about. */
export interface SettingProblem {
  names: string[];
  message: string;
}

/**
 * A refusal from jukecord, with its code (invalid, forbidden, conflict ...); a refused change of settings has each of
 * its problems by setting.
 */
export class ApiError extends Error {
  override name = 'ApiError';
  readonly code: string;
  readonly status: number;
  readonly problems: SettingProblem[];
  /** How many seconds jukecord asks to wait before trying again (its Retry-After), when it says. */
  readonly retryAfter: number | null;
  constructor(
    code: string,
    message: string,
    status: number,
    problems: SettingProblem[] = [],
    retryAfter: number | null = null,
  ) {
    super(message);
    this.code = code;
    this.status = status;
    this.problems = problems;
    this.retryAfter = retryAfter;
  }
}

/**
 * The seconds an answer's Retry-After asks to wait: jukecord sends whole seconds (a try held back after too many failed
 * logins, a restart under way). A date, or nothing, is null: the words then say no time.
 */
export function retryAfterOf(response: Response): number | null {
  const header = response.headers.get('retry-after')?.trim() ?? '';
  // Seconds only, as jukecord writes them; an HTTP date from a proxy in front of it is left out.
  if (!/^\d+$/.test(header)) return null;
  const seconds = Number(header);
  return seconds > 0 ? seconds : null;
}

// The CSRF token of this login, from /me; sent with every change.
let csrf: string | null = null;

/** Remembers the CSRF token (after /me). */
export function setCsrf(token: string | null): void {
  csrf = token;
}

// Whether this page has asked to log out (logOut): the end of its login that follows is its own.
let leaving = false;

/** Whether this page has asked to log out, so the login it loses is not one that ended under it. */
export function loggingOut(): boolean {
  return leaving;
}

/**
 * Whether jukecord's refusal says the login's way in is off here now (src/web/auth.ts, wayOffWords): "the way this
 * login came in by (SSO) is not set up here now: it lets in again once it is". Its words, not a code: the API answers
 * 401 "unauthorized" for every login it does not let in.
 */
export function isWayOff(reason: string): boolean {
  return /^the way this login came in by \(.+\) is not set up here now/.test(reason);
}

/** Called when a request finds the login gone (the panel shows the login page), with jukecord's reason. */
let onLoggedOut: (reason: string) => void = () => {};
export function whenLoggedOut(fn: (reason: string) => void): void {
  onLoggedOut = fn;
}

/**
 * How long the panel waits for jukecord's answer to a request before it gives up: then it says so in its own words
 * and the key that asked is free again. A request to a jukecord that went away (its container stopped, a laptop's
 * network gone) was never answered: its key stayed busy with no word of why, and the presses after it did nothing.
 */
export const ANSWER_MS = 10_000;

/**
 * The longer wait of a request that looks something up at the sites, uploads or imports, or tests another server: an
 * address added (a playlist's tracks), a search, a playlist file, a database's address. jukecord's own limits on those
 * run past ten seconds (a track's lookup has a minute by default), and an answer it is still working on is not lost.
 */
export const LONG_MS = 180_000;

/** The actions whose requests wait LONG_MS for their answer; every other one waits ANSWER_MS. */
export const LONG_ACTIONS: ReadonlySet<PanelAction> = new Set<PanelAction>([
  // What an address holds is looked up at its site first (a playlist's tracks, a link of another service's).
  'add',
  'play-now',
  // A lookup at YouTube, and one at the lyrics' site.
  'search',
  'lyrics',
  // A playlist file sent and its lines looked up; a file of certificates sent.
  'playlist-import',
  'settings-authorities-import',
  // Discord connects the bot to a voice channel, for which jukecord waits up to twenty seconds.
  'join',
  // A year of plays counted, and the log read back.
  'stats',
  'wrapped',
  'logs',
  // Another server asked: a database, a cache, a bus, Discord, an identity provider, a directory.
  'settings-test-database',
  'settings-test-cache',
  'settings-test-bus',
  'settings-test-bot',
  'auth-test-discord',
  'auth-test-oidc',
  'auth-test-ldap',
  'database-move',
]);

/** How long an action's request waits for its answer. */
export function limitOf(action: PanelAction): number {
  return LONG_ACTIONS.has(action) ? LONG_MS : ANSWER_MS;
}

/** What a request that ran out of time says, in the panel's toast (core/say.ts has it in Korean). */
export const NO_ANSWER = 'jukecord did not answer';

/**
 * Sends a request to /api/v1 and returns the JSON answer; `signal` drops it (a search typed over). One that gets no
 * whole answer within `limit` milliseconds ends as jukecord's silence (ApiError no-answer, status 0): never answered,
 * as told apart from an answer that is a failure.
 */
export async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  limit = ANSWER_MS,
): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (method !== 'GET' && csrf) headers['x-jukecord-csrf'] = csrf;
  if (body !== undefined) headers['content-type'] = 'application/json';
  // The request's own stop: the caller's (a search typed over), or the time running out, whichever comes first.
  const stop = new AbortController();
  // Whether it was the time: the caller's own stop stays the AbortError it expects.
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    stop.abort();
  }, limit);
  const dropped = () => stop.abort();
  if (signal?.aborted) stop.abort();
  else signal?.addEventListener('abort', dropped, { once: true });
  let response: Response;
  let text: string;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: stop.signal,
    });
    // The answer's body within the same time: a proxy that sends the head and then nothing is no answer either.
    text = await response.text();
  } catch (error) {
    if (late) throw new ApiError('no-answer', NO_ANSWER, 0);
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', dropped);
  }
  let json: unknown = null;
  try {
    json = text ? (JSON.parse(text) as unknown) : null;
  } catch {
    // Not jukecord's answer: a reverse proxy's or an Ingress's own page (an HTML 502 while jukecord restarts). Said
    // in the panel's words with the status, where the parser's own error was shown before ("Unexpected token '<'").
    if (response.status === 401) onLoggedOut('');
    throw new ApiError('no-answer', `jukecord did not answer (${response.status})`, response.status);
  }
  if (!response.ok) {
    const error = (json as { error?: { code?: string; message?: string; problems?: SettingProblem[] } } | null)?.error;
    // With jukecord's reason: a login whose way in is off is told so, not that it ended.
    if (response.status === 401) onLoggedOut(error?.message ?? '');
    throw new ApiError(
      error?.code ?? String(response.status),
      error?.message ?? `HTTP ${response.status}`,
      response.status,
      Array.isArray(error?.problems) ? error.problems : [],
      // When to try again, where jukecord says (a 429's, a 503's).
      retryAfterOf(response),
    );
  }
  return json as T;
}

// The API's shapes, as the panel reads them.
export interface Track {
  id: number;
  url: string;
  title: string;
  uploader: string | null;
  durationMs: number | null;
  thumbnail: string | null;
}
export interface QueueItem {
  id: number;
  position: number;
  track: Track;
  addedBy: string | null;
  addedByName: string | null;
  addedAt: number;
}
export interface Queue {
  items: QueueItem[];
  version: number;
}
export interface Player {
  guildId: string;
  status: 'idle' | 'loading' | 'playing' | 'paused';
  track: Track | null;
  addedBy: string | null;
  addedByName: string | null;
  positionMs: number;
  at: number;
  durationMs: number | null;
  error: string | null;
  repeat: 'off' | 'track' | 'queue';
  progress: number | null;
  version: number;
  /** What the player did by itself ("Title: taken out of the looping queue"), kept until a person changes it. */
  notice: string | null;
  /** Whether the loading track waits for its turn among the fetches of every server. */
  waiting: boolean;
  /** Whether the player stops when this track ends. */
  stopAfter: boolean;
  autoplay: 'off' | 'history' | 'related';
}
/** A skip's answer: the player after it, and how the vote stands when it was a vote the track did not go by. */
export interface SkipAnswer extends Player {
  votes: { votes: number; needed: number } | null;
}
/** The voice channel's sound: its volume in percent and its preset (sent live; browsers apply the preset). */
export interface Sound {
  volume: number;
  preset: SoundPreset;
}
/** How the votes to skip the current track stand (sent live). */
export interface Votes {
  on: boolean;
  votes: number;
  needed: number;
  /** Whether this login's person has a vote that counts in it (their Skip says "voted"). */
  voted: boolean;
}
export interface AddResult {
  items: QueueItem[];
  skippedTooLong: number;
  skippedFull: number;
  skippedLimit: number;
  skippedNotFound: number;
  /** The first item began playing at once: it is the playing track, out of the queue. */
  started: boolean;
}
export interface HistoryEntry {
  id: number;
  track: Track;
  addedBy: string | null;
  addedByName: string | null;
  playedAt: number;
  playedMs: number;
}
export interface Playlist {
  id: number;
  name: string;
  size: number;
}
export interface Voice {
  current: { channelId: string; name: string } | null;
  channels: { id: string; name: string; people: number }[];
}
export interface Listener {
  id: string | null;
  name: string;
  avatar: string | null;
  /** A guest of a listening link, and a friend the host let in: named in the panel's words. */
  guest?: boolean;
  friend?: boolean;
}
export interface Listeners {
  people: Listener[];
  count: number;
}
export interface Stats {
  span: number;
  from: string;
  plays: number;
  playedMs: number;
  tracks: number;
  people: number;
  days: { day: string; plays: number; playedMs: number }[];
  hours: number[];
  topTracks: { track: Track; plays: number; playedMs: number }[];
  topPeople: { userId: string | null; name: string | null; avatar: string | null; plays: number; playedMs: number }[];
}
export interface Wrapped {
  period: { kind: 'year' | 'month' | 'last-12-months'; key: string; from: string; to: string };
  plays: number;
  playedMs: number;
  tracks: number;
  people: number;
  days: number;
  topTracks: { track: Track; plays: number; playedMs: number }[];
  topPeople: { userId: string | null; name: string | null; avatar: string | null; plays: number; playedMs: number }[];
  weekdays: number[];
  hours: number[];
  longestDay: { day: string; plays: number; playedMs: number } | null;
  firstTrack: { track: Track; playedAt: number; addedBy: string | null; addedByName: string | null } | null;
  song: { track: Track; plays: number; playedMs: number; days: number } | null;
  keptFrom: string | null;
  years: string[];
  months: string[];
}
export interface Settings {
  djRoleId: string | null;
  roles: { id: string; name: string; color: number }[];
  /** The text channel where jukecord tells this server about trouble, or null for nowhere. */
  alertsChannelId: string | null;
  /** The text channels the bot may post in, to choose it from. */
  channels: { id: string; name: string }[];
  voteSkip: boolean;
  takeTurns: boolean;
  personLimit: number;
  stay: boolean;
  volume: number;
  sound: SoundPreset;
}
export interface Status {
  version: string;
  discord: boolean;
  /** Why the bot is not logged in, after a login that failed (jukecord runs browser-only meanwhile); null otherwise. */
  discordTrouble?: { kind: 'unreachable' | 'refused'; why: string | null } | null;
  mode: 'discord' | 'browser-only';
  uptimeMs: number;
  login: { discord: boolean };
  /** Whether lyrics are looked up here (JUKECORD_LYRICS). */
  lyrics: boolean;
}
export interface Guild {
  id: string;
  name: string;
  icon: string | null;
  mayControl: boolean;
  mayManage: boolean;
}
export interface Me {
  /** member: logged in through the host's identity provider (OIDC) or directory (LDAP). */
  kind: 'host' | 'user' | 'friend' | 'member' | 'guest';
  id: string | null;
  name: string;
  avatar: string | null;
  scope: 'read' | 'control' | 'admin';
  csrf: string | null;
  bot: { id: string; name: string; avatar: string | null } | null;
  /** A guest's server, and when its listening link stops working. */
  guest: { guildId: string; expiresAt: number } | null;
  /** For a member, and a Discord user who logged in through OIDC: where they logged in, and their groups' level. */
  member: { provider: 'oidc' | 'ldap'; level: 'admin' | 'control' | 'read' } | null;
}
/** Words in each language the panel speaks (the settings' labels and sentences come so from jukecord). */
export interface BothWords {
  en: string;
  ko: string;
}
/** A group of the host's settings page, and its parts (the ways of logging in). */
export interface SettingGroup {
  id: string;
  label: BothWords;
  parts?: { id: string; label: BothWords }[];
}
/** One of the host's settings as the page shows it: what it is, its value, where the value comes from. */
export interface HostSetting {
  name: string;
  group: string;
  part: string | null;
  kind: 'text' | 'secret' | 'url' | 'integer' | 'duration' | 'size' | 'boolean' | 'choice' | 'time' | 'list';
  label: BothWords;
  help: BothWords;
  default: string | null;
  defaultNote: BothWords | null;
  min: string | null;
  max: string | null;
  choices: string[] | null;
  separator: string | null;
  off: string | null;
  words: string[] | null;
  maxLength: number | null;
  applies: 'now' | 'restart';
  bootstrap: boolean;
  secret: boolean;
  roles: string[];
  value: string | null;
  set: boolean;
  shown: string | null;
  source: 'environment' | 'saved' | 'default';
  variable: string | null;
  editable: boolean;
  /** environment: a variable sets it; split: each service's environment does; start: where jukecord starts does. */
  locked: 'environment' | 'split' | 'start' | null;
  revision: number;
  pending: boolean;
  running: string | null;
  refused: string | null;
  /**
   * Whose value this is in a split: the answering edge's own (a setting each edge reads from its own environment), or
   * the core's; null in one process. Absent from a jukecord before 0.5.0.
   */
  service?: 'core' | 'edge' | null;
  /**
   * A value saved here that the environment's own hides (`source: 'environment'`): it applies again once the
   * environment no longer sets the setting, and putting the setting back (null) takes it away. Its `value` is null for
   * a secret; the whole is null where nothing is saved under the environment's value. Absent before 0.5.0.
   */
  savedUnder?: { value: string | null } | null;
}
/** A service of a split jukecord: the core or an edge. */
export interface ServiceInfo {
  role: 'core' | 'edge';
  name: string;
  version: string;
  startedAt: number | null;
  ready: boolean | null;
  seenAt: number | null;
}
/** The database move under way or done. */
export interface MoveState {
  phase: 'copying' | 'copied' | 'failed' | 'switching';
  where: string;
  kind: string | null;
  replace: boolean;
  startedAt: number;
  finishedAt: number | null;
  rows: number;
  total: number;
  table: string | null;
  ms: number | null;
  error: string | null;
}
/** A move's switch that did not finish (said at the next start). */
export interface MoveFailure {
  at: number;
  where: string;
  reason: string;
}
/** Every host setting, by group, and what waits for a restart. */
export interface HostSettingsView {
  groups: SettingGroup[];
  settings: HostSetting[];
  restart: { pending: string[]; supervisor: string; refusal: string | null };
  role: 'all' | 'core' | 'edge';
  strays: string[];
  move: { state: MoveState | null; lastFailure: MoveFailure | null };
  services: ServiceInfo[];
  authorities: Authorities;
  /** The edge that answered, by its run's name, whose own values the settings marked `edge` are; null in one process. */
  edge?: string | null;
  /** Where Docker Compose publishes jukecord on its machine (an address and a port); null where nothing publishes it. */
  published?: { address: string; port: number } | null;
  /**
   * How a database move is done by hand where nothing starts jukecord again: the jukecord command as its host types it
   * there, and the database in use as `db copy` takes it. Null where the page can move it.
   */
  byHand?: { command: string; database: string } | null;
  /** Where the data of the SQLite database in use was copied to be used, and when; null when it was not. */
  copiedTo?: { to: string; at: number } | null;
  /** Where the Discord login sends people back to (`<public address>/auth/callback`): its application must list it. */
  discordRedirect?: string;
  /** Where the identity provider sends people back to (`<public address>/auth/sso/callback`). */
  ssoRedirect?: string;
  /** The bot's ID, as its token says it; null without a token. */
  discordBot?: string | null;
}
/** One certificate of the host's authorities. */
export interface Certificate {
  subject: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  authority: boolean;
  fingerprint: string;
}
/** The host's certificate authorities: where they come from, and what their file holds. */
export interface Authorities {
  file: string | null;
  source: 'environment' | 'saved' | 'default';
  variable: string | null;
  locked: 'environment' | 'split' | 'start' | null;
  kept: boolean;
  certificates: Certificate[];
  problem: string | null;
  pending: boolean;
  inUse: number;
  revision: number;
}
/** A change's answer: what it changed (a secret's values never), and the settings after it. */
export interface SettingsChanged {
  changed: { name: string; from: string | null; to: string | null; applies: 'now' | 'restart' }[];
  view: HostSettingsView;
}
/** A database's address tried. */
export interface DatabaseTest {
  ok: boolean;
  where: string;
  kind: string | null;
  server: string | null;
  roundTripMs: number | null;
  schema: number | null;
  latest: number;
  rows: number | null;
  inUse: boolean;
  newFile: boolean;
  problem: string | null;
}
/** An address for the shared cache or the bus tried. */
export interface ServerTest {
  ok: boolean;
  where: string;
  server: string | null;
  roundTripMs: number | null;
  problem: string | null;
}
/** A way of logging in tested, check by check. */
export interface LoginTest {
  ok: boolean;
  checks: { name: string; status: 'ok' | 'warn' | 'fail'; detail: string }[];
}
/** A bot's token tried at Discord, check by check, and the bot it is (null: not taken, or Discord not reached). */
export interface BotTest extends LoginTest {
  bot: { id: string; name: string } | null;
}
/** The ways of logging in that are set up here, with the words the host chose for their keys. */
export interface AuthMethods {
  discord: boolean;
  sso: { label: string | null } | null;
  directory: { label: string | null } | null;
}
export interface Token {
  id: number;
  name: string;
  scope: 'read' | 'control' | 'admin';
  createdAt: number;
  usedAt: number | null;
}
/** A panel login as the host sees it: whose it is, how it came in, and when it was last used. */
export interface Session {
  id: string;
  way: 'link' | 'discord' | 'oidc' | 'ldap';
  kind: 'host' | 'user' | 'friend' | 'member';
  userId: string | null;
  name: string | null;
  scope: 'read' | 'control' | 'admin';
  createdAt: number;
  seenAt: number;
  expiresAt: number;
  current: boolean;
  /** Its way of logging in (SSO, the directory) is not set up now: it lets nobody in until it is again. */
  wayOff: boolean;
}
/** A listening link as it is listed (its code was shown once, when it was made). */
export interface ListenLink {
  id: number;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: number;
  expiresAt: number;
  guests: number;
  maxGuests: number;
}
/** The lyrics of the track playing: timed lines (kind synced) and the words without timings. */
export interface Lyrics {
  trackId: number;
  kind: 'synced' | 'plain' | 'instrumental' | 'none';
  lines: { atMs: number; text: string }[];
  text: string | null;
  source: { name: string; url: string } | null;
}
export interface LogRecord {
  time: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  component: string;
  msg: string;
  fields: Record<string, unknown>;
}
/** A track a search found, not added yet: its address adds it. */
export interface SearchResult {
  url: string;
  title: string;
  uploader: string | null;
  durationMs: number | null;
  thumbnail: string | null;
}
export interface Found {
  query: string;
  results: SearchResult[];
}
/** A track this login liked, with when. */
export interface Liked {
  track: Track;
  likedAt: number;
}
/** A saved playlist as a file. */
export interface PlaylistFile {
  name: string;
  format: 'text' | 'm3u' | 'json';
  filename: string;
  content: string;
}
/** What an import made; `cut` of those left out were past the most a playlist holds (`most`). */
export interface Imported {
  playlist: Playlist;
  tracks: number;
  leftOut: number;
  cut: number;
  most: number;
}

const g = (guild: string) => `/guilds/${encodeURIComponent(guild)}`;

/** The panel's actions, by name; each says which shared action it is (see PANEL_ACTIONS). */
export const api = {
  add: (guild: string, input: string, at: 'end' | 'next' = 'end') =>
    request<AddResult>('POST', `${g(guild)}/queue`, { input, at }, undefined, limitOf('add')),
  'play-now': (guild: string, input: string) =>
    request<AddResult>('POST', `${g(guild)}/player/play`, { input }, undefined, limitOf('play-now')),
  // The track it is for, when known: a press that arrives after that track has gone skips nothing more.
  skip: (guild: string, track?: number) =>
    request<SkipAnswer>('POST', `${g(guild)}/player/skip${track === undefined ? '' : `?track=${track}`}`),
  'remove-current': (guild: string) => request<Player>('POST', `${g(guild)}/player/drop`),
  pause: (guild: string) => request<Player>('POST', `${g(guild)}/player/pause`),
  resume: (guild: string) => request<Player>('POST', `${g(guild)}/player/resume`),
  seek: (guild: string, positionMs: number) => request<Player>('POST', `${g(guild)}/player/seek`, { positionMs }),
  repeat: (guild: string, mode: Player['repeat']) => request<Player>('PUT', `${g(guild)}/player/repeat`, { mode }),
  stop: (guild: string) => request<Player>('POST', `${g(guild)}/player/stop`),
  'now-playing': (guild: string) => request<Player>('GET', `${g(guild)}/player`),
  queue: (guild: string) => request<Queue>('GET', `${g(guild)}/queue`),
  remove: (guild: string, item: number) => request<unknown>('DELETE', `${g(guild)}/queue/${item}`),
  move: (guild: string, item: number, index: number) =>
    request<unknown>('POST', `${g(guild)}/queue/${item}/move`, { index }),
  jump: (guild: string, item: number) => request<Player>('POST', `${g(guild)}/queue/${item}/play`),
  shuffle: (guild: string) => request<unknown>('POST', `${g(guild)}/queue/shuffle`),
  dedupe: (guild: string) => request<{ removed: number }>('POST', `${g(guild)}/queue/dedupe`),
  clear: (guild: string) => request<{ removed: number }>('DELETE', `${g(guild)}/queue`),
  history: (guild: string, limit = 50) => request<HistoryEntry[]>('GET', `${g(guild)}/history?limit=${limit}`),
  playlists: (guild: string) => request<Playlist[]>('GET', `${g(guild)}/playlists`),
  'playlist-save': (guild: string, name: string) => request<Playlist>('POST', `${g(guild)}/playlists`, { name }),
  'playlist-load': (guild: string, name: string) =>
    request<AddResult>('POST', `${g(guild)}/playlists/${encodeURIComponent(name)}/load`, { at: 'end' }),
  'playlist-rename': (guild: string, name: string, next: string) =>
    request<Playlist>('PATCH', `${g(guild)}/playlists/${encodeURIComponent(name)}`, { name: next }),
  'playlist-delete': (guild: string, name: string) =>
    request<unknown>('DELETE', `${g(guild)}/playlists/${encodeURIComponent(name)}`),
  join: (guild: string, channelId: string) =>
    request<Voice>('PUT', `${g(guild)}/voice`, { channelId }, undefined, limitOf('join')),
  leave: (guild: string) => request<Voice>('DELETE', `${g(guild)}/voice`),
  'voice-channels': (guild: string) => request<Voice>('GET', `${g(guild)}/voice`),
  stats: (guild: string, days: number) =>
    request<Stats>(
      'GET',
      `${g(guild)}/stats?days=${days}&tz=${-new Date().getTimezoneOffset()}`,
      undefined,
      undefined,
      limitOf('stats'),
    ),
  settings: (guild: string) => request<Settings>('GET', `${g(guild)}/settings`),
  'dj-role': (guild: string, roleId: string | null) =>
    request<Settings>('PUT', `${g(guild)}/settings/dj-role`, { roleId }),
  status: () => request<Status>('GET', '/status'),
  me: () => request<Me>('GET', '/me'),
  guilds: () => request<Guild[]>('GET', '/guilds'),
  tokens: () => request<Token[]>('GET', '/tokens'),
  'token-create': (name: string, scope: Token['scope']) =>
    request<{ token: string; info: Token }>('POST', '/tokens', { name, scope }),
  'token-revoke': (id: number) => request<unknown>('DELETE', `/tokens/${id}`),
  sessions: () => request<Session[]>('GET', '/sessions'),
  'session-end': (id: string) => request<unknown>('DELETE', `/sessions/${id}`),
  // Every login but this browser's own, at once: how many ended.
  'sessions-end': () => request<{ ended: number }>('DELETE', '/sessions'),
  logs: (query: { level?: string; component?: string; before?: string; limit?: number }) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query))
      if (value !== undefined && value !== '') params.set(key, String(value));
    return request<LogRecord[]>('GET', `/logs?${params}`, undefined, undefined, limitOf('logs'));
  },
  // This browser's time zone, so the days and hours are the ones here; no time is this year.
  wrapped: (guild: string, period?: string) =>
    request<Wrapped>(
      'GET',
      `${g(guild)}/wrapped?${new URLSearchParams({ ...(period ? { period } : {}), tz: String(-new Date().getTimezoneOffset()) })}`,
      undefined,
      undefined,
      limitOf('wrapped'),
    ),
  'alerts-channel': (guild: string, channelId: string | null) =>
    request<Settings>('PUT', `${g(guild)}/settings/alerts-channel`, { channelId }),
  lyrics: (guild: string) => request<Lyrics>('GET', `${g(guild)}/lyrics`, undefined, undefined, limitOf('lyrics')),
  'stop-after': (guild: string, on: boolean) => request<Player>('PUT', `${g(guild)}/player/stop-after`, { on }),
  'listen-links': (guild: string) => request<ListenLink[]>('GET', `${g(guild)}/listen-links`),
  'listen-link-create': (guild: string, days: 1 | 7 | 30) =>
    request<{ url: string; link: ListenLink }>('POST', `${g(guild)}/listen-links`, { days }),
  'listen-link-revoke': (guild: string, id: number) => request<unknown>('DELETE', `${g(guild)}/listen-links/${id}`),
  'login-link': (scope: 'read' | 'control') =>
    request<{ url: string; expiresAt: number; scope: string }>('POST', `/login-links?scope=${scope}`),
  stay: (guild: string, on: boolean) => request<Settings>('PUT', `${g(guild)}/settings/stay`, { on }),
  'vote-skip': (guild: string, on: boolean) => request<Settings>('PUT', `${g(guild)}/settings/vote-skip`, { on }),
  'take-turns': (guild: string, on: boolean) => request<Settings>('PUT', `${g(guild)}/settings/take-turns`, { on }),
  'turns-now': (guild: string) => request<{ moved: number }>('POST', `${g(guild)}/queue/turns`),
  'person-limit': (guild: string, tracks: number) =>
    request<Settings>('PUT', `${g(guild)}/settings/person-limit`, { tracks }),
  volume: (guild: string, percent: number) => request<Sound>('PUT', `${g(guild)}/voice/volume`, { percent }),
  sound: (guild: string, preset: SoundPreset) => request<Sound>('PUT', `${g(guild)}/voice/sound`, { preset }),
  search: (guild: string, words: string, limit: number, signal?: AbortSignal) =>
    request<Found>(
      'GET',
      `${g(guild)}/search?${new URLSearchParams({ q: words, limit: String(limit) })}`,
      undefined,
      signal,
      limitOf('search'),
    ),
  likes: (guild: string) => request<Liked[]>('GET', `${g(guild)}/likes`),
  like: (guild: string, track: number) => request<Liked>('PUT', `${g(guild)}/likes/${track}`),
  unlike: (guild: string, track: number) => request<unknown>('DELETE', `${g(guild)}/likes/${track}`),
  'likes-add': (guild: string, at: 'end' | 'next' = 'end') =>
    request<AddResult>('POST', `${g(guild)}/likes/queue`, { at }),
  autoplay: (guild: string, mode: Player['autoplay']) =>
    request<Player>('PUT', `${g(guild)}/player/autoplay`, { mode }),
  'playlist-export': (guild: string, name: string, format: PlaylistFile['format']) =>
    request<PlaylistFile>('GET', `${g(guild)}/playlists/${encodeURIComponent(name)}/export?format=${format}`),
  'playlist-import': (guild: string, name: string, content: string) =>
    request<Imported>('POST', `${g(guild)}/playlists/import`, { name, content }, undefined, limitOf('playlist-import')),
  'host-settings': () => request<HostSettingsView>('GET', '/settings'),
  'host-settings-change': (values: Record<string, string | null>, revisions: Record<string, number>) =>
    request<SettingsChanged>('PATCH', '/settings', { values, revisions }),
  // Each test of an address may take the authorities the page has not saved yet (`ca`, a PEM).
  // The database's password apart from its address, when it is given so (it goes into the address on the server).
  'settings-test-database': (url: string, ca?: string, password?: string) =>
    request<DatabaseTest>(
      'POST',
      '/settings/test-database',
      { url, ...(ca ? { ca } : {}), ...(password ? { password } : {}) },
      undefined,
      limitOf('settings-test-database'),
    ),
  'settings-test-cache': (url: string, ca?: string) =>
    request<ServerTest>(
      'POST',
      '/settings/test-cache',
      { url, ...(ca ? { ca } : {}) },
      undefined,
      limitOf('settings-test-cache'),
    ),
  'settings-test-bus': (url: string, ca?: string) =>
    request<ServerTest>(
      'POST',
      '/settings/test-bus',
      { url, ...(ca ? { ca } : {}) },
      undefined,
      limitOf('settings-test-bus'),
    ),
  // A token typed and not saved yet, or (none) the one the settings hold.
  'settings-test-bot': (token?: string) =>
    request<BotTest>('POST', '/settings/test-bot', token ? { token } : {}, undefined, limitOf('settings-test-bot')),
  'auth-test-discord': (settings: Record<string, string>) =>
    request<LoginTest>('POST', '/auth/test-discord', { settings }, undefined, limitOf('auth-test-discord')),
  'auth-test-oidc': (settings: Record<string, string>, ca?: string) =>
    request<LoginTest>(
      'POST',
      '/auth/test-oidc',
      { settings, ...(ca ? { ca } : {}) },
      undefined,
      limitOf('auth-test-oidc'),
    ),
  'auth-test-ldap': (settings: Record<string, string>, username?: string, ca?: string) =>
    request<LoginTest>(
      'POST',
      '/auth/test-ldap',
      { settings, ...(username ? { username } : {}), ...(ca ? { ca } : {}) },
      undefined,
      limitOf('auth-test-ldap'),
    ),
  'database-move': (url: string, replace: boolean, password?: string) =>
    request<MoveState>(
      'POST',
      '/settings/database-move',
      { url, replace, ...(password ? { password } : {}) },
      undefined,
      limitOf('database-move'),
    ),
  'database-move-status': () =>
    request<{ state: MoveState | null; lastFailure: MoveFailure | null }>('GET', '/settings/database-move'),
  'database-move-switch': () =>
    request<{ supervisor: string; restarts: boolean }>('POST', '/settings/database-move/switch'),
  // `stopped`: whether a move was under way to stop (false: it had ended meanwhile). Absent before 0.5.0.
  'database-move-cancel': () => request<{ ok: boolean; stopped?: boolean }>('DELETE', '/settings/database-move'),
  restart: () => request<{ supervisor: string; restarts: boolean }>('POST', '/restart'),
  'settings-authorities-import': (pem: string) =>
    request<SettingsChanged>(
      'PUT',
      '/settings/authorities',
      { pem },
      undefined,
      limitOf('settings-authorities-import'),
    ),
  'settings-authorities-remove': () => request<SettingsChanged>('DELETE', '/settings/authorities'),
} satisfies Record<PanelAction, (...args: never[]) => Promise<unknown>>;

/**
 * Ends the login (the cookie goes). Returns where to go next: the identity provider's logout, for a login through
 * SSO when the provider offers one (it sends the browser back to the login page), or null for the login page.
 */
export async function logOut(): Promise<string | null> {
  // From here the live connection's close (4401) and any request's 401 are this logout's own, not a login that ended:
  // jukecord closes the connection before it answers, and the login page said "Your login has ended" to a log out.
  leaving = true;
  let response: Response;
  try {
    response = await fetch('/auth/logout', {
      method: 'POST',
      headers: csrf ? { 'x-jukecord-csrf': csrf } : {},
      credentials: 'same-origin',
    });
  } catch (error) {
    // Not sent: still logged in, so a later 401 is a login that ended again.
    leaving = false;
    throw error;
  }
  // Done is 204, or 200 with where to go next. (204 was taken for a refusal, and the login page the person asked for
  // told them that their login had ended.)
  if (!response.ok) {
    // Refused: still logged in.
    leaving = false;
    return null;
  }
  const answer = (await response.json().catch(() => null)) as { next?: unknown } | null;
  // Only an address of the web: anything else in the answer is not followed.
  return typeof answer?.next === 'string' && /^https?:\/\//.test(answer.next) ? answer.next : null;
}

/** The ways of logging in that are set up here (the login page's keys). */
export async function authMethods(): Promise<AuthMethods> {
  return request<AuthMethods>('GET', '/auth/methods');
}

/**
 * Logs in with a directory account: where to go once in, or ApiError with the code of the refusal (wrong-password,
 * no-group, too-many, directory-down, ambiguous, invalid).
 */
export async function directoryLogin(username: string, password: string, next: string): Promise<string> {
  const response = await fetch('/auth/directory', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ username, password, next }),
  });
  const json = (await response.json().catch(() => null)) as {
    next?: unknown;
    error?: { code?: string; message?: string };
  } | null;
  if (response.ok) return typeof json?.next === 'string' ? json.next : '/';
  // A try held back (too many failed logins) carries when the form may be sent again.
  throw new ApiError(
    json?.error?.code ?? String(response.status),
    json?.error?.message ?? '',
    response.status,
    [],
    retryAfterOf(response),
  );
}

/**
 * The address of a track's cover, which jukecord serves from its own cache (the browser never asks the image hosts,
 * and a canvas may draw it), or null when the site gave the track no picture.
 */
export function coverUrl(guild: string, track: Track): string | null {
  return track.thumbnail ? `/api/v1${g(guild)}/tracks/${track.id}/cover` : null;
}

/**
 * The address of a search result's picture, which jukecord serves as it serves a track's cover (the browser never asks
 * the image host), or null when the site gave the result no picture.
 */
export function searchCoverUrl(guild: string, result: SearchResult): string | null {
  return result.thumbnail ? `/api/v1${g(guild)}/search/cover?${new URLSearchParams({ url: result.url })}` : null;
}

/**
 * Comes in as a guest with a listening link's code (from the address's "#", which never reaches a server): the cookie
 * comes back with the answer. Throws ApiError with jukecord's reason when it does not work.
 */
export function joinListen(code: string): Promise<void> {
  return sendCode('/auth/listen', code);
}

/** Logs in with a one-time login link's code; the rest as with a listening link's. */
export function useLoginLink(code: string): Promise<void> {
  return sendCode('/auth/link', code);
}

async function sendCode(path: string, code: string): Promise<void> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ code }),
  });
  if (response.ok) return;
  const json = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  // Too many tries at links from here (429) carries when to try again, which the login page says.
  throw new ApiError(
    json?.error?.code ?? String(response.status),
    json?.error?.message ?? '',
    response.status,
    [],
    retryAfterOf(response),
  );
}

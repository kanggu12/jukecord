/**
 * The self-check behind `jukecord doctor`: every part jukecord needs, each with a plain verdict and the fact behind it.
 *
 * "fail" means something does not work now (no ffmpeg with Opus, a database that does not answer or does not pass
 * SQLite's check, a bot that cannot reach Discord, a yt-dlp too old for YouTube). "warn" means it works but will not for
 * long (the disk nearly full, a yt-dlp of the host's own older than the newest release, which YouTube's changes break
 * sooner or later). Everything else is "ok" with what was seen.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthSettings } from '../auth/settings.ts';
import { type Config, describeConfig, timeOfDay } from '../config.ts';
import { troubleWords } from '../discord/trouble.ts';
import type { MediaCache } from '../media/cache.ts';
import type { PublicFetch } from '../media/fetch.ts';
import type { Ffmpeg } from '../media/ffmpeg.ts';
import { type ProxyRules, shownProxy, tunnel } from '../media/proxy.ts';
import { tooOldForYouTube, type YtDlp } from '../media/ytdlp.ts';
import { LATEST_SCHEMA, type Store } from '../store/store.ts';
import { clockZone, timeZoneProblem } from '../time-zone.ts';
import { formatSize } from '../util/units.ts';
import type { Directory } from './actions.ts';
import { listBackups } from './backups.ts';

export interface Check {
  readonly name: string;
  readonly status: 'ok' | 'warn' | 'fail';
  readonly detail: string;
  /** In a split jukecord, whose part it is: the core's, or the edge's that answered; absent in one process. */
  readonly service?: 'core' | 'edge';
}

export interface DoctorReport {
  /** False when any check failed. */
  readonly ok: boolean;
  readonly checks: Check[];
  /**
   * The settings in effect, secrets shown only as set or not set: in a split, the core's, with the answering edge's
   * logins in place of the core's (logins happen at the edges).
   */
  readonly settings: Record<string, string>;
  /**
   * In a split, the edge that answered and its own settings in effect (where it listens, its data folder, its role and
   * the core's address, its logins ...), which its environment says; the core's are in `settings`.
   */
  readonly edge?: { readonly name: string; readonly settings: Record<string, string> };
}

export interface DoctorOptions {
  readonly config: Config;
  readonly store: Store;
  readonly cache: MediaCache;
  readonly ytdlp: YtDlp;
  readonly ffmpeg: Ffmpeg;
  readonly discordReady: () => boolean;
  readonly directory: () => Directory | null;
  /** Whether logging in with Discord is set up. */
  readonly discordLogin: boolean;
  /** The newest yt-dlp release, or null when it cannot be found out (offline). Tests pass a fixed answer. */
  readonly latestYtDlp?: () => Promise<string | null>;
  /** The daily backup's last failure since it last worked (see BackupSchedule); null or absent when none. */
  readonly backupFailure?: () => { at: number; reason: string } | null;
  /** The proxy the environment names (proxy.ts), tried when it names one for https; none when absent. */
  readonly proxies?: ProxyRules;
  /** How long the proxy may take to carry a connection (five seconds; tests shorten it). */
  readonly proxyMs?: number;
  /** The environment (its TZ), this process's by default. */
  readonly env?: NodeJS.ProcessEnv;
  /** This process's clock's offsets from UTC in January and July (time-zone.ts; tests give their own). */
  readonly offsets?: readonly [number, number];
}

// Where the proxy is asked to carry a connection to: YouTube's, the site yt-dlp reaches most (no byte is sent there).
const PROXY_PROBE = { host: 'www.youtube.com', port: 443 } as const;

// Below this much free space the cache cannot take new tracks for long.
const LOW_DISK = 1024 ** 3;

// A database server further than this (one statement there and back) makes every change wait that long several times
// over: it works, but slowly.
const SLOW_DATABASE_MS = 100;

/**
 * Asks GitHub for the newest yt-dlp release tag; null when offline or rate-limited. With `get`, through jukecord's
 * own requests (main.ts gives its public fetch, which goes through the environment's proxy); Node's fetch otherwise.
 */
export async function latestYtDlpRelease(get?: PublicFetch): Promise<string | null> {
  const address = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';
  // GitHub asks every client to name itself; the program's name is enough.
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'jukecord' };
  try {
    let text: string;
    if (get) {
      const answer = await get(address, { headers, timeoutMs: 5_000 });
      if (answer.status !== 200) return null;
      text = answer.text;
    } else {
      const response = await fetch(address, { headers, signal: AbortSignal.timeout(5_000) });
      if (!response.ok) return null;
      text = await response.text();
    }
    const body = JSON.parse(text) as { tag_name?: unknown };
    return typeof body.tag_name === 'string' ? body.tag_name : null;
  } catch {
    return null;
  }
}

/**
 * Whether the yt-dlp jukecord runs is the one it brings: the image's (/opt/yt-dlp) or the release folder's (lib/yt-dlp
 * beside the app), which change with jukecord's own updates.
 */
export function ownYtDlp(binary: string): boolean {
  const normal = binary.replace(/\\/g, '/');
  return normal.startsWith('/opt/yt-dlp/') || /\/lib\/yt-dlp\/[^/]+$/.test(normal);
}

// yt-dlp versions are dates ("2026.10.26", sometimes with a fourth part); compared part by part as numbers.
function newer(a: string, b: string): boolean {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let index = 0; index < Math.max(pa.length, pb.length); index += 1) {
    const x = pa[index] ?? 0;
    const y = pb[index] ?? 0;
    if (Number.isNaN(x) || Number.isNaN(y)) return false;
    if (x !== y) return x > y;
  }
  return false;
}

/**
 * What the doctor says of an SSO login's link to a Discord user (JUKECORD_OIDC_DISCORD_CLAIM), where the logins are:
 * the claim links nobody without Discord login, and with it a person is linked once they have logged in with Discord
 * as the user it names. The claim must be an attribute people cannot change themselves, or anyone could name anyone.
 * Null when no claim is set.
 */
export function discordLinkCheck(auth: AuthSettings, discordLogin: boolean): Check | null {
  const claim = auth.oidc?.discordClaim ?? null;
  if (claim === null) return null;
  if (!discordLogin)
    return {
      name: 'sso discord link',
      status: 'warn',
      detail: `JUKECORD_OIDC_DISCORD_CLAIM (${claim}) links nobody: Discord login is off (JUKECORD_DISCORD_CLIENT_SECRET)`,
    };
  return {
    name: 'sso discord link',
    status: 'ok',
    detail: `an SSO login is the Discord user its ${claim} claim names once that person logs in with Discord as them; ${claim} must be an attribute people cannot change on their own account`,
  };
}

/**
 * The check of a data folder: a real write (not a permission bit: a read-only mount or a full disk shows here), and the
 * room left on its disk. Shared by an edge of a split, whose own folder is often a small one of its own.
 */
export function dataDirectoryCheck(dataDir: string): Omit<Check, 'name'> {
  const probe = path.join(dataDir, `.doctor-${randomUUID()}`);
  fs.writeFileSync(probe, 'jukecord');
  fs.rmSync(probe);
  const disk = fs.statfsSync(dataDir);
  const free = disk.bavail * disk.bsize;
  return {
    status: free < LOW_DISK ? 'warn' : 'ok',
    detail: `${dataDir}, ${formatSize(free)} free`,
  };
}

/**
 * The check of the database as this process reaches it: a statement there and back, the schema it is at, and (SQLite)
 * whether its file passes SQLite's quick check. Shared by an edge of a split, which reaches it on its own.
 */
export async function databaseCheck(store: Store): Promise<Omit<Check, 'name'>> {
  // A statement there and back, and the schema the database is at: the same for every kind of database.
  const health = await store.health();
  if (!health.ok) return { status: 'fail', detail: `${health.server} does not answer: ${health.error}` };
  // Another jukecord (a newer one beside this one, on a shared database) moved the schema on while this one ran.
  if (health.schema !== LATEST_SCHEMA) {
    return {
      status: 'fail',
      detail: `the database is at schema ${health.schema}, this jukecord at ${LATEST_SCHEMA} (run the jukecord that wrote it)`,
    };
  }
  if (store.backend !== 'sqlite') {
    // A server checks its own files; what it says of its size, and how far it is.
    const bytes = await store.size();
    const slow = (health.roundTripMs ?? 0) > SLOW_DATABASE_MS;
    return {
      status: slow ? 'warn' : 'ok',
      detail: `${health.server}, schema ${health.schema}${bytes === null ? '' : `, ${formatSize(bytes)}`}, ${health.roundTripMs} ms there and back${slow ? ' (far: every change waits that long a few times)' : ''}`,
    };
  }
  const answer = await store.quickCheck();
  // The file on this machine, if the database is one (not an in-memory one, the tests').
  const file = store.file;
  const onDisk = file !== null && file !== ':memory:';
  const bytes = onDisk ? fs.statSync(file).size : 0;
  // What its write-ahead log holds that the file does not yet: on disk too, and folded in now and then.
  let log = 0;
  try {
    if (onDisk) log = fs.statSync(`${file}-wal`).size;
  } catch {
    // No log file at the moment.
  }
  const healthy = answer === 'ok';
  return {
    status: healthy ? 'ok' : 'fail',
    detail: healthy
      ? `schema ${health.schema}, ${formatSize(bytes)}${log > 0 ? `, and ${formatSize(log)} in its write-ahead log` : ''}`
      : `SQLite found damage: ${answer ?? 'no answer'} (restore a backup)`,
  };
}

// What an edge of a split shows of its own settings (see edgeSettings): what it reads from its own environment and
// uses itself. The music's (the cache, yt-dlp, the queue's limit ...) are the core's, in the core's settings.
const EDGE_SETTINGS = [
  'data directory',
  'database',
  'database connections',
  'listen',
  'public address',
  'trust proxy headers',
  'discord application',
  'discord oauth secret',
  'log level',
  'log format',
  'log rotation',
  'live connections limit',
  'metrics token',
  'certificate authorities',
  'role',
  'bus',
  'shared cache',
  'key prefix',
  'core address',
  'internal secret',
];

/** An edge's own settings in effect, as doctor shows them beside the core's (secrets only as set or not set). */
export function edgeSettings(config: Config): Record<string, string> {
  const all = describeConfig(config);
  return Object.fromEntries(EDGE_SETTINGS.filter((key) => key in all).map((key) => [key, all[key] ?? '']));
}

/** Runs every check; never throws (a check that cannot run is a failed check). */
export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
  const checks: Check[] = [];
  // Each check runs on its own, so one broken part does not hide the state of the others.
  const check = async (name: string, run: () => Promise<Omit<Check, 'name'>> | Omit<Check, 'name'>) => {
    try {
      checks.push({ name, ...(await run()) });
    } catch (error) {
      checks.push({ name, status: 'fail', detail: error instanceof Error ? error.message : String(error) });
    }
  };
  const { config } = options;

  await check('data directory', () => dataDirectoryCheck(config.dataDir));

  await check('database', () => databaseCheck(options.store));

  await check('ffmpeg', async () => {
    const about = await options.ffmpeg.about();
    const missing = [about.opus ? null : 'libopus', about.mp3 ? null : 'libmp3lame'].filter(Boolean);
    return {
      status: missing.length > 0 ? 'fail' : 'ok',
      detail: missing.length > 0 ? `${about.version} has no ${missing.join(' or ')}` : about.version,
    };
  });

  await check('yt-dlp', async () => {
    const installed = await options.ytdlp.version();
    // Older than YouTube needs (a distribution's package, from source): it plays the other sites, and says so.
    const old = tooOldForYouTube(installed);
    if (old) return { status: 'fail', detail: old.replace(`yt-dlp ${installed.trim()}`, installed.trim()) };
    // jukecord's own (the image's, the release's folder's) changes with jukecord, which the host does not do by hand:
    // a newer release out is nothing to act on here.
    if (ownYtDlp(config.media.ytdlp)) return { status: 'ok', detail: `${installed}, jukecord's own` };
    const latest = await (options.latestYtDlp ?? latestYtDlpRelease)();
    if (latest && newer(latest, installed)) {
      return {
        status: 'warn',
        detail: `${installed}; ${latest} is out: update it the way it was installed (yt-dlp -U for yt-dlp's own program, pipx upgrade yt-dlp, the system's package)`,
      };
    }
    return {
      status: 'ok',
      detail: latest ? `${installed} (the newest)` : `${installed} (could not check for a newer one)`,
    };
  });

  // The proxy the environment names for https, which every fetch of yt-dlp goes through: asked to carry a connection,
  // with a short limit. One that does not answer was found by nothing here, while every track took a minute to fail as
  // too long to get.
  const proxy = options.proxies?.forTarget('https:', PROXY_PROBE.host, PROXY_PROBE.port) ?? null;
  if (proxy) {
    await check('proxy', async () => {
      const limit = options.proxyMs ?? 5_000;
      try {
        // Its tunnel taken and closed at once: the proxy answered, and carries connections out.
        const socket = await tunnel(proxy, PROXY_PROBE.host, PROXY_PROBE.port, { timeoutMs: limit });
        socket.destroy();
        return { status: 'ok', detail: `${shownProxy(proxy)} carries connections (HTTPS_PROXY)` };
      } catch (error) {
        // Its own words ("did not answer (it did not answer in time)", "answered 407 ..."), and what goes through it.
        const said = error instanceof Error ? error.message : String(error);
        return { status: 'fail', detail: `${said}; every fetch of yt-dlp goes through it: check HTTPS_PROXY` };
      }
    });
  }

  await check('media cache', () => {
    const tracks = options.cache.count();
    return {
      status: 'ok',
      detail: `${tracks} track${tracks === 1 ? '' : 's'}, ${formatSize(options.cache.size())} of ${formatSize(config.media.cacheMaxBytes)}`,
    };
  });

  await check('discord', () => {
    if (!config.discord.token) return { status: 'ok', detail: 'no bot token: browser-only mode' };
    // Not connected: why, in Discord's terms, after a login that failed (jukecord runs browser-only meanwhile).
    const trouble = options.directory()?.trouble?.() ?? null;
    if (!options.discordReady())
      return {
        status: 'fail',
        detail: trouble
          ? `${troubleWords(trouble)}; the panel and the API run browser-only meanwhile`
          : 'the bot is not connected to Discord',
      };
    const servers = options.directory()?.guilds().length ?? 0;
    return { status: 'ok', detail: `connected, in ${servers} server${servers === 1 ? '' : 's'}` };
  });

  await check('panel login', () => ({
    status: 'ok',
    detail: options.discordLogin
      ? 'with Discord, and login links from the host'
      : 'login links from the host only (Discord login needs JUKECORD_DISCORD_CLIENT_SECRET)',
  }));
  // An SSO login's link to a Discord user, when a claim is set (a split's edges say it themselves: logins are theirs).
  const link = discordLinkCheck(config.auth, options.discordLogin);
  if (link) checks.push(link);

  await check('backups', () => {
    const backups = listBackups(path.join(config.dataDir, 'backups'));
    // The time of day in the zone the clock keeps (it said "daily at 04:30" of a clock on UTC, a TZ not taken).
    const schedule = config.backups.at
      ? `daily at ${timeOfDay(config.backups.at)} ${clockZone(options.env, options.offsets)}, keeping ${config.backups.keep}`
      : 'no daily backup (JUKECORD_BACKUP_AT)';
    const newest = backups[0];
    // The daily backup failed after the newest one there is (or before any was made): the data has no fresh copy, said
    // with the reason, as the log and the alerts channels said it. A backup made since (by hand) settles it.
    const failure = options.backupFailure?.() ?? null;
    if (failure && (!newest || failure.at > newest.at)) {
      const kept = newest
        ? `the newest ${ago(Math.max(0, Date.now() - newest.at))} (${formatSize(newest.bytes)}), ${backups.length} kept`
        : 'none made yet';
      return {
        status: 'warn',
        detail: `the scheduled backup failed ${ago(Math.max(0, Date.now() - failure.at))}: ${failure.reason}; ${kept}; ${schedule}`,
      };
    }
    if (!newest) return { status: 'ok', detail: `none yet; ${schedule}` };
    const age = Math.max(0, Date.now() - newest.at);
    // A daily backup that has not run for two days did not run when it should have.
    const late = config.backups.at !== null && age > 2 * 86_400_000;
    return {
      status: late ? 'warn' : 'ok',
      detail: `the newest ${ago(age)} (${formatSize(newest.bytes)}), ${backups.length} kept; ${schedule}`,
    };
  });

  // A TZ the clock does not take: the time is UTC, said with the zone to write (time-zone.ts).
  const zone = timeZoneProblem((options.env ?? process.env).TZ, options.offsets);
  if (zone) checks.push({ name: 'time zone', status: 'warn', detail: zone });

  return { ok: checks.every((entry) => entry.status !== 'fail'), checks, settings: describeConfig(config) };
}

// How long ago, as people say it: "12 min ago", "3 h ago", "2 days ago".
function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

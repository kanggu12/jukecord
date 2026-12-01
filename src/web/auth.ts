/**
 * Logins: panel sessions (a cookie), API tokens (a bearer header), the host token, one-time login links, and logging
 * in with Discord (OAuth2).
 *
 * Every secret jukecord hands out is 32 random bytes. Only their SHA-256 hashes are stored, so a copy of the
 * database or a backup logs nobody in. The host token is the exception that proves the rule: it lives in a file in
 * the data directory (mode 0600) because the CLI on the same machine reads it from there; whoever can read that file
 * can already read the database.
 *
 * A session cookie alone never changes anything: every change must also carry the session's CSRF token in a header,
 * which another site cannot read or send. Tokens are sent as a header by programs, which are not exposed to that.
 *
 * What a login needs only for a moment lives on the cache port (src/cache/cache.ts), not in this process: the login
 * links not used yet and the failed logins of an address. With several processes serving browsers, a link made by one
 * works on another and a guess spread over them is counted once; in one process the memory cache keeps them as the
 * maps here did. Sessions and tokens stay rows of the database.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hostLike, type MemberPrincipal, type Principal, type Provider } from '../app/access.ts';
import { directoryName, type LdapLogin } from '../auth/ldap.ts';
import type { OidcLogin } from '../auth/oidc.ts';
import type { MemberLevel } from '../auth/settings.ts';
import type { Cache } from '../cache/cache.ts';
import { discordUserId } from '../core/types.ts';
import type { Logger } from '../log.ts';
import { type Counter, type Metrics, NO_METRICS } from '../metrics/registry.ts';
import type { Person, SessionRow, Store, TokenRow, TokenScope } from '../store/store.ts';

/** Who is calling and how. */
export interface Caller {
  readonly principal: Principal;
  /** What the call may do: a session and the host token may do everything their login may; a token, its scope. */
  readonly scope: TokenScope;
  readonly via: 'session' | 'token';
  /** The hash of the session cookie's secret, for logging out; null for tokens. */
  readonly sessionHash: string | null;
  /** The session's CSRF token; null for tokens (which do not need one). */
  readonly csrf: string | null;
  /** The API token's row ID; null for sessions and the host token. */
  readonly tokenId: number | null;
}

/**
 * Whether a caller is the host itself: the host token in the data folder (a token with no row) or a browser the host
 * logged in with a link. Those are the machine's own, held to no rate, no busy refusal and no cap of live connections
 * but the total. A token the host made for something else (a dashboard, a friend's script) is the host's in what it
 * may do, but a login of its own for every limit, whatever its scope: one leaked or looping was held to nothing.
 */
export function hostItself(caller: Caller): boolean {
  // No token row: the host token's file, or a session (a host's session never names a token).
  return caller.principal.kind === 'host' && (caller.tokenId ?? null) === null;
}

/** The session cookie's name, prefixed so it cannot clash with other programs on the same host name. */
export const SESSION_COOKIE = 'jukecord_session';
// The OAuth state cookie, alive only between leaving for Discord and coming back.
const STATE_COOKIE = 'jukecord_oauth';
/** The header the panel sends its CSRF token in. */
export const CSRF_HEADER = 'x-jukecord-csrf';
// A panel login lasts thirty days; logging out, or the host ending it, ends it sooner.
const SESSION_MS = 30 * 86_400_000;
// A login through the host's provider or directory lasts a working day: its level is what the groups said at the
// login, and a new login (cheap while the provider's own session lasts) reads them afresh.
export const MEMBER_SESSION_MS = 8 * 3_600_000;
// A login link must be used within ten minutes, and only once.
const LINK_MS = 10 * 60_000;
// The prefix of API tokens; the logger masks anything that looks like one.
const TOKEN_PREFIX = 'jkc_';
// What starts the session cookie of a guest (a listening link's): a dot is never in a member's secret (URL-safe
// base64), so the cookie alone says which table to look in.
const GUEST_PREFIX = 'g.';
// A guest's session is noted as seen at most once a minute, like a member's.
const SEEN_EVERY_MS = 60_000;
// How fast one address may start logins at the identity provider (see Auth.mayStartSso).
const SSO_STARTS = { perSecond: 1 / 6, burst: 10 };

/** What a listening link's code did for a browser: a guest's session, nothing (a login there already), or why not. */
export type ListenLinkUse =
  | { readonly kind: 'guest'; readonly cookie: string; readonly linkId: number; readonly guildId: string }
  | { readonly kind: 'already' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'full' };

/** A new secret: 32 random bytes in URL-safe base64, with an optional prefix that says what it is. */
export function newSecret(prefix = ''): string {
  return `${prefix}${randomBytes(32).toString('base64url')}`;
}

/** The SHA-256 of a secret in hex: what is stored and compared instead of the secret. */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

/** What a token that names no login is told: it was revoked, or is another jukecord's (it was told "log in first"). */
export const TOKEN_NOT_VALID = 'that token is not valid (revoked, or made for another jukecord)';
/** What a browser whose login cookie names no login any more is told (logged out elsewhere, ended, or timed out). */
export const LOGIN_ENDED = 'the login has ended; log in again';

/**
 * What a browser is told whose login came in by a way that is not set up here now (`way`: SSO, the directory): the
 * login is kept, and lets in again once the way is back. Short enough for a live connection's close (123 bytes).
 */
export function wayOffWords(way: string): string {
  return `the way this login came in by (${way}) is not set up here now: it lets in again once it is`;
}

/**
 * Who is calling (Auth.whoCalls): the caller, or null; and for a browser's login that is kept but lets nobody in, its
 * way of logging in not set up here now, that way in words (else null).
 */
export interface Identified {
  readonly caller: Caller | null;
  readonly wayOff: string | null;
}

// Nobody: no credential, or one that names no login.
const NOBODY: Identified = { caller: null, wayOff: null };

/**
 * What a request is told when it names no login that works (401), by what it carried, read as Auth.identify reads it:
 * a token, a browser's login, a guest's, or nothing at all. Only nothing at all is "log in first".
 */
export function notLoggedIn(headers: { authorization?: string | undefined; cookie?: string | undefined }): string {
  // A bearer header wins over a cookie, as it does when the login is read.
  if (/^Bearer\s+\S+$/i.test(headers.authorization ?? '')) return TOKEN_NOT_VALID;
  const secret = parseCookies(headers.cookie).get(SESSION_COOKIE);
  // A guest's cookie is its listening link's: the link has ended (or was revoked), and a new link lets it in again.
  if (secret) return secret.startsWith(GUEST_PREFIX) ? 'the listening link has ended' : LOGIN_ENDED;
  return 'log in first';
}

/** Reads a Cookie header into a map. Malformed parts are skipped; the last of two equal names wins. */
export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at <= 0) continue;
    const name = part.slice(0, at).trim();
    const raw = part.slice(at + 1).trim();
    try {
      cookies.set(name, decodeURIComponent(raw));
    } catch {
      // A value that is not valid percent-encoding is not one of ours.
    }
  }
  return cookies;
}

/** A Set-Cookie value. httpOnly (scripts cannot read it) and SameSite=Lax (other sites' forms do not carry it). */
export function cookie(name: string, value: string, options: { maxAgeSeconds: number; secure: boolean }): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`);
  // Secure only over HTTPS: on plain http://localhost a Secure cookie would never come back.
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

/**
 * Creates the host token file on the first start and returns its secret.
 *
 * The file is created exclusively with mode 0600, so a second process starting at the same moment cannot replace a
 * token the first one already handed out, and no other user on the machine can read it.
 */
export function ensureHostToken(dataDir: string): string {
  const file = path.join(dataDir, 'host-token');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.startsWith(TOKEN_PREFIX)) return existing;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const secret = newSecret(TOKEN_PREFIX);
  fs.mkdirSync(dataDir, { recursive: true });
  // "w" (not "wx"): a damaged file (no prefix) is replaced; the mode applies to a new file and is set again below.
  fs.writeFileSync(file, `${secret}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return secret;
}

/** Logging in with Discord: the application's ID and secret, and where Discord sends people back to. */
export interface OAuthConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  /** `<public address>/auth/callback`, which must also be listed in the application's OAuth2 redirects. */
  readonly redirectUri: string;
  /** Discord's API (changed only by tests). */
  readonly api?: string;
  /** Discord's authorisation page (changed only by tests). */
  readonly authorize?: string;
}

/**
 * The key failures are counted under: an IPv4 address as it is, an IPv6 address by its /56 (the block a home or a
 * server is usually given, so rotating through it does not reset the count; a /48 holds only 256 of them), an IPv4
 * address written as IPv6 as the IPv4 one. A request without an address (its socket already closed) counts as one.
 */
export function addressKey(address: string | undefined): string {
  const plain = (address ?? 'unknown').split('%')[0] ?? 'unknown';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(plain)?.[1];
  if (mapped) return mapped;
  if (!plain.includes(':')) return plain;
  // "::" stands for as many zero groups as are missing from eight.
  const [head = '', tail = ''] = plain.split('::');
  const compressed = plain.includes('::');
  const left = head ? head.split(':') : [];
  const right = compressed && tail ? tail.split(':') : [];
  const groups = compressed
    ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
    : plain.split(':');
  const [a, b, c, d] = groups.map((group) => Number.parseInt(group || '0', 16) || 0);
  // The first 56 bits: three groups and the high byte of the fourth.
  return `${[a, b, c, (d ?? 0) & 0xff00].map((group) => (group ?? 0).toString(16)).join(':')}::/56`;
}

/** The key an address's failed logins are counted under (see addressKey). */
export function addressFailures(address: string | undefined): string {
  return `address:${addressKey(address)}`;
}

/**
 * The key a name's failed logins at the directory form are counted under: the provider and the name as directories
 * compare names (src/auth/ldap.ts, directoryName), so "Alice", "ALICE" and a fullwidth "ａｌｉｃｅ" are one count.
 * At most its first 256 characters, the longest name the form takes: a key never grows with what is sent (a request
 * may carry 64 KiB), so names made up by the thousand cost the cache little each.
 */
export function nameFailures(provider: string, name: string): string {
  return `name:${provider}:${[...directoryName(name)].slice(0, 256).join('')}`;
}

/**
 * The key the failed logins of an account the directory found are counted under, by its lasting ID: every name that
 * finds it (its uid, its mail, a spelling the directory takes for it) counts as one.
 */
export function entryFailures(provider: string, subject: string): string {
  return `entry:${provider}:${createHash('sha256').update(subject).digest('hex').slice(0, 32)}`;
}

/**
 * Turns failed logins into a short ban, so a link, a token or a password cannot be guessed at speed: an address (and,
 * at the directory form, a name) that failed `limit` times is refused until `windowMs` after its first failure of
 * those. Counted on the cache, so every process serving browsers counts the same failures; the memory cache keeps at
 * most its capacity of keys, the ones used most recently, so a scan from many addresses costs a few evictions.
 *
 * The window starts at an address's first failure and closes by itself (the cache's counter): 0.3 counted the last ten
 * minutes instead. Either way an address gets at most twenty tries before it waits, and never waits longer than ten
 * minutes from its last refused try.
 */
export class LoginLimiter {
  private readonly cache: Cache;
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(cache: Cache, options: { limit?: number; windowMs?: number } = {}) {
    this.cache = cache;
    this.limit = options.limit ?? 20;
    this.windowMs = options.windowMs ?? 10 * 60_000;
  }

  /** Whether any of these keys has failed too often lately; nothing is counted. */
  async blocked(keys: readonly string[]): Promise<boolean> {
    const counts = await Promise.all(keys.map((key) => this.cache.get(`auth:fail:${key}`)));
    return counts.some((count) => Number(count ?? 0) >= this.limit);
  }

  /**
   * Counts a try against every key before it is made, for a try that asks another side (a directory, a provider,
   * Discord): tries sent at the same moment are each counted before any is answered, so no more than the limit get
   * through, however many come at once. False when a key has failed too often (the try is refused, and nothing stays
   * counted for it). A try let through stays counted, as a failure, unless it is forgiven.
   */
  async enter(keys: readonly string[]): Promise<boolean> {
    // A key blocked already costs no write: a flood of refused tries counts nothing and makes no counter.
    if (await this.blocked(keys)) return false;
    const counts = await Promise.all(keys.map((key) => this.cache.increment(`auth:fail:${key}`, this.windowMs)));
    if (counts.every((count) => count <= this.limit)) return true;
    // Others counted at the same moment took the last places: this one is not made, and not counted.
    await this.forgive(keys);
    return false;
  }

  /**
   * Takes back the count of a try (see enter) that was no failure: a person let in, or the other side's trouble rather
   * than a guess. A count whose window has closed is gone, and stays so.
   */
  async forgive(keys: readonly string[]): Promise<void> {
    await Promise.all(keys.map((key) => this.cache.increment(`auth:fail:${key}`, this.windowMs, -1)));
  }

  /**
   * How long a refused try waits: the longest time left of the windows of the keys that are blocked (each closes ten
   * minutes after its first failure), in milliseconds; 0 when none is.
   */
  async wait(keys: readonly string[]): Promise<number> {
    const waits = await Promise.all(
      keys.map(async (key) => {
        const count = Number((await this.cache.get(`auth:fail:${key}`)) ?? 0);
        return count >= this.limit ? this.cache.left(`auth:fail:${key}`) : 0;
      }),
    );
    return Math.max(0, ...waits);
  }

  /**
   * Counts one failure for each key, after the try (one jukecord answers itself, a token or a link), and says whether
   * any of them was blocked already before this one: the try after the twentieth failure is the first one refused.
   */
  async fail(keys: readonly string[]): Promise<boolean> {
    const counts = await Promise.all(keys.map((key) => this.cache.increment(`auth:fail:${key}`, this.windowMs)));
    return counts.some((count) => count > this.limit);
  }
}

/** An SSO login waiting for the proof that its person is the Discord user its provider names (Auth.startLinkProof). */
export interface LinkProof {
  /** The SSO login's member key (the provider's issuer and its subject). */
  readonly memberId: string;
  /** Its name as the provider gave it, for the member it logs in as when the proof does not go through. */
  readonly name: string;
  /** The Discord user its provider names. */
  readonly discordId: string;
  /** The level its groups gave. */
  readonly level: MemberLevel;
  /** Where the person wanted to go. */
  readonly next: string;
}

/** A panel login as the host sees it in the list of logins (see Auth.listSessions). */
export interface SessionInfo {
  /** The first 16 hex digits of its hash: enough to tell logins apart, never the secret of its cookie. */
  readonly id: string;
  readonly way: 'link' | 'discord' | 'oidc' | 'ldap';
  readonly kind: 'host' | 'user' | 'friend' | 'member';
  readonly userId: string | null;
  readonly name: string | null;
  readonly scope: TokenScope;
  readonly createdAt: number;
  readonly seenAt: number;
  readonly expiresAt: number;
  /** Whether it is the login of the caller. */
  readonly current: boolean;
  /** Whether its way of logging in (SSO, the directory) is no longer set up here: it logs nobody in while so. */
  readonly wayOff: boolean;
}

// How many hex digits of a login's hash make its ID in the API.
const SESSION_ID_DIGITS = 16;

/** Why a login with Discord did not go through: no login of this browser under way, or Discord's refusal. */
export class DiscordLoginError extends Error {
  override name = 'DiscordLoginError';
  /** expired: the state is no login of this browser (late, used, or another browser's); failed: Discord refused. */
  readonly code: 'expired' | 'failed';

  constructor(code: DiscordLoginError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

/** How a login went, for the metrics: let in, refused by a rule, failed, held back, or the other side not answering. */
export type LoginOutcome = 'ok' | 'denied' | 'failed' | 'blocked' | 'unavailable';

/** The ways of logging in, for the metrics. */
export type LoginMethod = 'discord' | 'link' | 'listen' | 'oidc' | 'ldap';

export interface AuthOptions {
  readonly store: Store;
  /** Logging in through the host's identity provider (OIDC), or null when it is not set up. */
  readonly oidc?: OidcLogin | null;
  /** Logging in with an account of the host's directory (LDAP, Active Directory), or null when it is not set up. */
  readonly ldap?: LdapLogin | null;
  /** The host token's secret (see ensureHostToken). */
  readonly hostToken: string;
  /** Whether cookies get the Secure flag (the public address is https). */
  readonly secureCookies: boolean;
  /** Discord login, or null when the application's secret is not set. */
  readonly oauth: OAuthConfig | null;
  /** Where the login links not used yet and the failure counts live (shared by every process serving browsers). */
  readonly cache: Cache;
  readonly log: Logger;
  /** Where the logins are counted, by way and outcome; nowhere by default. */
  readonly metrics?: Metrics;
  readonly now?: () => number;
  /** The fetch used to talk to Discord (tests pass a fake). */
  readonly fetch?: typeof fetch;
}

export class Auth {
  private readonly options: AuthOptions;
  private readonly now: () => number;
  private readonly hostHash: Buffer;
  // When each token was last noted as used, so a script calling every second does not write every second.
  private readonly touched = new Map<number, number>();
  // The logins, by way and outcome.
  private readonly logins: Counter;
  /** Failed logins per address (and per name at the directory form). */
  readonly limiter: LoginLimiter;

  constructor(options: AuthOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.hostHash = Buffer.from(hashSecret(options.hostToken), 'hex');
    this.limiter = new LoginLimiter(options.cache);
    this.logins = (options.metrics ?? NO_METRICS).counter(
      'jukecord_logins_total',
      'Logins tried, by way (discord, link, listen, oidc, ldap) and outcome (ok, denied, failed, blocked, unavailable).',
      ['method', 'outcome'],
    );
  }

  /** Counts a login by its way and how it went. */
  counted(method: LoginMethod, outcome: LoginOutcome): void {
    this.logins.inc({ method, outcome });
  }

  /**
   * Whether an address may start another login at the identity provider now: ten at once, then one every six seconds
   * (no person needs more). Each start keeps its state on the cache for ten minutes, and a flood of them would push
   * other entries out of a cache of bounded size (the failure counts among them); the buckets themselves are kept apart
   * from the entries.
   */
  async mayStartSso(address: string | undefined): Promise<boolean> {
    return (await this.options.cache.spend([`auth:sso-start:${addressKey(address)}`], SSO_STARTS)) === 0;
  }

  /** Whether logging in with Discord is set up. */
  get discordLogin(): boolean {
    return this.options.oauth !== null;
  }

  /** Logging in through the host's identity provider (OIDC), when it is set up. */
  get oidc(): OidcLogin | null {
    return this.options.oidc ?? null;
  }

  /** Logging in with an account of the host's directory (LDAP, Active Directory), when it is set up. */
  get ldap(): LdapLogin | null {
    return this.options.ldap ?? null;
  }

  /**
   * The login a member's provider vouched for, at the level their groups reach: as themselves (by their key, under the
   * name the provider gave), or as the Discord user `linked` names, with the level on top: one the login was proven to
   * be (see linkedUser). Null when their groups reach no level: they are refused.
   */
  async admit(
    provider: Provider,
    person: { readonly subject: string; readonly name: string; readonly issuer?: string | null },
    level: MemberLevel | null,
    linked: string | null = null,
  ): Promise<MemberPrincipal | null> {
    if (level === null) return null;
    const users = this.options.store.users;
    if (linked !== null) {
      // Named here only when jukecord has not met them yet: Discord's own name and picture win once the bot has.
      if (!(await users.get(linked))) await users.upsert({ id: linked, name: person.name, avatar: null });
      return { kind: 'user', userId: linked, level };
    }
    const memberId = memberKey(provider, person.subject, person.issuer ?? null);
    // Their name as the provider gave it at this login, and the time of the login: all that is kept of them.
    await users.upsert({ id: memberId, name: person.name, avatar: null });
    return { kind: 'member', memberId, provider, level };
  }

  /** Whether cookies are marked Secure. */
  get secure(): boolean {
    return this.options.secureCookies;
  }

  /**
   * Who is calling, from the Authorization header (a token) or the session cookie; null when neither is valid.
   * A bearer header wins over a cookie: a script that also carries a browser's cookie means its token.
   */
  async identify(headers: { authorization?: string | undefined; cookie?: string | undefined }): Promise<Caller | null> {
    return (await this.whoCalls(headers)).caller;
  }

  /**
   * Who is calling, as identify reads it, and whether a browser's login is one kept but letting nobody in: its way of
   * logging in is not set up here now (the web server keeps its cookie, counts no failed login, and says why).
   */
  async whoCalls(headers: { authorization?: string | undefined; cookie?: string | undefined }): Promise<Identified> {
    const bearer = /^Bearer\s+(\S+)$/i.exec(headers.authorization ?? '')?.[1];
    if (bearer) return { caller: await this.fromToken(bearer), wayOff: null };
    const secret = parseCookies(headers.cookie).get(SESSION_COOKIE);
    if (!secret) return NOBODY;
    if (secret.startsWith(GUEST_PREFIX)) return { caller: await this.fromGuest(secret), wayOff: null };
    return this.fromSession(secret);
  }

  /** Whether a change may go ahead: tokens always (they are not sent by browsers), sessions with their CSRF token. */
  csrfOk(caller: Caller, header: string | undefined): boolean {
    if (caller.via === 'token') return true;
    if (!caller.csrf || !header) return false;
    const expected = Buffer.from(caller.csrf);
    const given = Buffer.from(header);
    // Equal lengths first: timingSafeEqual throws on different lengths.
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  // A token: the host's (compared in constant time) or one from the database.
  private async fromToken(secret: string): Promise<Caller | null> {
    if (!secret.startsWith(TOKEN_PREFIX)) return null;
    const hash = hashSecret(secret);
    if (timingSafeEqual(Buffer.from(hash, 'hex'), this.hostHash)) {
      return {
        principal: { kind: 'host' },
        scope: 'admin',
        via: 'token',
        sessionHash: null,
        csrf: null,
        tokenId: null,
      };
    }
    const row = await this.options.store.tokens.byHash(hash);
    if (!row) return null;
    await this.noteUse(row.id);
    const principal: Principal =
      row.kind === 'host' || row.userId === null ? { kind: 'host' } : { kind: 'user', userId: row.userId };
    return { principal, scope: row.scope, via: 'token', sessionHash: null, csrf: null, tokenId: row.id };
  }

  // A session cookie.
  private async fromSession(secret: string): Promise<Identified> {
    const hash = hashSecret(secret);
    const session = await this.options.store.sessions.get(hash);
    if (!session) return NOBODY;
    // Noted at most once a minute, like tokens.
    if (this.now() - session.seenAt > SEEN_EVERY_MS) await this.options.store.sessions.touch(hash);
    const principal = principalOf(session);
    // A row that names nobody it could be (a member without a key of theirs) logs nobody in.
    if (!principal) return NOBODY;
    // Nor does a member's login through a way that is no longer set up: the host turned it off, or moved to another.
    // It is kept for its hours all the same, and lets in again once the way is back: said with its way.
    if (!this.wayIsOn(principal)) return { caller: null, wayOff: wayName(principal) };
    // What the login may call: a friend's view or control, a member's level, and for everyone else all their login
    // may (an OIDC login that is a Discord user too: its level only adds to its Discord rights, in Access).
    const scope =
      principal.kind === 'friend'
        ? principal.scope
        : principal.kind === 'member'
          ? principal.level
          : principal.kind === 'user' && principal.level
            ? 'admin'
            : session.scope;
    return {
      caller: { principal, scope, via: 'session', sessionHash: hash, csrf: session.csrf, tokenId: null },
      wayOff: null,
    };
  }

  // A guest's session cookie (see useListenLink): looks and listens in its link's server, with a CSRF token like any
  // panel login (its one change is leaving).
  private async fromGuest(secret: string): Promise<Caller | null> {
    const hash = hashSecret(secret);
    const guest = await this.options.store.guests.get(hash);
    if (!guest) return null;
    if (this.now() - guest.seenAt > SEEN_EVERY_MS) await this.options.store.guests.touch(hash);
    return {
      principal: { kind: 'guest', linkId: guest.linkId, guildId: guest.guildId, expiresAt: guest.expiresAt },
      scope: 'read',
      via: 'session',
      sessionHash: hash,
      csrf: guest.csrf,
      tokenId: null,
    };
  }

  // Writes "used now" for a token at most once a minute.
  private async noteUse(id: number): Promise<void> {
    const last = this.touched.get(id) ?? 0;
    if (this.now() - last < 60_000) return;
    this.touched.set(id, this.now());
    try {
      await this.options.store.tokens.touch(id);
    } catch (error) {
      this.options.log.debug('could not note a token as used', { error });
    }
  }

  // Whether the way a login came in by is set up here: a member's provider or directory, and for an SSO login linked
  // to a Discord user, SSO and Discord login both (the link was proven through Discord's). Other logins need none.
  private wayIsOn(principal: Principal): boolean {
    if (principal.kind === 'member') return principal.provider === 'oidc' ? this.oidc !== null : this.ldap !== null;
    if (principal.kind === 'user' && principal.level) return this.oidc !== null && this.discordLogin;
    return true;
  }

  /** Whether a caller's login still exists: a session not logged out or expired, a token not revoked, a guest whose
   * link was not revoked and has not expired. */
  async stillValid(caller: Caller): Promise<boolean> {
    if (caller.principal.kind === 'guest')
      return caller.sessionHash !== null && (await this.options.store.guests.get(caller.sessionHash)) !== null;
    if (caller.sessionHash) return (await this.options.store.sessions.get(caller.sessionHash)) !== null;
    if (caller.tokenId !== null) return (await this.options.store.tokens.get(caller.tokenId)) !== null;
    // The host token: valid as long as jukecord runs with it.
    return true;
  }

  /** Starts a panel login and returns the Set-Cookie value. A guest's comes from useListenLink instead. */
  async startSession(principal: MemberPrincipal): Promise<string> {
    const secret = newSecret();
    // A member's login, and an SSO login linked to a Discord user, last hours; every other one thirty days.
    const member = principal.kind === 'member' || (principal.kind === 'user' && principal.level !== undefined);
    const lasts = member ? MEMBER_SESSION_MS : SESSION_MS;
    await this.options.store.sessions.create({
      idHash: hashSecret(secret),
      // An OIDC login that is a Discord user is a row of its own kind, so its level comes back with it.
      kind: principal.kind === 'user' && principal.level ? 'linked' : principal.kind,
      userId: principal.kind === 'user' ? principal.userId : principal.kind === 'member' ? principal.memberId : null,
      csrf: newSecret(),
      // The host's and a Discord user's panel logins may do all their login may; a friend's, its view or control; a
      // member's and a linked login's, the level their groups gave at this login.
      scope:
        principal.kind === 'friend'
          ? principal.scope
          : principal.kind === 'member' || principal.kind === 'user'
            ? (principal.level ?? 'admin')
            : 'admin',
      expiresAt: this.now() + lasts,
    });
    // Old logins are cleared now and then; the start of a new one is a natural moment.
    await this.options.store.sessions.prune();
    return cookie(SESSION_COOKIE, secret, { maxAgeSeconds: lasts / 1000, secure: this.secure });
  }

  /**
   * Every panel login that has not expired, the most recently seen first, with the name of whom it is (the guests of
   * listening links apart: they end with their link). For the host, who may end any of them (endSessions).
   */
  async listSessions(caller: Caller): Promise<SessionInfo[]> {
    const { store } = this.options;
    const rows = await store.sessions.list();
    const people = await store.users.many(rows.flatMap((row) => (row.userId === null ? [] : [row.userId])));
    return rows.map((row) => {
      const principal = principalOf(row);
      const userId =
        principal?.kind === 'user' ? principal.userId : principal?.kind === 'member' ? principal.memberId : null;
      return {
        id: row.idHash.slice(0, SESSION_ID_DIGITS),
        // A host's and a friend's login came from a login link; a linked one through the provider.
        way:
          principal?.kind === 'member'
            ? principal.provider
            : principal?.kind === 'user'
              ? principal.level
                ? 'oidc'
                : 'discord'
              : 'link',
        kind:
          principal?.kind === 'member' || principal?.kind === 'friend' || principal?.kind === 'user'
            ? principal.kind
            : 'host',
        userId,
        name: userId === null ? null : (people.get(userId)?.name ?? null),
        scope: row.scope,
        createdAt: row.createdAt,
        seenAt: row.seenAt,
        expiresAt: row.expiresAt,
        current: row.idHash === caller.sessionHash,
        // A login through a way that is no longer set up logs nobody in, though it is kept for its hours (the way set up
        // again lets it in again): said, where it was listed as any other.
        wayOff: principal !== null && !this.wayIsOn(principal),
      };
    });
  }

  /**
   * Ends the panel logins of this ID (see listSessions), whoever's they are: the hashes of those ended, so their live
   * connections can be ended too; none for an ID of no login.
   */
  async endSessions(id: string): Promise<string[]> {
    if (!new RegExp(`^[0-9a-f]{${SESSION_ID_DIGITS}}$`).test(id)) return [];
    const rows = await this.options.store.sessions.withPrefix(id);
    for (const row of rows) await this.options.store.sessions.remove(row.idHash);
    return rows.map((row) => row.idHash);
  }

  /** Ends every panel login but `except` (the caller's own, when it is one): the hashes of those ended. */
  async endEverySession(except: string | null): Promise<string[]> {
    const rows = (await this.options.store.sessions.list()).filter((row) => row.idHash !== except);
    for (const row of rows) await this.options.store.sessions.remove(row.idHash);
    return rows.map((row) => row.idHash);
  }

  /** Ends the caller's session (if it is one) and returns the Set-Cookie value that removes the cookie. */
  async endSession(caller: Caller | null): Promise<string> {
    // A guest's place under its link is free again; a member's login is gone.
    if (caller?.sessionHash && caller.principal.kind === 'guest')
      await this.options.store.guests.remove(caller.sessionHash);
    else if (caller?.sessionHash) await this.options.store.sessions.remove(caller.sessionHash);
    return cookie(SESSION_COOKIE, '', { maxAgeSeconds: 0, secure: this.secure });
  }

  /**
   * A one-time login link code (see `jukecord open`): for the host itself (admin, the default), or for a friend who
   * may only look (read) or also change the music (control). Kept on the cache by the code's hash for ten minutes, so
   * the cache never holds the code itself, and any process serving browsers takes the link.
   */
  async createLink(scope: TokenScope = 'admin'): Promise<{ code: string; expiresAt: number }> {
    const code = newSecret();
    const expiresAt = this.now() + LINK_MS;
    // The cache drops it by itself when the ten minutes are up, so unused links do not pile up.
    await this.options.cache.set(`auth:link:${hashSecret(code)}`, JSON.stringify({ scope }), LINK_MS);
    return { code, expiresAt };
  }

  /** Uses up a login link code: what the login it makes may do, or null when the code was not valid. */
  async useLink(code: string): Promise<TokenScope | null> {
    // Taken in one step, gone either way: a code works once, even when two browsers bring it at the same moment.
    const saved = await this.options.cache.take(`auth:link:${hashSecret(code)}`);
    if (saved === null) return null;
    const scope = (JSON.parse(saved) as { scope?: unknown }).scope;
    // Only the three scopes there are: anything else in the cache (another version's entry) makes no login.
    return scope === 'admin' || scope === 'control' || scope === 'read' ? scope : null;
  }

  /** The login a used login link makes: the host's own for admin, a friend's for view or control. */
  startLinkSession(scope: TokenScope): Promise<string> {
    return this.startSession(scope === 'admin' ? { kind: 'host' } : { kind: 'friend', scope });
  }

  /**
   * Lets a browser in as a guest with a listening link's code: a session of its own (in the guests' table) that ends
   * with the link, while the link has room for one more. A browser logged in already keeps its login (a guest of
   * another link moves to this one); a code that does not work, or a full link, lets nobody in. One transaction from
   * the look at the link to the new session, in the link's own turn on the database (see TransactionOptions.turn), so
   * nothing comes in between: a crowd at once comes in one at a time, up to the last place.
   */
  useListenLink(code: string, current: Caller | null): Promise<ListenLinkUse> {
    const store = this.options.store;
    const inTurn = { turn: `listen:${hashSecret(code)}` };
    return store.transaction(async (): Promise<ListenLinkUse> => {
      const link = await store.listenLinks.byHash(hashSecret(code));
      if (!link) return { kind: 'invalid' };
      if (current && (current.principal.kind !== 'guest' || current.principal.linkId === link.id)) {
        return { kind: 'already' };
      }
      // A guest of another link leaves it, freeing its place there.
      if (current) await this.endSession(current);
      // Guests whose time is up no longer hold places; counted and made with nothing in between, so two browsers at
      // once cannot both take the last place.
      await store.guests.prune();
      if ((await store.guests.count(link.id)) >= link.maxGuests) return { kind: 'full' };
      const secret = newSecret(GUEST_PREFIX);
      await store.guests.create({
        idHash: hashSecret(secret),
        linkId: link.id,
        csrf: newSecret(),
        expiresAt: link.expiresAt,
      });
      return {
        kind: 'guest',
        cookie: cookie(SESSION_COOKIE, secret, {
          maxAgeSeconds: (link.expiresAt - this.now()) / 1000,
          secure: this.secure,
        }),
        linkId: link.id,
        guildId: link.guildId,
      };
    }, inTurn);
  }

  /**
   * Whether an SSO login is linked to the Discord user its provider names, and to which: the claim alone links nobody
   * (a person may be able to set it on their own account). Only with Discord login set up, and a bot to ask about the
   * user, and only to the Discord user the login was proven to be once, by logging in with Discord as them (see
   * startLinkProof): that user when the claim names them, 'unproven' when it names someone not proven (the person is
   * sent to Discord to prove it), and null when nothing links.
   */
  async linkedUser(memberId: string, claimed: string | null, botThere: boolean): Promise<string | 'unproven' | null> {
    if (claimed === null || !this.discordLogin || !botThere) return null;
    return (await this.options.store.memberLinks.get(memberId)) === claimed ? claimed : 'unproven';
  }

  /**
   * Sends an SSO login to Discord to prove that its person is the Discord user the provider names: the login waits on
   * the cache, by the hash of the Discord login's state, for ten minutes; Discord's answer finishes it (see
   * finishLinkProof). Where to send the browser, and the cookie that ties the way back to it.
   */
  async startLinkProof(proof: LinkProof): Promise<{ location: string; cookie: string }> {
    const started = this.oauthStart(proof.next);
    await this.options.cache.set(`auth:link-proof:${hashSecret(started.state)}`, JSON.stringify(proof), LINK_MS);
    return { location: started.location, cookie: started.cookie };
  }

  /**
   * The SSO login waiting for its proof in this browser, taken (it is used once): what Discord's answer finishes, or
   * what a person who turned back at Discord logs in as. Null when none waits.
   */
  async takeLinkProof(cookieHeader: string | undefined): Promise<LinkProof | null> {
    const state = (parseCookies(cookieHeader).get(STATE_COOKIE) ?? '').split('.')[0] ?? '';
    if (state === '') return null;
    const saved = await this.options.cache.take(`auth:link-proof:${hashSecret(state)}`);
    if (saved === null) return null;
    const proof = JSON.parse(saved) as Partial<LinkProof>;
    // Only a proof of this version's shape: anything else in the cache links nobody.
    if (
      typeof proof.memberId !== 'string' ||
      memberProvider(proof.memberId) !== 'oidc' ||
      typeof proof.name !== 'string' ||
      typeof proof.discordId !== 'string' ||
      discordUserId(proof.discordId) === null ||
      (proof.level !== 'admin' && proof.level !== 'control' && proof.level !== 'read') ||
      typeof proof.next !== 'string'
    )
      return null;
    return proof as LinkProof;
  }

  /**
   * Finishes an SSO login that went to Discord for its proof: linked to the Discord user the provider named, and the
   * pair remembered, when the person who logged in at Discord is that user; the member they are otherwise (someone
   * else's ID in their claim links nothing), as when they turned back there (`person` null).
   */
  async finishLinkProof(proof: LinkProof, person: Person | null): Promise<MemberPrincipal> {
    const { store } = this.options;
    if (person !== null && person.id === proof.discordId) {
      await store.memberLinks.set(proof.memberId, person.id);
      // Discord's own name and picture, as a Discord login keeps them.
      await store.users.upsert(person);
      return { kind: 'user', userId: person.id, level: proof.level };
    }
    await store.users.upsert({ id: proof.memberId, name: proof.name, avatar: null });
    return { kind: 'member', memberId: proof.memberId, provider: 'oidc', level: proof.level };
  }

  /** Where to send a browser to log in with Discord, and the cookie that ties the way back to this browser. */
  oauthStart(next: string): { location: string; cookie: string; state: string } {
    const oauth = this.options.oauth;
    if (!oauth) throw new Error('logging in with Discord is not set up');
    const state = newSecret();
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: oauth.clientId,
      // Only the person's identity: membership and roles are asked through the bot, which needs no extra consent.
      scope: 'identify',
      state,
      redirect_uri: oauth.redirectUri,
      // Someone who already allowed jukecord is not asked again.
      prompt: 'none',
    });
    const location = `${oauth.authorize ?? 'https://discord.com/oauth2/authorize'}?${params}`;
    // The state and where to go afterwards travel together in a short-lived cookie.
    const value = `${state}.${Buffer.from(safeNext(next)).toString('base64url')}`;
    return { location, cookie: cookie(STATE_COOKIE, value, { maxAgeSeconds: 600, secure: this.secure }), state };
  }

  /**
   * Finishes a Discord login: checks the state against the cookie, trades the code for an access token, and asks who
   * the person is. Returns the person and where they wanted to go. The access token is revoked straight away:
   * jukecord needs it only for this one question.
   */
  async oauthFinish(
    code: string,
    state: string,
    cookieHeader: string | undefined,
  ): Promise<{ person: Person; next: string }> {
    const oauth = this.options.oauth;
    if (!oauth) throw new Error('logging in with Discord is not set up');
    const saved = parseCookies(cookieHeader).get(STATE_COOKIE) ?? '';
    const [expected, encodedNext] = saved.split('.');
    // The state proves this browser started the login: a link from someone else cannot log this browser into their
    // account (login CSRF).
    if (!expected || expected.length !== state.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(state))) {
      throw new DiscordLoginError('expired', 'the login did not start in this browser, or took longer than 10 minutes');
    }
    const next = safeNext(encodedNext ? Buffer.from(encodedNext, 'base64url').toString() : '/');
    const api = oauth.api ?? 'https://discord.com/api/v10';
    const fetcher = this.options.fetch ?? fetch;
    const form = (fields: Record<string, string>) => ({
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const tokenResponse = await fetcher(
      `${api}/oauth2/token`,
      form({
        grant_type: 'authorization_code',
        code,
        redirect_uri: oauth.redirectUri,
        client_id: oauth.clientId,
        client_secret: oauth.clientSecret,
      }),
    );
    if (!tokenResponse.ok) throw new Error(`Discord refused the login (${tokenResponse.status})`);
    const { access_token: accessToken } = (await tokenResponse.json()) as { access_token?: string };
    if (!accessToken) throw new Error('Discord did not send an access token');
    try {
      const userResponse = await fetcher(`${api}/users/@me`, {
        headers: { authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!userResponse.ok) throw new Error(`Discord did not say who logged in (${userResponse.status})`);
      const user = (await userResponse.json()) as {
        id?: string;
        username?: string;
        global_name?: string | null;
        avatar?: string | null;
      };
      if (!user.id || !/^\d{17,20}$/.test(user.id)) throw new Error('Discord sent a user without an ID');
      return {
        person: { id: user.id, name: user.global_name || user.username || user.id, avatar: user.avatar ?? null },
        next,
      };
    } finally {
      // Revoked whether or not the question worked; a failure here changes nothing for the login.
      void fetcher(
        `${api}/oauth2/token/revoke`,
        form({ token: accessToken, client_id: oauth.clientId, client_secret: oauth.clientSecret }),
      ).catch(() => {});
    }
  }

  /** The Set-Cookie value that removes the OAuth state cookie once it has done its job. */
  clearOAuthCookie(): string {
    return cookie(STATE_COOKIE, '', { maxAgeSeconds: 0, secure: this.secure });
  }

  /** Makes an API token for the caller's login, never wider than the caller's own scope. */
  async createToken(caller: Caller, name: string, scope: TokenScope): Promise<{ token: string; info: TokenRow }> {
    const principal = caller.principal;
    // A friend and a guest have no token of their own: a token made by one would be read as the host's.
    if (principal.kind === 'friend' || principal.kind === 'guest') throw new Error('this login cannot make tokens');
    // Nor a login through the host's provider or directory: a token would outlast what its groups say at the next
    // login (a person taken out of the groups would keep their token).
    if (principal.kind === 'member' || (principal.kind === 'user' && principal.level))
      throw new Error('a login through SSO or a directory cannot make tokens');
    const rank = { read: 0, control: 1, admin: 2 } as const;
    if (rank[scope] > rank[caller.scope]) throw new Error(`a ${caller.scope} token cannot make a ${scope} token`);
    const token = newSecret(TOKEN_PREFIX);
    const info = await this.options.store.tokens.create({
      hash: hashSecret(token),
      name,
      kind: principal.kind,
      userId: principal.kind === 'user' ? principal.userId : null,
      scope,
    });
    return { token, info };
  }

  /** The caller's tokens; the host (and an admin member) sees everyone's, a friend, a guest and other members none. */
  async listTokens(caller: Caller): Promise<TokenRow[]> {
    const principal = caller.principal;
    if (hostLike(principal)) return this.options.store.tokens.list();
    if (principal.kind !== 'user') return [];
    return this.options.store.tokens.list(principal.userId);
  }

  /** Revokes a token the caller owns (the host and an admin member may revoke any); false when there is no such token
   * of theirs. */
  async revokeToken(caller: Caller, id: number): Promise<boolean> {
    const row = await this.options.store.tokens.get(id);
    if (!row) return false;
    const principal = caller.principal;
    if (!hostLike(principal)) {
      if (principal.kind !== 'user') return false;
      if (row.kind !== 'user' || row.userId !== principal.userId) return false;
    }
    return this.options.store.tokens.remove(id);
  }
}

/**
 * A member's key in jukecord's data, from where they logged in and who the provider says they are: `oidc:` or `ldap:`
 * and 15 hex digits of SHA-256 over the way, the provider's issuer (an identity provider's subjects are its own: the
 * same `sub` at another provider is someone else) and the subject. Twenty characters, never a Discord ID (digits
 * only), "host" or "autoplay", the same at every login, and the subject itself is not kept. A directory has no issuer:
 * its entries' IDs (entryUUID, objectGUID) are its own already.
 */
export function memberKey(provider: Provider, subject: string, issuer: string | null = null): string {
  const what = issuer === null ? `${provider}\n${subject}` : `${provider}\n${issuer}\n${subject}`;
  return `${provider}:${createHash('sha256').update(what).digest('hex').slice(0, 15)}`;
}

/** The provider of a member's key; null for anything that is not one. */
export function memberProvider(key: string | null): Provider | null {
  const found = /^(oidc|ldap):[0-9a-f]{15}$/.exec(key ?? '');
  return found ? (found[1] as Provider) : null;
}

// The login a session row is. A friend's is a friend's whatever else the row says: never the host's, never wider than
// control. A member's needs a member's key, and a linked login a Discord ID: a row that has neither is nobody's.
function principalOf(session: SessionRow): Principal | null {
  if (session.kind === 'friend') return { kind: 'friend', scope: session.scope === 'control' ? 'control' : 'read' };
  if (session.kind === 'member') {
    const provider = memberProvider(session.userId);
    if (provider === null || session.userId === null) return null;
    return { kind: 'member', memberId: session.userId, provider, level: session.scope };
  }
  if (session.kind === 'linked') {
    const userId = discordUserId(session.userId);
    return userId === null ? null : { kind: 'user', userId, level: session.scope };
  }
  // As 0.3 read them: a host's row, or a user's without a user (none is written so), is the host's.
  return session.kind === 'host' || session.userId === null
    ? { kind: 'host' }
    : { kind: 'user', userId: session.userId };
}

// The way a login came in by, in words, for one whose way is not set up here now (see Auth.wayIsOn): a member's
// provider or directory; an SSO login linked to a Discord user needs the Discord login set up too.
function wayName(principal: Principal): string {
  if (principal.kind === 'member') return principal.provider === 'oidc' ? 'SSO' : 'the directory';
  return 'SSO with the Discord login';
}

// Only paths on this site may be the place to go after logging in: "//evil.example", "/<tab>/evil.example" and full
// addresses would turn the login into an open redirect. Parsed the way a browser parses it, then rebuilt from its path.
export function safeNext(next: string): string {
  const base = 'http://jukecord.invalid';
  try {
    const url = new URL(next, base);
    if (url.origin !== base || !next.startsWith('/')) return '/';
    const path = `${url.pathname}${url.search}${url.hash}`;
    // Dot segments can rebuild into "//elsewhere" ("/.//evil.example" has the path "//evil.example"), which a
    // browser reads as another site.
    return /^\/[/\\]/.test(path) ? '/' : path;
  } catch {
    return '/';
  }
}

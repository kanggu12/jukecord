/**
 * The tests of what jukecord holds for Discord, logging no one in and starting no bot.
 *
 * The Discord login's application: a code no one was given, traded at Discord's token endpoint with the application's
 * ID and secret. Discord answers that the code is not valid (invalid_grant) for an application it knows with that
 * secret, and that the client is not (invalid_client) otherwise; no token is made either way. The address the login
 * comes back to is said too: Discord sends people back only to one the application lists among its OAuth2 redirects.
 *
 * The bot's token: Discord's answer about the user it logs in as says whether Discord takes it, and which bot it is.
 *
 * A secret goes to Discord's own address alone, never one a request names.
 */
import { withAuthorityHint } from '../authorities.ts';

/** One finding of a login test, as the identity provider's and the directory's tests say theirs. */
export interface LoginCheck {
  readonly name: string;
  readonly status: 'ok' | 'warn' | 'fail';
  readonly detail: string;
}

/** What the test found: false when any check failed. */
export interface DiscordLoginTest {
  readonly ok: boolean;
  readonly checks: readonly LoginCheck[];
}

/** What the test needs: the application's ID and secret as they would be in use, and the login's return address. */
export interface DiscordLoginOptions {
  readonly clientId: string | null;
  readonly clientSecret: string | null;
  /** `<public address>/auth/callback`, the address Discord sends people back to. */
  readonly redirectUri: string;
  /** Discord's API (changed only by tests, which never reach Discord). */
  readonly api?: string;
  readonly fetch?: typeof fetch;
}

// How long Discord has to answer: a test the page waits for.
const WAIT_MS = 10_000;

/** Tests the Discord login's application. */
export async function testDiscordLogin(options: DiscordLoginOptions): Promise<DiscordLoginTest> {
  const checks: LoginCheck[] = [];
  checks.push(await application(options));
  // The return address: a fact for the application's settings at Discord, which only a real login can try.
  checks.push({
    name: 'redirect',
    status: 'ok',
    detail: `the application's OAuth2 redirects must list ${options.redirectUri}`,
  });
  return { ok: checks.every((check) => check.status !== 'fail'), checks };
}

// The application: known to Discord with that secret, or not, or Discord out of reach.
async function application(options: DiscordLoginOptions): Promise<LoginCheck> {
  // Neither is optional for the login: said by its setting, before anything is sent.
  if (!options.clientId)
    return { name: 'application', status: 'fail', detail: 'no client ID (JUKECORD_DISCORD_CLIENT_ID)' };
  if (!options.clientSecret)
    return { name: 'application', status: 'fail', detail: 'no client secret (JUKECORD_DISCORD_CLIENT_SECRET)' };
  const api = options.api ?? 'https://discord.com/api/v10';
  const fetcher = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await fetcher(`${api}/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      // A code made up for this test: no one was given it, so no login and no token can come of it.
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: `jukecord-test-${crypto.randomUUID()}`,
        redirect_uri: options.redirectUri,
        client_id: options.clientId,
        client_secret: options.clientSecret,
      }).toString(),
      signal: AbortSignal.timeout(WAIT_MS),
    });
  } catch (error) {
    // Not reached: the network's words (no route, no name, too slow; a certificate no trusted authority signed, as
    // behind a proxy that reads TLS, with what to do about it).
    const reason = error instanceof Error ? error.message || error.name : String(error);
    return {
      name: 'application',
      status: 'fail',
      detail: `Discord could not be reached (${withAuthorityHint(reason, error)})`,
    };
  }
  // Discord's answer in its own word for the error, when it gave one.
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  const code = typeof body?.error === 'string' ? body.error : null;
  if (code === 'invalid_grant')
    return {
      name: 'application',
      status: 'ok',
      detail: `Discord knows application ${options.clientId} and its secret`,
    };
  if (code === 'invalid_client' || code === 'unauthorized_client' || response.status === 401)
    return {
      name: 'application',
      status: 'fail',
      detail: `Discord refused the client ID or its secret (${code ?? response.status})`,
    };
  // A redirect address the application does not list is Discord's own complaint about the made-up code's request.
  if (code === 'invalid_request')
    return {
      name: 'application',
      status: 'warn',
      detail: `Discord refused the request (invalid_request): the application may not list ${options.redirectUri}`,
    };
  return {
    name: 'application',
    status: 'warn',
    detail: `Discord answered ${response.status}${code ? ` (${code})` : ''}`,
  };
}

/** A bot's token tried at Discord: its checks, and the bot it is when Discord takes it. */
export interface BotTest {
  /** False when any check failed (Discord refused the token, or could not be reached). */
  readonly ok: boolean;
  readonly checks: readonly LoginCheck[];
  /** The bot the token is, as Discord names it; null when Discord did not take the token or was not reached. */
  readonly bot: { readonly id: string; readonly name: string } | null;
}

/** What the bot's test needs: the token, and the Discord login's application when one is set. */
export interface BotTestOptions {
  readonly token: string | null;
  /** JUKECORD_DISCORD_CLIENT_ID as the settings read: another application's than the token's bot is said. */
  readonly clientId: string | null;
  /** Discord's API (changed only by tests, which never reach Discord). */
  readonly api?: string;
  readonly fetch?: typeof fetch;
}

// A bot's token as Discord writes it: three parts of base 64's web alphabet with dots between them. Anything else is
// said without asking Discord (and never goes into a request's header, where a line break would end it).
const BOT_TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/**
 * Tries a bot's token at Discord, starting no bot and joining nothing: Discord's own answer about the user the token
 * logs in as (GET /users/@me) says whether it takes the token, and which bot it is. The token goes to Discord's own
 * address alone, in the request's header, and into no answer or log line.
 */
export async function testBot(options: BotTestOptions): Promise<BotTest> {
  const token = options.token?.trim() ?? '';
  // No token, or not one written as a bot's: said by its setting, before anything is sent.
  if (!token) return refused({ name: 'bot', status: 'fail', detail: 'no bot token (JUKECORD_DISCORD_TOKEN)' });
  if (!BOT_TOKEN.test(token))
    return refused({
      name: 'bot',
      status: 'fail',
      detail: "that is not written as a bot's token: copy it again from the Bot page of the Developer Portal",
    });
  const api = options.api ?? 'https://discord.com/api/v10';
  const fetcher = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await fetcher(`${api}/users/@me`, {
      headers: { authorization: `Bot ${token}` },
      signal: AbortSignal.timeout(WAIT_MS),
    });
  } catch (error) {
    // Not reached: the network's words, as the Discord login's test says them (no route, no name, too slow; a
    // certificate no trusted authority signed, as behind a proxy that reads TLS, with what to do about it).
    const reason = error instanceof Error ? error.message || error.name : String(error);
    return refused({
      name: 'connection',
      status: 'fail',
      detail: `Discord could not be reached (${withAuthorityHint(reason, error)})`,
    });
  }
  // Not taken: a token reset since, mistyped, or another kind of token (a user's): made anew on the Bot page.
  if (response.status === 401)
    return refused({
      name: 'bot',
      status: 'fail',
      detail:
        'Discord does not accept this token: reset it on the Bot page of the application in the Developer Portal, and copy the new one',
    });
  // Any other answer says nothing of the token (Discord slowing jukecord down, or in trouble): said, and not held
  // against the token.
  if (!response.ok) {
    void response.body?.cancel();
    return {
      ok: true,
      checks: [{ name: 'bot', status: 'warn', detail: `Discord answered ${response.status}` }],
      bot: null,
    };
  }
  const user = (await response.json().catch(() => null)) as { id?: unknown; username?: unknown } | null;
  const id = typeof user?.id === 'string' ? user.id : '';
  const name = typeof user?.username === 'string' ? user.username : '';
  const checks: LoginCheck[] = [
    { name: 'bot', status: 'ok', detail: `Discord takes this token: the bot ${name || id} (${id})` },
  ];
  // The Discord login's application and the bot's are one in a usual setup: another one is said, not refused (a host
  // may keep the login apart on purpose).
  if (options.clientId && id && options.clientId !== id)
    checks.push({
      name: 'application',
      status: 'warn',
      detail: `JUKECORD_DISCORD_CLIENT_ID names application ${options.clientId}, and this token is the bot of application ${id}`,
    });
  return { ok: true, checks, bot: id ? { id, name: name || id } : null };
}

// A test that found the token unusable, or Discord out of reach: one failed check and no bot.
function refused(check: LoginCheck): BotTest {
  return { ok: false, checks: [check], bot: null };
}

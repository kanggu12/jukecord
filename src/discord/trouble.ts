/**
 * Why the bot could not log in to Discord, in Discord's terms: Discord could not be reached (no network, a name that
 * does not resolve, a connection refused or cut, a gateway that closed), which is tried again; or Discord refused the
 * bot token (reset in the Developer Portal), which is not tried again until the token changes. A failed login ended
 * the whole of jukecord, with a sentence that blamed JUKECORD_HOST for discord.com; it now runs browser-only meanwhile
 * (bot.ts), and the log, status, doctor and the panel say this.
 *
 * Plain words and plain data: the command (src/cli) and the panel read them, without discord.js.
 */

import { chain, type Failure, field, unreached } from '../unreached.ts';

/** Why the bot is not logged in, after a login that failed. */
export interface LoginTrouble {
  /** Discord out of reach (tried again, with longer waits), or the bot token refused (not until it changes). */
  readonly kind: 'unreachable' | 'refused';
  /** What the connection said, for one out of reach ("this machine cannot look up discord.com"); null when refused. */
  readonly why: string | null;
}

/** The sentence of a login's trouble, as the log, status and doctor say it (the panel has its own, in two languages). */
export function troubleWords(trouble: LoginTrouble): string {
  return trouble.kind === 'refused'
    ? "Discord refused the bot token: reset it in the Developer Portal's Bot page"
    : `Discord could not be reached: ${trouble.why ?? 'it did not answer'}`;
}

/**
 * The trouble a failed login says: the token refused, by discord.js's TokenInvalid (Discord answered 401 to the bot's
 * first request, or the token is not one at all) or the gateway's "authentication failed" (4004); anything else is
 * Discord out of reach, said by what the connection met.
 */
export function loginTrouble(error: unknown): LoginTrouble {
  const errors = chain(error);
  const code = field(errors, 'code');
  const status = field(errors, 'status');
  // discord.js's word for a token Discord refused, its 401, and the gateway's close for a token it refused.
  if (code === 'TokenInvalid' || status === 401 || code === 4004) return { kind: 'refused', why: null };
  return { kind: 'unreachable', why: unreachableWhy(error, errors, code, status) };
}

// What the connection to Discord met, in a few plain words, with the name or the address it was about.
function unreachableWhy(error: unknown, errors: readonly Failure[], code: unknown, status: unknown): string {
  const met = unreached(error, 'discord.com');
  if (met !== null) return met;
  // Discord's own trouble (it answered 5xx): said as such.
  if (typeof status === 'number') return `Discord answered ${status}`;
  // A gateway that closed (a code of its own) or anything else: its own words, on one line, without a stack.
  if (typeof code === 'number') return `the gateway closed the connection (${code})`;
  const message = field(errors, 'message');
  return typeof message === 'string' && message.trim() !== ''
    ? message.split('\n')[0]?.trim().slice(0, 200) || 'it did not answer'
    : 'it did not answer';
}

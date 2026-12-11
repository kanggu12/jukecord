/**
 * The refusal of a request, as every way in says it: the panel and the API (an HTTP status), a slash command (an
 * ephemeral reply), the command line (an exit code) and the bus between a split's parts (its code and words). The
 * actions throw it, and so do the services that answer for themselves (the host's settings, a move of the database).
 *
 * A module of its own, so what only refuses or reads a refusal (the bus's codec, the settings) needs no more of the
 * actions than this.
 */

/** Why an action could not be done; the ways in turn the code into an HTTP status, an ephemeral reply or an exit code. */
export type ActionErrorCode = 'invalid' | 'not-found' | 'forbidden' | 'conflict' | 'unavailable';

export class ActionError extends Error {
  override name = 'ActionError';
  readonly code: ActionErrorCode;
  /**
   * Whether the refusal came after work an ordinary refusal does not cost: a lookup on the site (yt-dlp, the
   * network) that found nothing. The web server gives a refused change its address's share back unless it did.
   */
  readonly spent: boolean;
  /**
   * How long until asking again may work, for a refusal of a busy moment (every lookup slot taken, LRCLIB down): the
   * web server sends it as Retry-After, which the command line turns into its own exit code. Null for any other.
   */
  readonly retryAfterMs: number | null;
  /**
   * For a change of the host's settings their rules refuse (src/settings): each problem with the settings it names, so
   * the page shows each under its own; null for any other refusal.
   */
  readonly problems: readonly SettingProblemOf[] | null;

  constructor(
    code: ActionErrorCode,
    message: string,
    options: { spent?: boolean; retryAfterMs?: number; problems?: readonly SettingProblemOf[] } = {},
  ) {
    super(message);
    this.code = code;
    this.spent = options.spent ?? false;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.problems = options.problems ?? null;
  }
}

/** A problem of a refused change of settings, and the settings it names (see ActionError.problems). */
export interface SettingProblemOf {
  readonly names: readonly string[];
  readonly message: string;
}

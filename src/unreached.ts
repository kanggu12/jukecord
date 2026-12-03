/**
 * Why a connection did not get through, in plain words with the name or the address it was about ("this machine cannot
 * look up discord.com"): for Discord, the host's identity provider and its directory alike. Node's own words ("connect
 * ECONNREFUSED 127.0.0.1:389", "fetch failed") are a programmer's, and no table of the panel's can turn them into
 * another language.
 */

// The fields a failed connection's error carries (Node's system errors, undici's, a library's own), on the error itself
// or on its cause (fetch wraps the system error in a "fetch failed").
export interface Failure {
  readonly code?: unknown;
  readonly status?: unknown;
  readonly hostname?: unknown;
  readonly address?: unknown;
  readonly port?: unknown;
  readonly message?: unknown;
  readonly name?: unknown;
  readonly cause?: unknown;
}

/** The error and each cause under it, outermost first (a few at most; a loop of causes stops). */
export function chain(error: unknown): Failure[] {
  const found: Failure[] = [];
  let at: unknown = error;
  while (at !== null && typeof at === 'object' && found.length < 5 && !found.includes(at as Failure)) {
    found.push(at as Failure);
    at = (at as Failure).cause;
  }
  return found;
}

/** A field of the first error in the chain that has it. */
export function field(errors: readonly Failure[], name: keyof Failure): unknown {
  return errors.find((error) => error[name] !== undefined)?.[name];
}

/** What the connection met, or null for an error that is none of a connection's; `far` is the far end where none is said. */
export function unreached(error: unknown, far: string): string | null {
  const errors = chain(error);
  const host = field(errors, 'hostname');
  const address = field(errors, 'address');
  const port = field(errors, 'port');
  // The far end as the error names it: a name looked up, or an address and its port.
  const name = typeof host === 'string' ? host : typeof address === 'string' ? address : far;
  const where = typeof address === 'string' ? `${address}${typeof port === 'number' ? `:${port}` : ''}` : name;
  // The outer error's code may be the library's own ("OAUTH_..."): the first one of a connection's counts.
  for (const { code } of errors) {
    switch (code) {
      case 'ENOTFOUND':
      case 'EAI_AGAIN':
      case 'EAI_FAIL':
      case 'EAI_NONAME':
        // No name server here knows it, or none answered: a machine off the network, or a network that keeps it out.
        return `this machine cannot look up ${name}`;
      case 'ECONNREFUSED':
        return `${where} refused the connection`;
      case 'ECONNRESET':
      case 'EPIPE':
      case 'UND_ERR_SOCKET':
        return `the connection to ${name} was cut`;
      case 'ETIMEDOUT':
      case 'UND_ERR_CONNECT_TIMEOUT':
      case 'UND_ERR_HEADERS_TIMEOUT':
      case 'UND_ERR_BODY_TIMEOUT':
      case 'ABORT_ERR':
        return `${name} did not answer in time`;
      case 'ENETUNREACH':
      case 'EHOSTUNREACH':
      case 'ENETDOWN':
        return `this machine has no route to ${name}`;
    }
  }
  // A time limit said by its name (an AbortSignal's).
  if (errors.some((each) => each.name === 'AbortError' || each.name === 'TimeoutError'))
    return `${name} did not answer in time`;
  return null;
}

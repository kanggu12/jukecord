/**
 * The commonest reasons a start fails, said in one sentence with what to do, as a setting jukecord refuses is: a data
 * folder this user may not make or write, a full disk, a port another program holds, an address the machine does not
 * have. These ended on Node's stack trace; the trace is still there for anything else (a fault of jukecord's own, which
 * the trace helps find), and after the sentence when JUKECORD_LOG_LEVEL is debug.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { hostAndPort } from './reach.ts';
import { freeSpace, thisUser } from './store/refusals.ts';

// A system error's own fields: its code, the call, the path or the address and port it was about, the name looked up.
type SystemError = Error & {
  readonly code?: unknown;
  readonly syscall?: unknown;
  readonly path?: unknown;
  readonly address?: unknown;
  readonly port?: unknown;
  readonly hostname?: unknown;
};

// The deepest folder on the way to `dir` that is there: where a folder that cannot be made would have been made.
function lastThere(dir: string): string {
  let at = path.dirname(dir);
  while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  return at;
}

/** Why the data folder cannot be used, by the error of making, writing or reading it. */
function folderSays(error: unknown, dir: string, step: 'made' | 'written' | 'read'): string {
  const fields = error as SystemError;
  switch (fields.code) {
    case 'EACCES':
    case 'EPERM':
      // Made: the folder on the way that this user may not write in. Written or read: the data folder itself, which
      // read is also entered (another user's, mode 700: a volume another user made).
      return step === 'made'
        ? `the data folder ${dir} cannot be made: the user ${thisUser()} may not write in ${lastThere(dir)}; set JUKECORD_DATA_DIR to a folder it can write`
        : `the user ${thisUser()} may not ${step === 'read' ? 'open' : 'write in'} the data folder ${dir}; give it the folder (chown), or set JUKECORD_DATA_DIR to one it can write`;
    case 'EROFS':
      return `the data folder ${dir} is on a disk mounted read-only; set JUKECORD_DATA_DIR to a folder on one jukecord can write`;
    case 'EEXIST':
    case 'ENOTDIR':
      // A file where the folder would be, or where a folder on the way to it would be (each system says one of the
      // two codes for either).
      return fs.existsSync(dir)
        ? `the data folder ${dir} is a file, not a folder; set JUKECORD_DATA_DIR to a folder, or move the file away`
        : `the data folder ${dir} cannot be made: a file is in the way (${lastThere(dir)}); set JUKECORD_DATA_DIR to a folder, or move the file away`;
    case 'ENOSPC':
      return `the disk of the data folder ${dir} is full; free some space and start jukecord again`;
    default:
      return `the data folder ${dir} cannot be ${step} (${(error as Error).message})`;
  }
}

/**
 * A file where the data folder would be, or where a folder on the way to it would be, said as the data folder's
 * problem; null otherwise. Nothing is made or written: what is there is only looked at.
 */
export function fileInTheWay(dir: string): string | null {
  // The data folder itself, then each folder on the way to it, up to the first that is there.
  for (let at = dir; ; at = path.dirname(at)) {
    let stat: fs.Stats | null = null;
    try {
      stat = fs.statSync(at);
    } catch {
      // Not there (made later), or not for this user to look at (said when it is made).
    }
    if (stat?.isDirectory()) return null;
    if (stat)
      return folderSays(Object.assign(new Error('a file'), { code: at === dir ? 'EEXIST' : 'ENOTDIR' }), dir, 'made');
    if (path.dirname(at) === at) return null;
  }
}

/**
 * A data folder there that this user may not open (read and enter: another user's, mode 700, as a volume another user
 * made is), said as the data folder with what to do; null when it can be opened, or is not there yet (made at the
 * start). What reads settings.json in it asks this first when the read fails: it was "settings.json cannot be read
 * (EACCES)". Nothing is made or changed.
 */
export function folderClosed(dir: string): string | null {
  try {
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.X_OK);
    return null;
  } catch (error) {
    const code = (error as SystemError).code;
    // Not there, or not a folder: said where the folder is made (dataFolderProblem) or looked at (fileInTheWay).
    if (code !== 'EACCES' && code !== 'EPERM') return null;
    return folderSays(error, dir, 'read');
  }
}

/** A data folder that cannot be used: the sentence, and whether a setting mends it (a full disk is no setting's). */
export interface FolderProblem {
  readonly message: string;
  readonly setting: boolean;
}

/**
 * Whether the data folder can be used, checked before anything is read from it: it is made when it is not there, and
 * a file is written in it and removed (a real write: a folder of another user, a disk mounted read-only or full shows
 * here, where a mode bit would not tell). The problem, or null.
 */
export function dataFolderProblem(dir: string): FolderProblem | null {
  const problem = (error: unknown, step: 'made' | 'written'): FolderProblem => ({
    message: folderSays(error, dir, step),
    setting: (error as SystemError).code !== 'ENOSPC',
  });
  try {
    // This user's alone whatever the umask (jukecord sets 077, a command such as restore runs with its shell's): it
    // will hold the database, logins and tokens. A folder already there keeps its mode.
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (error) {
    return problem(error, 'made');
  }
  // Named for this process alone, so two starting at once do not meet in it.
  const probe = path.join(dir, `.start-${process.pid}`);
  try {
    fs.writeFileSync(probe, 'jukecord');
  } catch (error) {
    return problem(error, 'written');
  } finally {
    fs.rmSync(probe, { force: true });
  }
  return null;
}

/**
 * Whether this process may listen where it will, tried before its database is opened: each port is bound on `host`
 * as the web server binds it (Fastify's first binding, a plain listen) and let go at once. A port that cannot be had
 * rejects with the listen's own error, which startFailure says as a taken port always was; nothing has been opened
 * or brought up to date by then. A newer jukecord started on the port of an older one still running (one that holds
 * no data folder) made SQLite's queue table again under it, and found the port taken only after.
 */
export async function portsFree(host: string, ports: Iterable<number>): Promise<void> {
  for (const port of ports) {
    await new Promise<void>((resolve, reject) => {
      const server = net.createServer();
      // Taken, an address this machine does not have, a port below 1024: the listen's error, said by the caller.
      server.once('error', reject);
      // Had: given back before the next is tried, so nothing is left listening (a listen never used leaves no wait).
      server.listen({ host, port }, () => server.close(() => resolve()));
    });
  }
}

/**
 * What a port taken by a jukecord is said with: that jukecord (its version, when it says it) runs there already and is
 * stopped first; null for any other error, or when what holds the port does not answer as a jukecord within two
 * seconds (its status, or a core's health port its readiness). The taken port's own sentence offers another port,
 * which ran this one beside it: on one data folder with an older jukecord, which holds no lock of it (0.4.0).
 */
export async function jukecordThere(error: unknown, host: string, dataDir?: string): Promise<string | null> {
  const fields = error as SystemError;
  if (fields?.code !== 'EADDRINUSE' || typeof fields.port !== 'number') return null;
  const at = typeof fields.address === 'string' ? fields.address : host;
  // A listen on every address is asked on this machine's own.
  const asked = at === '0.0.0.0' ? '127.0.0.1' : at === '::' ? '::1' : at;
  const base = `http://${hostAndPort(asked, fields.port)}`;
  // Its answer at a path as JSON, or null: nothing that answers, or not in JSON.
  const answer = async (route: string): Promise<Record<string, unknown> | null> => {
    try {
      const response = await fetch(`${base}${route}`, { signal: AbortSignal.timeout(2000) });
      const json: unknown = await response.json();
      return json !== null && typeof json === 'object' ? (json as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const where = hostAndPort(at, fields.port);
  // Its status names its version and its mode, as every release's does (an edge's while its core is away does not).
  const status = await answer('/api/v1/status');
  if (typeof status?.version === 'string' && (status.mode === 'discord' || status.mode === 'browser-only')) {
    // One that holds its data folder (0.5.0 and newer) and holds not this one's runs on a data folder of its own (a
    // second release unpacked with its own JUKECORD_DATA_DIR): a port of this one's own runs both, and it was not
    // said. An older one may run on this very folder without holding it: only stopping it is safe then.
    if (dataDir !== undefined && holdsItsFolder(status.version) && !(await heldByJukecord(dataDir)))
      return `jukecord ${status.version} already runs at ${where} on another data folder: stop it, or give this one a port of its own (JUKECORD_PORT)`;
    return `jukecord ${status.version} already runs at ${where}: stop it first, then start this one`;
  }
  // Its readiness, part by part, as a core's health port and an edge answer it.
  const ready = await answer('/readyz');
  if (typeof ready?.ready === 'boolean' && typeof ready.parts === 'object' && ready.parts !== null)
    return `a jukecord already runs at ${where}: stop it first, then start this one`;
  return null;
}

// Whether a jukecord of this version holds its data folder while it runs (folder-hold.ts, since 0.5.0).
function holdsItsFolder(version: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map((part) => Number.parseInt(part, 10) || 0);
  return major > 0 || minor >= 5;
}

// Whether a jukecord holds this data folder now (folder-hold.ts, loaded only here: it opens the hold with node:sqlite).
async function heldByJukecord(dataDir: string): Promise<boolean> {
  const { holderOf } = await import('./folder-hold.ts');
  return holderOf(dataDir)?.what === 'jukecord';
}

/** What a start that failed knew: the ports it listens on, and the command that asks a running jukecord. */
export interface StartContext {
  /** JUKECORD_PORT's port, and a core's JUKECORD_INTERNAL_PORT, by port. */
  readonly ports: ReadonlyMap<number, string>;
  /** The jukecord command as the host types it here ("./jukecord", "node src/cli/main.ts"). */
  readonly command: string;
  /** The settings of where it listens whose value is the one saved from the panel or `settings set` (settings.json). */
  readonly saved?: ReadonlySet<string>;
  /** Where the host gives jukecord a value that wins over a saved one: ".env or the environment" with the launcher. */
  readonly environment?: string;
  /** The address it listens on (JUKECORD_HOST): a name only that one is blamed when it cannot be looked up. */
  readonly host?: string;
}

/**
 * The way out of a value saved from the panel or `settings set` that keeps jukecord from starting, said after the
 * sentence of what it keeps from working; empty for a setting that is not saved. Neither can change it while jukecord
 * does not start, so the start said only "set JUKECORD_PORT to a free port", which nothing reachable could do: a value
 * of the environment's (or of .env, read by the release's launcher) wins over the saved one, and works at once.
 */
export function savedWayOut(setting: string, context: StartContext | null): string {
  if (!context?.saved?.has(setting)) return '';
  return `; ${setting} is saved from the panel or settings set, which cannot change it while jukecord does not start: set it in ${context.environment ?? 'the environment'}, which wins over the saved value`;
}

/**
 * A failed start's error said as a sentence with what to do, or null for any other error (shown with its trace). The
 * context names the setting of a port, and the command to ask what holds it.
 */
export function startFailure(error: unknown, context: StartContext | null): string | null {
  if (!(error instanceof Error)) return null;
  const fields = error as SystemError;
  const port = typeof fields.port === 'number' ? fields.port : null;
  const address = typeof fields.address === 'string' ? fields.address : null;
  // The setting that names the port, by which port it was (JUKECORD_PORT unless a core's internal one).
  const setting = (port !== null ? context?.ports.get(port) : undefined) ?? 'JUKECORD_PORT';
  if (fields.syscall === 'listen' && address !== null && port !== null) {
    const where = hostAndPort(address, port);
    // Each with the way out of a value saved from the panel that brought it (savedWayOut).
    switch (fields.code) {
      case 'EADDRINUSE':
        return `${where} is in use by another program${context ? ` (another jukecord? ${context.command} status says)` : ''}; set ${setting} to a free port${savedWayOut(setting, context)}`;
      case 'EADDRNOTAVAIL':
        return `JUKECORD_HOST ${address} is not an address of this machine; 0.0.0.0 listens on all of them, 127.0.0.1 on this machine alone${savedWayOut('JUKECORD_HOST', context)}`;
      case 'EAFNOSUPPORT':
        return `this machine has no IPv6, which JUKECORD_HOST ${address} asks for; 0.0.0.0 listens on every IPv4 address${savedWayOut('JUKECORD_HOST', context)}`;
      case 'EACCES':
      case 'EPERM':
        return `port ${port} is one only the system's administrator may open (below 1024); set ${setting} to 1024 or above${savedWayOut(setting, context)}`;
    }
  }
  // A JUKECORD_HOST that is a name nothing can look up (a typing mistake, no name server answering): listen asked for
  // its addresses first. It ended on Node's stack trace. Only that name: any other one that could not be looked up
  // (discord.com, a database's) was said as JUKECORD_HOST too.
  const named = typeof fields.hostname === 'string' ? fields.hostname : null;
  if (
    fields.syscall === 'getaddrinfo' &&
    (fields.code === 'ENOTFOUND' || fields.code === 'EAI_AGAIN') &&
    (context?.host === undefined || named === null || named === context.host)
  ) {
    const name = named ?? 'its name';
    return `JUKECORD_HOST ${name} names nothing this machine can look up; write one of its addresses (0.0.0.0 listens on all of them, 127.0.0.1 on this machine alone)${savedWayOut('JUKECORD_HOST', context)}`;
  }
  const file = typeof fields.path === 'string' ? fields.path : null;
  switch (fields.code) {
    case 'ENOSPC': {
      const free = file ? freeSpace(path.dirname(file)) : null;
      return `the disk is full${file ? ` (writing ${file}${free ? `, ${free}` : ''})` : ''}; free some space and start jukecord again`;
    }
    case 'EACCES':
    case 'EPERM':
      if (file === null) return null;
      return `the user ${thisUser()} may not use ${file}; give it to that user (chown), or set JUKECORD_DATA_DIR to a folder it can write`;
    case 'EROFS':
      if (file === null) return null;
      return `${file} is on a disk mounted read-only; set JUKECORD_DATA_DIR to a folder on one jukecord can write`;
  }
  return null;
}

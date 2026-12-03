#!/usr/bin/env node
/**
 * The `jukecord` command: everything the panel does, from a terminal, through the HTTP API.
 *
 *   jukecord np                     what is playing
 *   jukecord add <address|words>    add to the queue
 *   jukecord --help                 every command
 *
 * Where it connects: --url or JUKECORD_URL, else the jukecord of this machine where it listens (JUKECORD_HOST and
 * JUKECORD_PORT, the values saved from the panel, or where the jukecord that holds the data folder says it listens;
 * 127.0.0.1:8795 by default). How it logs in:
 * JUKECORD_TOKEN or --token, else the host token in the data directory (JUKECORD_DATA_DIR, default ./data), which is
 * how `./jukecord <command>` works with no setup; the host token goes only to localhost and to this machine's own
 * addresses written as such. Which server: --guild or JUKECORD_GUILD, else the only one there is.
 *
 * Exit codes: 0 done, 1 jukecord refused (the message says why), 2 a typing mistake, 3 jukecord did not answer, 4
 * jukecord said to try again later (a rate, a busy moment: an answer with Retry-After). Under --json a failure is said
 * as JSON too, on stderr: {"error":{"code","message"}}, with the API's code, or usage or unreachable.
 */
// First of all: an older Node.js than jukecord needs is told so and stops here, before any other module runs.
import '../node-version.ts';
// Then the first name of a .env saved with a byte-order mark, put back under itself before anything reads it.
import '../env-mark.ts';
// Then Node's notices about experimental features left out, before a module below loads one (node:sqlite).
import './quiet.ts';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { readAuthorities, trustAuthorities, withAuthorityHint } from '../authorities.ts';
import type { Holder } from '../folder-hold.ts';
import { clusterLinkNote, commandWord, everyAddress, helpCommand, startCommand } from '../reach.ts';
import { definition } from '../settings/definitions.ts';
import type { FileSettings } from '../settings/file.ts';
import { rulesFor, savedOf, sourceOf } from '../settings/layers.ts';
import { quietWhenReaderGoes } from '../util/pipes.ts';
import { VERSION } from '../version.ts';
import { API, API_PREFIX, OPERATIONS, type OperationName, type OperationSpec } from '../web/api.ts';
import { readLogs } from '../web/logs.ts';
import { type FieldSchema, GuildId, misfit } from '../web/schemas.ts';
import { COMMANDS, type Command, needsGuild, type Request, UsageError, type Words } from './commands.ts';

/** Something the API said no to, with its code, and in how many seconds to ask again when it said (Retry-After). */
class ApiError extends Error {
  override name = 'ApiError';
  readonly code: string;
  readonly retryAfter: number | null;
  constructor(code: string, message: string, retryAfter: number | null = null) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** jukecord could not be reached; `refused` when nothing listened there (the connection was refused). */
class Unreachable extends Error {
  override name = 'Unreachable';
  readonly refused: boolean;
  /** Why, as the connection said it ("connect ECONNREFUSED 127.0.0.1:8795"). */
  readonly reason: string;
  /**
   * The settings saved from the panel or `settings set` that gave the address, when nothing was asked there: no
   * jukecord holds the data folder, so none runs at it (see attempt in run). Empty when the connection was tried.
   */
  readonly saved: readonly string[];
  constructor(message: string, refused = false, reason = message, saved: readonly string[] = []) {
    super(message);
    this.refused = refused;
    this.reason = reason;
    this.saved = saved;
  }
}

/** How long a command waits for a jukecord that is starting here (it holds its data folder, and does not answer yet). */
export const STARTING_WAIT_MS = 30_000;

// Whether an address is this machine's own (where the data folder of the jukecord it reaches is this one's too).
function local(url: string): boolean {
  try {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

// The line a jukecord logs once its panel and API answer (main.ts): what comes after it is no part of its start.
const UP = /^the panel and the API are up/;

// What a jukecord that is starting said last that went wrong, since it started (`since`; null: in its last run of
// the log): a database that does not answer yet, a setting refused. Only its start's: a warning logged after it said
// it was up (a track that could not be played, minutes later) was quoted as why it was "still starting". Null when its
// start said nothing of the kind.
function lastTrouble(dataDir: string, since: number | null): string | null {
  const from = since === null ? '' : new Date(since).toISOString();
  // The newest records of its run, oldest first (ISO times in UTC compare as text in time order).
  const records = readLogs(path.join(dataDir, 'logs'), { limit: 200, level: 'info' }, 1).filter(
    (record) => record.time >= from,
  );
  // Up to the line that says it was up, when it said so: its start ends there.
  const up = records.findLastIndex((record) => UP.test(record.msg));
  const start = up >= 0 ? records.slice(0, up) : records;
  const record = start.findLast((record) => record.level === 'warn' || record.level === 'error');
  if (!record) return null;
  const fields = record.fields as { reason?: unknown; error?: { message?: unknown } };
  const reason = typeof fields.reason === 'string' ? fields.reason : fields.error?.message;
  return `${record.msg}${typeof reason === 'string' ? ` (${reason})` : ''}`;
}

/**
 * Where a jukecord that runs on this data folder listens, when that is not where the command asked (another port, or
 * another address than every address or this one): its own address to ask, or null when it listens where asked (or
 * its hold does not say). The command waited half a minute for such a jukecord to "start", then quoted its log.
 */
export function listensElsewhere(listen: string | null, url: string): { listen: string; address: string } | null {
  if (!listen) return null;
  // "host:port", an IPv6 host in brackets ("[::]:8795"), as main.ts writes it (reach.ts hostAndPort).
  const parts = /^\[(.+)\]:(\d+)$/.exec(listen) ?? /^([^:]+):(\d+)$/.exec(listen);
  if (!parts) return null;
  const [, host = '', port = ''] = parts;
  // Port 0 is one the system picks, which the hold cannot say: where it listens is not known.
  if (port === '0') return null;
  let asked: URL;
  try {
    asked = new URL(url);
  } catch {
    return null;
  }
  // The port asked, its scheme's own when the address names none.
  const askedPort = asked.port || (asked.protocol === 'https:' ? '443' : '80');
  const askedHost = asked.hostname.replace(/^\[|\]$/g, '');
  // Listening on every address answers at any of this machine's; on the loopback, at localhost too.
  const every = host === '0.0.0.0' || host === '::';
  const same = every || host === askedHost || (askedHost === 'localhost' && (host === '127.0.0.1' || host === '::1'));
  if (port === askedPort && same) return null;
  // Its own address to give the command: this machine's loopback where it listens on every address.
  const reachable = every ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host;
  return { listen, address: `http://${reachable}:${port}` };
}

/**
 * Options that take a value, and the switches; anything else starting with -- is a typing mistake. Every option a
 * command's usage names is one of them (tests/integration/cli.test.ts checks each usage against both).
 */
export const VALUED: ReadonlySet<string> = new Set([
  'url',
  'token',
  'guild',
  'limit',
  'level',
  'component',
  'days',
  'scope',
  'year',
  'month',
  'format',
  // A test's certificate authorities not saved yet (a PEM file), and a database's password apart from its address.
  'ca',
  'password',
]);
export const SWITCHES: ReadonlySet<string> = new Set([
  'json',
  'help',
  'version',
  'next',
  'last',
  'synced',
  'after-track',
  'replace',
  // session end --all: every login at once.
  'all',
]);

// What people type from Discord's names, to the command it means here.
const ALIASES: readonly (readonly [readonly string[], readonly string[]])[] = [
  [['dj', 'show'], ['settings']],
  [
    ['dj', 'clear'],
    ['dj', 'none'],
  ],
  [['playlist', 'list'], ['playlists']],
  [['likes', 'show'], ['likes']],
  [['likes', 'remove'], ['unlike']],
  // The guides' word for logging in, which the front door and the release's launcher take (and open a browser with):
  // a login link from the command itself too, from source or in a container, where it was "no command".
  [['open'], ['link']],
];

/** Splits the command line into options and words. "--name value" and "--name=value" both work. */
export function parseLine(argv: readonly string[]): Words {
  const args: string[] = [];
  const flags = new Map<string, string | true>();
  for (let index = 0; index < argv.length; index += 1) {
    const word = argv[index] ?? '';
    if (word === '--') {
      // Everything after -- is words, even if it starts with dashes (a search for "--help").
      args.push(...argv.slice(index + 1));
      break;
    }
    if (!word.startsWith('--') || word === '--') {
      args.push(word);
      continue;
    }
    const [name = '', value] = word.slice(2).split(/=(.*)/s);
    if (value !== undefined) flags.set(name, value);
    else if (VALUED.has(name) && index + 1 < argv.length) flags.set(name, argv[++index] ?? '');
    else flags.set(name, true);
  }
  return { args, flags };
}

/**
 * "jukecord stop --after-track" as people say it: the stop-after command. The option means nothing to any other
 * command, which is told so (as for a mistyped option) by leaving it in place for that check.
 */
export function afterTrack(words: Words): Words {
  if (words.args[0] !== 'stop' || !words.flags.has('after-track')) return words;
  // A switch takes no value ("--after-track=off" turned the stop on): left in place, for the check of options to say.
  if (words.flags.get('after-track') !== true) return words;
  const flags = new Map(words.flags);
  flags.delete('after-track');
  return { args: ['stop-after', ...words.args.slice(1)], flags };
}

/** Finds the command the words start with (the longest name wins: "playlist save" over a "playlist"). */
export function findCommand(
  typed: readonly string[],
): { operation: OperationName; command: Command; rest: string[] } | null {
  // Discord's names ("dj show", "playlist list") mean the commands that do the same here.
  const alias = ALIASES.find(([from]) => from.every((word, index) => typed[index] === word));
  const args = alias ? [...alias[1], ...typed.slice(alias[0].length)] : typed;
  let best: { operation: OperationName; command: Command; rest: string[] } | null = null;
  for (const operation of OPERATIONS) {
    const command = COMMANDS[operation];
    const name = command.name.split(' ');
    if (
      name.every((part, index) => args[index] === part) &&
      (!best || name.length > best.command.name.split(' ').length)
    ) {
      best = { operation, command, rest: args.slice(name.length) };
    }
  }
  // "version" is what people try first.
  if (!best && args[0] === 'version') return { operation: 'status', command: COMMANDS.status, rest: args.slice(1) };
  return best;
}

/**
 * One command's help: how it is typed, and what it does. `word` is the command as its host types it (commandWord:
 * ./jukecord with the front door and the programs), where a bare jukecord was written.
 */
export function commandHelp(command: Command, word = commandWord()): string {
  // A command without arguments has no space after its name.
  const typed = command.usage ? `${command.name} ${command.usage}` : command.name;
  return `Usage: ${word} ${typed}\n  ${command.summary}`;
}

/**
 * The commands of a group, for words that are the start of several command names and no command of their own
 * ("playlist" for playlist save, load ...; "token" for token list, create, revoke); none for any other words.
 */
export function groupOf(typed: readonly string[]): OperationName[] {
  if (typed.length === 0) return [];
  const start = `${typed.join(' ')} `;
  return OPERATIONS.filter((operation) => COMMANDS[operation].name.startsWith(start));
}

/** A group's help: how its commands are typed (`word`: as commandHelp's), then each with its arguments and what it does. */
export function groupHelp(
  typed: readonly string[],
  operations: readonly OperationName[],
  word = commandWord(),
): string {
  // The words after the group's name, as the choice to make: "playlist <save|load|...> ...", each once ("ca",
  // "ca import" and "ca remove" made "ca|ca|ca").
  const choices = [...new Set(operations.map((operation) => COMMANDS[operation].name.split(' ')[typed.length]))];
  return [`Usage: ${word} ${typed.join(' ')} <${choices.join('|')}> ...`, ...listing(operations)].join('\n');
}

// Commands with their arguments and summaries in two columns while they fit an 80-column terminal; a long command
// line puts its summary on the next line.
function listing(operations: readonly OperationName[]): string[] {
  const width = Math.max(
    ...operations.map((operation) => COMMANDS[operation].name.length + COMMANDS[operation].usage.length),
  );
  const column = Math.min(width + 2, 34);
  const lines: string[] = [];
  for (const operation of operations) {
    const command = COMMANDS[operation];
    const left = `${command.name}${command.usage ? ` ${command.usage}` : ''}`;
    if (left.length + 2 <= column) lines.push(`  ${left.padEnd(column)}${command.summary}`);
    else lines.push(`  ${left}`, `  ${' '.repeat(column)}${command.summary}`);
  }
  return lines;
}

// How many words a command takes after its name: as many as its usage names (its options are not words), or any number
// where they are one text or it says so ("...").
function mostWords(command: Command): number {
  if (command.joined || command.usage.includes('...')) return Number.POSITIVE_INFINITY;
  return command.usage.replace(/\[--[^\]]*\]/g, '').match(/<[^>]*>|\[[^\]]*\]/g)?.length ?? 0;
}

// The refusal of more words than a command takes, with what was likely meant where a word reads as an argument: "stop
// after" stopped the music at once, "skip 3" skipped one track instead of playing the third, "link read" made a link
// that logs its browser in as the host, and "remove 1 2" removed one track. The commands named as `word` types them
// (see commandHelp).
function tooManyWords(operation: OperationName, rest: readonly string[], most: number, word: string): UsageError {
  if (most > 0) {
    const left = rest.slice(most).join(' ');
    return new UsageError(`takes ${most === 1 ? 'one word' : `${most} words`}: "${left}" is left over`);
  }
  const hint =
    operation === 'stop' && rest[0] === 'after'
      ? ` (to stop when this track ends: ${word} stop-after)`
      : operation === 'skip' && /^\d+$/.test(rest[0] ?? '')
        ? ` (to play number ${rest[0]} now: ${word} jump ${rest[0]})`
        : operation === 'settings'
          ? ` (${word} settings shows the server’s; the host’s are ${word} settings list, get, set and reset)`
          : operation === 'login-link' && /^(read|control|admin)$/.test(rest[0] ?? '')
            ? ` (${word} link --scope ${rest[0]})`
            : operation === 'listen-link-create' && /^\d+$/.test(rest[0] ?? '')
              ? ` (${word} share --days ${rest[0]})`
              : '';
  return new UsageError(`takes ${COMMANDS[operation].usage ? 'options only' : 'nothing after it'}${hint}`);
}

// Checks the options typed for a command against what the API takes for them, so a wrong one is said in the option's
// own words, before jukecord is asked (the API's own answer named the validator's path, four times over).
function checkOptions(operation: OperationName, request: Request, flags: ReadonlyMap<string, string | true>): void {
  const spec: OperationSpec = API[operation];
  const fields = (spec.query?.properties ?? {}) as Record<string, FieldSchema>;
  for (const [name, value] of Object.entries(request.query ?? {})) {
    // Only what was typed: the command fills some fields itself (the time zone of the statistics).
    if (!flags.has(name)) continue;
    const problem = misfit(fields[name], value);
    if (problem) throw new UsageError(`--${name} ${problem}`);
  }
}

/** The help text: every command with its arguments, grouped as the API document groups them (`word`: as commandHelp's). */
export function helpText(word = commandWord()): string {
  const lines = [
    'jukecord: one queue, heard in a Discord voice channel and in the browser.',
    '',
    `Usage: ${word} [--url URL] [--token TOKEN] [--guild ID] [--json] <command>`,
    '',
    ...listing(OPERATIONS),
  ];
  lines.push(
    '',
    'A setting is named by its variable (JUKECORD_LOG_LEVEL), or without the prefix (log-level).',
    '',
    `The database itself, from here (also while jukecord is stopped; ${word} help db says more):`,
    '  db status [<address>]             The database: kind, version, schema, size, round trip',
    '  db copy <from> [<to>] [--replace] Every row of one database into another',
    '  restore <file>                    Put a backup back, while jukecord is stopped',
    '',
    'Settings: JUKECORD_URL, JUKECORD_TOKEN, JUKECORD_GUILD (or the options above).',
    'Without a token, the host token in the data directory is used, for localhost and this machine’s own IP addresses.',
  );
  return lines.join('\n');
}

/** Talks to one jukecord with one token. */
export class Client {
  private readonly base: string;
  private readonly token: string | null;
  // Why nothing is asked at this address at all (no jukecord runs there, see attempt in run), or null.
  private readonly absent: Unreachable | null;

  constructor(base: string, token: string | null, absent: Unreachable | null = null) {
    this.base = base.replace(/\/+$/, '');
    this.token = token;
    this.absent = absent;
  }

  /** Calls an operation with its request; returns the JSON answer or throws ApiError / Unreachable. */
  async call(operation: OperationName, request: Request): Promise<unknown> {
    // Said where the command would first ask, so a typing mistake found before it is still said as one.
    if (this.absent) throw this.absent;
    const spec: OperationSpec = API[operation];
    // Path parameters are filled in by name and escaped (a playlist called "a/b" stays one segment).
    const pathname = spec.path.replace(/\{(\w+)\}/g, (_match, name: string) => {
      const value = request.params?.[name];
      if (value === undefined) throw new UsageError(`missing ${name}`);
      return encodeURIComponent(String(value));
    });
    const query = new URLSearchParams(
      Object.entries(request.query ?? {}).map(([key, value]) => [key, String(value)] as [string, string]),
    ).toString();
    const url = `${this.base}${API_PREFIX}${pathname}${query ? `?${query}` : ''}`;
    const headers: Record<string, string> = {};
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    // A body only for operations that take one: Fastify refuses a JSON content type with an empty body.
    let body: string | undefined;
    if (spec.body) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(request.body ?? {});
    }
    let response: Response;
    try {
      // Lookups (yt-dlp) can take a while: a hundred of an imported list or a link from another service, three at a
      // time, take about a minute; three minutes cover them.
      response = await fetch(url, {
        method: spec.method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(180_000),
      });
    } catch (error) {
      // The cause (fetch wraps it), with a certificate from an authority of the host's own said in jukecord's setting.
      const said =
        error instanceof Error
          ? withAuthorityHint(error.cause instanceof Error ? error.cause.message : error.message, error)
          : String(error);
      // https:// to a port that speaks plain HTTP: OpenSSL's own line ("...:wrong version number:...") said nothing.
      const reason = /wrong version number|packet length too long/i.test(said)
        ? 'it speaks plain HTTP there: write the address with http://'
        : said;
      // Nothing listening there (refused): a jukecord that is starting looks like that until its port is open.
      const refused = (error as { cause?: { code?: unknown } } | null)?.cause?.code === 'ECONNREFUSED';
      throw new Unreachable(`jukecord is not answering at ${this.base} (${reason})`, refused, reason);
    }
    const text = await response.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      throw new ApiError('invalid', `jukecord answered ${response.status} with something that is not JSON`);
    }
    if (!response.ok) {
      const error = (json as { error?: { code?: string; message?: string } } | null)?.error;
      // "Try again later" comes with Retry-After (a rate, a busy moment), which the exit code tells apart.
      const later = Number(response.headers.get('retry-after'));
      throw new ApiError(
        error?.code ?? String(response.status),
        error?.message ?? `HTTP ${response.status}`,
        Number.isFinite(later) && later > 0 ? later : null,
      );
    }
    return json;
  }
}

// An option given with a value; one given empty counts as not given.
function given(flags: ReadonlyMap<string, string | true>, name: string): string | null {
  const value = flags.get(name);
  return typeof value === 'string' && value ? value : null;
}

// A variable that is empty counts as unset, as the guides say and as a copied .env.example has every default (NAME=);
// `??` alone kept the empty text and sent every command to port 80. Spaces around a value do not count.
function set(env: NodeJS.ProcessEnv, name: string): string | null {
  return env[name]?.trim() || null;
}

/** Where jukecord listens on this machine, as the command finds it when it is named no address. */
export interface Listening {
  /** The address it listens on (0.0.0.0 for every one), and its port, as their settings write them. */
  readonly host: string;
  readonly port: string;
  /** The settings whose value saved in settings.json (from the panel, or `settings set`) gave them. */
  readonly saved: readonly string[];
}

/** What the command knows of the jukecord on this machine; without it, the environment and the defaults alone. */
export interface Known {
  /** Who holds the data folder (folder-hold.ts): a jukecord that runs or starts there says where it listens. */
  readonly holder?: Holder | null;
  /** The settings saved in the data folder's settings.json, as jukecord reads them at its start. */
  readonly saved?: FileSettings;
}

/** An address, or a port, the command is given that it cannot connect to; said as a typing mistake, naming it. */
export class SettingMistake extends Error {
  override name = 'SettingMistake';
}

// Why an address the command is named cannot be connected to (fetch said "Invalid URL" of it, or failed on it with no
// word of why), or null when it can: an http:// or https:// address, as the panel's is.
function urlProblem(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return `"${text}" is not an address (http://127.0.0.1:8795, say)`;
  }
  return url.protocol === 'http:' || url.protocol === 'https:'
    ? null
    : `"${text}" is not an http:// or https:// address`;
}

// The port as jukecord's start takes it (config.ts reads JUKECORD_PORT by the same rule): a whole number within the
// settings table's limits; why not, in the words the start says it with, or null when it is one.
function portProblem(text: string): string | null {
  // Only plain digits: "88O3" (a letter O) or "1e4" are typing mistakes, not numbers.
  if (!/^\d+$/.test(text)) return `"${text}" is not a whole number`;
  const { min, max } = definition('JUKECORD_PORT');
  const value = Number(text);
  return value < Number(min) || value > Number(max) ? `${value} is outside ${min}-${max}` : null;
}

// Where a hold's row says its jukecord listens ("127.0.0.1:8795", "[::]:8795", as hostAndPort writes it), as an
// address and a port; null for a row that says nothing usable (a test's port 0, or no port).
function heldAt(listen: string): { host: string; port: string } | null {
  const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/.exec(listen);
  if (!match || portProblem(match[3] ?? '') !== null) return null;
  return { host: match[1] ?? match[2] ?? '', port: match[3] ?? '' };
}

/**
 * Where jukecord listens on this machine, for a command named no address: each of the address and the port as
 * jukecord reads it at its start (src/settings/start.ts), the environment's (JUKECORD_HOST, JUKECORD_PORT) over the
 * value saved in settings.json (the panel's Server and network sheet, `settings set`) over the default. A jukecord that
 * holds the data folder (one that runs, or is starting) says where it listens, which is taken over a saved value: one
 * saved for the next restart is not where it runs yet. Every command looked at the default port alone, so after the
 * port was changed from the panel and jukecord restarted, none of them found it again.
 */
export function listening(env: NodeJS.ProcessEnv, known: Known = {}): Listening {
  // The saved values by the rules of this process's role: a split's services take settings.json's from their
  // environment alone, as their start does.
  const rules = rulesFor(env);
  const layers = { file: known.saved ?? new Map(), database: new Map() };
  // Where the jukecord that holds the data folder listens, from its hold's row (a restore's listens nowhere).
  const held = known.holder?.what === 'jukecord' && known.holder.listen ? heldAt(known.holder.listen) : null;
  const saved: string[] = [];
  // One setting's text: the environment's, else the running jukecord's, else the saved one, else none. A value its
  // rules refuse (`problem`) is the environment's mistake, said as such (it was "Invalid URL", naming nothing), and
  // a saved one jukecord's start leaves out (written by hand), as the start does.
  const text = (name: string, running: string | null, problem: (value: string) => string | null): string | null => {
    const fromEnvironment = set(env, name);
    if (fromEnvironment !== null) {
      const wrong = problem(fromEnvironment);
      if (wrong !== null) throw new SettingMistake(`${name}: ${wrong}`);
      return fromEnvironment;
    }
    if (running !== null) return running;
    const setting = definition(name);
    if (sourceOf(setting, env, layers, rules).kind !== 'saved') return null;
    const value = savedOf(setting, layers)?.value?.trim() ?? '';
    if (value === '' || problem(value) !== null) return null;
    saved.push(name);
    return value;
  };
  const host = text('JUKECORD_HOST', held?.host ?? null, () => null) ?? definition('JUKECORD_HOST').default;
  const port = text('JUKECORD_PORT', held?.port ?? null, portProblem);
  return { host: host ?? '127.0.0.1', port: port ?? definition('JUKECORD_PORT').default ?? '8795', saved };
}

// The address the command reaches a jukecord at that listens on `host`: this machine's loopback for every address
// (0.0.0.0, ::), as 127.0.0.1, the default, is reached; any other address or name as it is, IPv6 in brackets.
function reachable(host: string): string {
  if (everyAddress(host)) return '127.0.0.1';
  return net.isIPv6(host) ? `[${host}]` : host;
}

/**
 * Where the CLI connects: the option, JUKECORD_URL, or else where jukecord listens on this machine (see listening).
 * One it cannot connect to throws SettingMistake, naming what gave it.
 */
export function address(flags: ReadonlyMap<string, string | true>, env: NodeJS.ProcessEnv, known: Known = {}): string {
  const option = given(flags, 'url');
  const named = option ?? set(env, 'JUKECORD_URL');
  if (named !== null) {
    const problem = urlProblem(named);
    if (problem !== null) throw new SettingMistake(`${option !== null ? '--url' : 'JUKECORD_URL'}: ${problem}`);
    return named;
  }
  const found = listening(env, known);
  return `http://${reachable(found.host)}:${found.port}`;
}

/** How the command tells this machine's own addresses from another's (tests give their own). */
export interface Here {
  /** This machine's network interfaces, as os.networkInterfaces() gives them. */
  readonly interfaces: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
}

/** This machine, as it is. */
export const HERE: Here = { interfaces: () => os.networkInterfaces() };

/** Where an address leads, for the host token: there alone when it is this machine. */
export type Destination = 'this machine' | 'another machine' | 'a name';

/**
 * Where an address leads, as far as no lookup can turn it: this machine for the loopback (127.0.0.0/8, ::1) and an
 * address of one of its network interfaces, written as such, and for localhost (the hosts file's, which no one outside
 * sets); another machine for any other address written as such; a name for any other name, whatever it resolves to.
 * The host token, this jukecord's admin login, goes to this machine only: it went to whatever address the command was
 * aimed at, so a jukecord on another machine, or anyone on the way over plain http, had it. A name is not looked up to
 * find out: whoever answers for it could answer this machine to that lookup, and another to the connection's own.
 */
export function destination(url: string, here: Here = HERE): Destination {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    // Nothing to connect to: nothing is sent.
    return 'another machine';
  }
  // localhost, by its name (the URL has it in small letters whatever was typed).
  if (host === 'localhost') return 'this machine';
  // An IPv6 address comes in brackets.
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  const family = net.isIP(bare);
  if (family === 0) return 'a name';
  // The loopback, and each address of this machine's interfaces; an IPv4 one is matched in IPv6's writing of it too
  // (::ffff:127.0.0.1).
  const mine = new net.BlockList();
  mine.addSubnet('127.0.0.0', 8, 'ipv4');
  mine.addAddress('::1', 'ipv6');
  let interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {};
  try {
    interfaces = here.interfaces();
  } catch {
    // A system that does not say its interfaces (a sandbox that forbids asking): the loopback alone is known as own.
  }
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      try {
        mine.addAddress(entry.address, entry.family === 'IPv6' ? 'ipv6' : 'ipv4');
      } catch {
        // An address the list cannot take (none that Node gives): left out, so it counts as another machine's.
      }
    }
  }
  return mine.check(bare, family === 6 ? 'ipv6' : 'ipv4') ? 'this machine' : 'another machine';
}

/** Where the CLI connects and with what, from the options and the environment (and `known`, as address takes it). */
export function connection(
  flags: ReadonlyMap<string, string | true>,
  env: NodeJS.ProcessEnv,
  here: Here = HERE,
  known: Known = {},
): {
  url: string;
  token: string | null;
  /** The data folder looked in for the host token, when no token was given: a refusal names it. */
  folder: string | null;
  /** Where the host token was not sent, no token given: another machine, or a name; null when it was looked for. */
  withheld: Exclude<Destination, 'this machine'> | null;
} {
  const url = address(flags, env, known);
  const token = given(flags, 'token') ?? set(env, 'JUKECORD_TOKEN');
  // A token given goes where the command is aimed: the host gave both.
  if (token) return { url, token, folder: null, withheld: null };
  // None given: the host token, this jukecord's admin login, for this machine alone.
  const goes = destination(url, here);
  if (goes !== 'this machine') return { url, token: null, folder: null, withheld: goes };
  // The host token, readable by the user jukecord runs as (inside the container, the same user as the CLI).
  const folder = path.resolve(set(env, 'JUKECORD_DATA_DIR') ?? 'data');
  let hostToken: string | null;
  try {
    hostToken = fs.readFileSync(path.join(folder, 'host-token'), 'utf8').trim() || null;
  } catch {
    hostToken = null;
  }
  return { url, token: hostToken, folder, withheld: null };
}

/**
 * Runs one command line; returns the exit code. Output goes through `print` (tests catch it). `startingMs` is how long
 * it waits for a jukecord that is starting here (tests shorten it), `here` how it tells this machine's own addresses
 * (tests give their own).
 */
export async function run(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  print: (text: string, error?: boolean) => void,
  startingMs = STARTING_WAIT_MS,
  here: Here = HERE,
): Promise<number> {
  // -h is --help, as in most commands: as an option only, before any "--" (after it, "-h" is something to search for).
  const end = argv.indexOf('--');
  const words = afterTrack(
    parseLine(argv.map((word, index) => (word === '-h' && (end < 0 || index < end) ? '--help' : word))),
  );
  if (words.flags.has('version')) {
    print(`jukecord ${VERSION}`);
    return 0;
  }
  // The command as its host types it where it runs, for the usage lines and hints that name one of its commands.
  const word = commandWord(env);
  // The database's own commands (jukecord db ...): run here on the database itself, not through jukecord's API, so they
  // work while it is stopped. Their module (and the drivers) are loaded only for them.
  if (words.args[0] === 'db' || (words.args[0] === 'help' && words.args[1] === 'db')) {
    const { runDatabaseCommand } = await import('./db.ts');
    const asked = words.args[0] === 'help' || words.flags.has('help');
    const flags = new Map(words.flags);
    flags.delete('help');
    return runDatabaseCommand(asked ? ['help'] : words.args.slice(1), flags, env, print);
  }
  // A typing mistake found before anything is asked: as JSON under --json too (code "usage"), as the later ones are.
  const mistake = (message: string): number => {
    print(
      words.flags.has('json') ? JSON.stringify({ error: { code: 'usage', message } }, null, 2) : `jukecord: ${message}`,
      true,
    );
    return 2;
  };
  // Putting a backup back (jukecord restore <file>): on the data folder and the database themselves, as the db commands
  // are, while jukecord is stopped (it is refused while one runs there).
  if (words.args[0] === 'restore' || (words.args[0] === 'help' && words.args[1] === 'restore')) {
    const { runRestore, restoreHelp } = await import('./restore.ts');
    if (words.args[0] === 'help' || words.flags.has('help')) {
      print(restoreHelp(word));
      return 0;
    }
    // It takes the file alone: any option is a typing mistake.
    const option = [...words.flags.keys()][0];
    if (option !== undefined) return mistake(`there is no option --${option} for restore`);
    return runRestore(words.args.slice(1), env, print);
  }
  // One command's help: "help add", or "add --help".
  const asked = words.args[0] === 'help' ? words.args.slice(1) : words.flags.has('help') ? words.args : [];
  if (asked.length > 0) {
    const found = findCommand(asked);
    // A group's name alone ("help playlist"): its commands, which "there is no command" hid.
    const group = groupOf(asked);
    if (!found && group.length > 0) {
      print(groupHelp(asked, group, word));
      return 0;
    }
    if (!found) return mistake(`there is no command "${asked.join(' ')}" (see ${helpCommand(env)})`);
    // A command that is also a group's name ("help settings": the server's, and the host's settings list ...): its
    // own help, then its group's.
    const both = found.rest.length === 0 && group.length > 0;
    print(
      both
        ? `${commandHelp(found.command, word)}\n\n${groupHelp(asked, group, word)}`
        : commandHelp(found.command, word),
    );
    return 0;
  }
  // Nothing typed, or help asked for.
  if (words.flags.has('help') || words.args[0] === 'help' || (words.args.length === 0 && words.flags.size === 0)) {
    print(helpText(word));
    return words.args.length === 0 && !words.flags.has('help') ? 2 : 0;
  }
  // A mistyped option is said at once, not silently left out ("--jsno"); so is one that needs a value and has none.
  for (const [name, value] of words.flags) {
    // --after-track belongs to "stop" alone (afterTrack took it from there); anywhere else it is a mistake.
    if (!VALUED.has(name) && (!SWITCHES.has(name) || (name === 'after-track' && words.args[0] !== 'stop')))
      return mistake(`there is no option --${name} (see ${helpCommand(env)})`);
    if (VALUED.has(name) && (value === true || value === '')) return mistake(`--${name} needs a value`);
    if (SWITCHES.has(name) && value !== true) return mistake(`--${name} takes no value`);
  }
  // Options alone ("--guild 1000..."): what is missing, where the whole help came with no word of why.
  if (words.args.length === 0) return mistake(`say which command (see ${helpCommand(env)})`);
  const found = findCommand(words.args);
  if (!found) {
    // A group's name with no command of it ("jukecord token"): which ones there are, as the mistake it is.
    const group = groupOf(words.args);
    if (group.length > 0) {
      const lines = groupHelp(words.args, group, word).split('\n').slice(1);
      // Under --json the message alone; the list is for people.
      if (words.flags.has('json')) return mistake(`${words.args.join(' ')}: say which one`);
      print([`jukecord ${words.args.join(' ')}: say which one`, ...lines].join('\n'), true);
      return 2;
    }
    // The help as it is asked for where the command runs: ./jukecord help with the front door and the programs.
    return mistake(`there is no command "${words.args.join(' ')}" (see ${helpCommand(env)})`);
  }
  const { operation, command, rest } = found;
  // An address or a port the command is given that it cannot connect to is said as the mistake it is, naming the
  // option or the setting, before anything is asked (a letter O in JUKECORD_PORT was "Invalid URL" from the
  // connection).
  try {
    address(words.flags, env);
  } catch (error) {
    if (error instanceof SettingMistake) return mistake(error.message);
    throw error;
  }
  // Who holds the data folder (folder-hold.ts) and what settings.json saved (settings/file.ts), loaded only here: both
  // reach node:sqlite, and Node's notice about that experimental feature is left out (quiet.ts) only for what loads
  // after the command's own modules.
  const { heldBefore, holderOf } = await import('../folder-hold.ts');
  const { readSettingsFile } = await import('../settings/file.ts');
  // Whether the command is named where jukecord is (--url, JUKECORD_URL); else it finds the one on this machine.
  const named = given(words.flags, 'url') !== null || set(env, 'JUKECORD_URL') !== null;
  // Where the command connects, found again at each try (see attempt): a jukecord that starts meanwhile takes its data
  // folder and says where it listens.
  let url = '';
  // jukecord's refusal of a change of the database's address names the move with a bare jukecord, as the API's words
  // do ("jukecord settings move-database <address>"): said as the command is typed here (./jukecord with the front
  // door and the programs). The panel offers only the move, so the API's words stay as they are.
  // A move refused where nothing would start jukecord again names the copy ("jukecord db copy") at its end, said as
  // it is typed here too.
  const typedHere = (message: string): string =>
    message
      .replace('jukecord settings move-database', () => `${word} settings move-database`)
      .replace(/jukecord db copy$/, () => `${word} db copy`);
  // Under --json a failure is said as JSON as well, with its code, on stderr; the exit code is the same.
  const json = words.flags.has('json');
  const failed = (code: string, message: string, text: string): void => {
    print(json ? JSON.stringify({ error: { code, message } }, null, 2) : text, true);
  };
  // A jukecord on this machine that is starting (it holds its data folder, its port is not open yet: a split's edge
  // just after `up -d`, a database waited for) is waited for a while, the command said once, then run when it answers;
  // still not answering, it is said to be starting, with what its log said last. Nothing was sent while the connection
  // was refused, so the command is run again from its start, with what the standard input gave the first try (it is
  // read once and kept, see readImport).
  const dataDir = path.resolve(env.JUKECORD_DATA_DIR?.trim() || 'data');
  // What the command knows of the jukecord here, for one try: who holds its data folder, and the settings it saved
  // (none when settings.json cannot be read: jukecord's start says why, and the defaults are where it would be).
  const knownHere = (): Known => {
    if (named) return {};
    let saved: FileSettings;
    try {
      saved = readSettingsFile(dataDir);
    } catch {
      saved = new Map();
    }
    return { holder: holderOf(dataDir), saved };
  };
  const until = Date.now() + startingMs;
  let waited = false;
  // Whether a start a moment old was given its moment to take its data folder (see the refusal below), once.
  let graced = false;
  for (;;) {
    const code = await attempt();
    if (code !== null) return code;
    waited = true;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  // One run of the command: its exit code, or null to run it again once a starting jukecord has had a moment.
  async function attempt(): Promise<number | null> {
    // The token of this try. With none given, the host token is read again each time: a first start makes it once its
    // database is open, after a command that waited for that start had looked (and found none), and the try that
    // followed the wait went out with no token and was refused.
    const known = knownHere();
    url = address(words.flags, env, known);
    // An address found here (not named) is this machine's jukecord, whatever address it listens on.
    const ours = !named || local(url);
    const { token, folder, withheld } = connection(words.flags, env, here, known);
    // An address saved from the panel or `settings set`, and no jukecord on the data folder, where the last one that
    // held it has ended: jukecord does not run here, and the saved port may well be another program's (the very
    // reason a start refused it), so nothing is asked there; said below as jukecord not running, once a start a moment
    // old has had its moment to take the folder.
    const saved = named ? [] : listening(env, known).saved;
    const absent =
      saved.length > 0 && !known.holder && heldBefore(dataDir)
        ? new Unreachable(`jukecord is not running at ${url}`, true, `nothing holds its data folder ${dataDir}`, saved)
        : null;
    const client = new Client(url, token, absent);
    try {
      // Words after a command that takes none were left out, and the command did what it does alone.
      const most = mostWords(command);
      if (rest.length > most) throw tooManyWords(operation, rest, most, word);
      // The server is asked for only when something needs it, so a typing mistake is said before any connection.
      let guild: string | null = null;
      const guildOf = async (): Promise<string> => {
        guild ??= await chooseGuild(client, words.flags, env);
        return guild;
      };
      // The queue as it is now, asked once for a command that looks at it twice (move: the track and the new place).
      let queued: Promise<{ items: { id: number }[] }> | null = null;
      const queueNow = async () => {
        queued ??= guildOf().then(
          (id) => client.call('queue', { params: { guild: id } }) as Promise<{ items: { id: number }[] }>,
        );
        return queued;
      };
      const lookups = {
        // The queue as it is now, to turn a 1-based number into an item ID.
        queueItemId: async (position: number) => {
          const queue = await queueNow();
          const item = queue.items[position - 1];
          if (!item)
            throw new UsageError(`there is no track number ${position} in the queue (it has ${queue.items.length})`);
          return item.id;
        },
        // How many tracks are queued, to check a new place in the numbers people typed.
        queueSize: async () => (await queueNow()).items.length,
        // The track playing now, for liking it.
        currentTrackId: async () => {
          const player = (await client.call('now-playing', { params: { guild: await guildOf() } })) as {
            track: { id: number } | null;
          };
          if (!player.track) throw new ApiError('conflict', 'nothing is playing');
          return player.track.id;
        },
        // The liked track at a 1-based number, as `jukecord likes` shows them.
        likedTrackId: async (position: number) => {
          const liked = (await client.call('likes', { params: { guild: await guildOf() } })) as {
            track: { id: number };
          }[];
          const entry = liked[position - 1];
          if (!entry) throw new UsageError(`there is no liked track number ${position} (there are ${liked.length})`);
          return entry.track.id;
        },
      };
      const request = await command.request({ args: rest, flags: words.flags }, lookups);
      // The operation the words run: the command's own, or the one a form of it names (settings reset of several
      // names).
      const target = command.operation?.({ args: rest, flags: words.flags }) ?? operation;
      checkOptions(target, request, words.flags);
      if (needsGuild(target)) await guildOf();
      const answer = await client.call(target, {
        ...request,
        params: { ...(guild ? { guild } : {}), ...(request.params ?? {}) },
      });
      print(json ? JSON.stringify(answer, null, 2) : command.show(answer, { args: rest, flags: words.flags }));
      // A reset of several names that left some out, as ones that cannot be put back here by themselves (the
      // database's address, which moves): each said with why, after what was put back, and the command fails as a
      // refusal does, so a script can tell (under --json, the answer lists them).
      const refused = (answer as { refused?: { name: string; message: string }[] } | null)?.refused ?? [];
      if (refused.length > 0) {
        if (!json) for (const entry of refused) print(`jukecord: not reset: ${typedHere(entry.message)}`, true);
        return 1;
      }
      // A login link to localhost, which opens on this machine only, from a jukecord open to the network: the same link at
      // the addresses other machines reach, beside it (on stderr: the link alone stays on stdout, for `open` to take).
      const others = operation === 'login-link' ? ((answer as { others?: string[] }).others ?? []) : [];
      if (!json) for (const other of others) print(`From another machine: ${other}`, true);
      // Typed as open: the command opens no browser of its own (the front door's and the launcher's open do), so it
      // says what to do with the link, after the others.
      if (!json && operation === 'login-link' && words.args[0] === 'open')
        print('jukecord: open the link above in a browser on this machine to log in', true);
      // In a cluster's pod, a link to localhost is the one jukecord makes without a public address: where it opens.
      const link = operation === 'login-link' ? (answer as { url?: string }).url : undefined;
      if (!json && link !== undefined && /^http:\/\/localhost[:/]/.test(link)) {
        const url = new URL(link);
        const note = clusterLinkNote({
          supervisor: env.KUBERNETES_SERVICE_HOST ? 'kubernetes' : 'none',
          port: Number(url.port || 80),
          path: url.pathname,
        });
        if (note) print(`jukecord: ${note}`, true);
      }
      // The self-check, the login settings' tests and the bot's token's fail the command when a check failed, so
      // scripts and monitors can tell.
      if (
        operation === 'doctor' ||
        operation === 'auth-test-oidc' ||
        operation === 'auth-test-ldap' ||
        operation === 'auth-test-discord' ||
        operation === 'settings-test-bot'
      ) {
        const checks = (answer as { checks?: { status: string }[] }).checks ?? [];
        if (checks.some((check) => check.status === 'fail')) return 1;
      }
      // A test of an address fails the command when it cannot be used (the database's when jukecord could not move
      // there), as a failed check does, so a script can stop on it.
      const tests = ['settings-test-database', 'settings-test-cache', 'settings-test-bus'];
      if (tests.includes(operation) && (answer as { ok?: boolean }).ok === false) return 1;
      return 0;
    } catch (error) {
      if (error instanceof UsageError) {
        failed(
          'usage',
          error.message,
          `jukecord ${command.name}: ${error.message}\nUsage: ${word} ${command.name} ${command.usage}`.trimEnd(),
        );
        return 2;
      }
      if (error instanceof Unreachable) {
        const holder = error.refused && ours ? holderOf(dataDir) : null;
        // A jukecord runs on this data folder, listening elsewhere than asked (another port): said at once, with where
        // to ask it. Waiting would not help: it is not starting there.
        const elsewhere = holder?.what === 'jukecord' ? listensElsewhere(holder.listen, url) : null;
        if (elsewhere) {
          const said = `jukecord runs here, listening on ${elsewhere.listen}, not at ${url}: give the command JUKECORD_URL=${elsewhere.address} (or the same JUKECORD_PORT)`;
          failed('unreachable', said, said);
          return 3;
        }
        if (holder?.what === 'jukecord' && Date.now() < until) {
          if (!waited) print(`jukecord is starting (pid ${holder.pid}); waiting for it to answer`, true);
          return null;
        }
        // Still starting: why, as its log says; or it ended while this waited.
        let message = error.message;
        const log = path.join(dataDir, 'logs', 'jukecord.log');
        if (holder?.what === 'jukecord') {
          const trouble = lastTrouble(dataDir, holder.since);
          message = `jukecord is still starting and does not answer at ${url} yet${trouble ? `: ${trouble}` : ''}; try again in a moment (its log: ${log})`;
        } else if (waited) {
          const trouble = lastTrouble(dataDir, null);
          message = `jukecord stopped before it answered${trouble ? `: ${trouble}` : ''} (its log: ${log})`;
        } else if (error.refused && ours && holderOf(dataDir) === null) {
          // A start a moment old holds no data folder yet (its Node still loading, a third of a second or so): typed
          // at the same instant as start, the command said jukecord was not running. Given a second, the folder asked
          // again every fifth of one, once; held meanwhile, it is a start under way, waited for as any other.
          if (!graced && Date.now() < until) {
            graced = true;
            for (let tries = 0; tries < 5 && holderOf(dataDir) === null; tries += 1)
              await new Promise((resolve) => setTimeout(resolve, 200));
            const starting = holderOf(dataDir);
            if (starting?.what === 'jukecord') {
              if (!waited) print(`jukecord is starting (pid ${starting.pid}); waiting for it to answer`, true);
              return null;
            }
          }
          // Nothing listens on this machine's port and nothing holds its data folder: no jukecord runs here, not even
          // one starting. Said so, with how its host starts it where this command runs (it was "not answering" alone,
          // before the first start too); nothing to say in a pod, which its cluster starts. A connection that failed
          // otherwise (a time limit, a port refused by fetch) is said as it was: something may be there.
          const start = startCommand(env);
          // Not asked at an address saved from the panel or settings set (another program's, maybe): said as where
          // jukecord answers once it starts, by which saved setting, since nothing was there to answer.
          const why =
            error.saved.length > 0
              ? `it answers at ${url} once started, by ${error.saved.join(' and ')} as saved from the panel or settings set`
              : `nothing answers at ${url}: ${error.reason}`;
          if (start) message = `jukecord is not running here (${why}); start it with ${start}`;
          else if (error.saved.length > 0) message = `jukecord is not running here (${why})`;
        }
        failed('unreachable', message, message);
        return 3;
      }
      // Refused for want of a login: no token at all says how to give one; a token that did not work says so.
      if (error instanceof ApiError && error.code === 'unauthorized') {
        let message: string;
        if (withheld === 'another machine')
          // A jukecord on another machine, sent no token (the host token stays here): its data folder is not one this
          // machine has, so the folder is no way out (it was said to give the command the JUKECORD_DATA_DIR jukecord
          // runs with); a token made there is.
          message = `needs a token made by the jukecord at ${url} (API tokens in its panel's menu): give it to the command with --token or JUKECORD_TOKEN`;
        else if (withheld === 'a name')
          // A name, sent no token whatever it resolves to: a token, or this machine's jukecord at an address no lookup
          // turns.
          message = `needs a token: give the command one with --token or JUKECORD_TOKEN, or reach this machine's jukecord by 127.0.0.1 or its address (the host token is not sent to a name, which a lookup could turn elsewhere)`;
        else if (folder === null) message = 'the token was refused (revoked, or made for another jukecord)';
        else if (token)
          // Its own folder's host token, refused: the command looked in another jukecord's data folder (another user's
          // own, or the default where jukecord was given its folder alone).
          message = `the host token of the data folder ${folder} was refused: it is not the folder of this jukecord; give the command the JUKECORD_DATA_DIR jukecord runs with (.env is read by both)`;
        // No host token where the command looked: it said to make a token with token create, which needs one too.
        else
          message = `needs a token, and the data folder this command looked in, ${folder}, holds no host token: give it the JUKECORD_DATA_DIR jukecord runs with (.env is read by both), or a token with --token or JUKECORD_TOKEN`;
        failed(error.code, message, `jukecord: ${message}`);
        return 1;
      }
      const message = typedHere(error instanceof Error ? error.message : String(error));
      // jukecord's own sentences start with its name ("jukecord runs without a Discord bot here ..."): not twice.
      failed(
        error instanceof ApiError ? error.code : 'failed',
        message,
        message.startsWith('jukecord ') ? message : `jukecord: ${message}`,
      );
      // Told to try again later (Retry-After): its own exit code, so a script can tell it from a refusal.
      return error instanceof ApiError && error.retryAfter !== null ? 4 : 1;
    }
  }
}

// The server to act on: the option, the environment, or the only one this login can use.
async function chooseGuild(
  client: Client,
  flags: ReadonlyMap<string, string | true>,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  // A server's ID as the API takes one, checked here so a wrong one is said plainly (the API's answer was a pattern).
  const id = new RegExp((GuildId as { pattern?: string }).pattern ?? '');
  const chosen = flags.get('guild');
  if (typeof chosen === 'string' && chosen) {
    if (!id.test(chosen)) throw new UsageError(`--guild takes a server ID (see ${commandWord(env)} servers)`);
    return chosen;
  }
  if (env.JUKECORD_GUILD) {
    if (!id.test(env.JUKECORD_GUILD))
      throw new UsageError(`JUKECORD_GUILD takes a server ID (see ${commandWord(env)} servers)`);
    return env.JUKECORD_GUILD;
  }
  const guilds = (await client.call('guilds', {})) as { id: string; name: string }[];
  if (guilds.length === 1 && guilds[0]) return guilds[0].id;
  if (guilds.length === 0) throw new ApiError('not-found', 'there is no server to use (is the bot in one?)');
  throw new UsageError(
    `say which server with --guild (or JUKECORD_GUILD):\n${guilds.map((guild) => `  ${guild.id}  ${guild.name}`).join('\n')}`,
  );
}

/**
 * The host's own certificate authorities (JUKECORD_CA_FILE), trusted by what this command connects to: jukecord's API at
 * an https:// address, a database (jukecord db), as jukecord itself trusts them (src/authorities.ts). Null when they
 * were trusted (or none are set), or the problem with the file, said as the settings say it.
 */
export function trustHostAuthorities(env: NodeJS.ProcessEnv, cwd: string): string | null {
  const file = env.JUKECORD_CA_FILE?.trim() || null;
  const read = readAuthorities(file, cwd);
  if (read.problem) return read.problem;
  if (read.authorities) trustAuthorities(read.authorities);
  return null;
}

// Run as a program (not imported by a test).
if (import.meta.main) {
  // Piped into head or a pager that stops reading: the rest of the output is dropped and the command ends with its own
  // code, quietly, as a Unix tool does (it ended on a trace of Node's twenty lines).
  quietWhenReaderGoes();
  const print = (text: string, error?: boolean) => (error ? process.stderr : process.stdout).write(`${text}\n`);
  // Before anything connects; a file that cannot be used is a setting's mistake (exit 2), said before the command runs.
  const problem = trustHostAuthorities(process.env, process.cwd());
  if (problem) {
    print(`jukecord: ${problem}`, true);
    process.exitCode = 2;
  } else {
    process.exitCode = await run(process.argv.slice(2), process.env, print);
  }
}

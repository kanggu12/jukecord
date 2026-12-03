/**
 * The CLI's commands: one per API operation, each saying how its words become a request and how the answer is shown.
 *
 * The table is typed as a record over every operation, so an operation without a command does not compile, and the
 * requests are built from the API table itself (method, path, fields), so the CLI cannot call a path that does not
 * exist. People type 1-based queue numbers, as /queue and the panel show them; the commands look the item up.
 */

import fs from 'node:fs';
import { busiestHour, busiestWeekday, hasSong, hourSpan } from '../core/facts.ts';
import { type Length, withLongest } from '../core/lengths.ts';
import { sayFailure, sayNotice } from '../core/say.ts';
import { type LoginTrouble, troubleWords } from '../discord/trouble.ts';
import { commandWord } from '../reach.ts';
import type { SettingDefinition } from '../settings/definitions.ts';
import { inUseWords, writtenWords } from '../settings/words.ts';
import { counted } from '../util/count.ts';
import { formatDuration, parseTimestamp } from '../util/time.ts';
import { API, type OperationName } from '../web/api.ts';
import { Snowflake } from '../web/schemas.ts';

/** The words after the command name, with the options pulled out ("--next", "--limit 20"). */
export interface Words {
  readonly args: readonly string[];
  readonly flags: ReadonlyMap<string, string | true>;
}

/** What a command sends: the path's parameters, the query and the body. */
export interface Request {
  readonly params?: Record<string, string | number>;
  readonly query?: Record<string, string | number>;
  readonly body?: Record<string, unknown>;
}

/** What a command may ask before building its request: the queue, to turn a number into an item. */
export interface Lookups {
  queueItemId(position: number): Promise<number>;
  /** How many tracks are queued now. */
  queueSize(): Promise<number>;
  /** The track playing now (for `like`); a refusal when nothing is. */
  currentTrackId(): Promise<number>;
  /** The track at a 1-based number of `jukecord likes` (for `unlike`). */
  likedTrackId(position: number): Promise<number>;
}

export interface Command {
  /** What people type, with a space for a subcommand ("playlist save"). */
  readonly name: string;
  /** The arguments in the help text. */
  readonly usage: string;
  /** Whether every word after it is one text ("add never gonna give you up"); else it takes as many as its usage names. */
  readonly joined?: boolean;
  readonly summary: string;
  request(words: Words, lookups: Lookups): Request | Promise<Request>;
  /** The answer for people, as the options typed ask for it (none given: as plain as it comes); --json prints the JSON
   * as it came instead. */
  show(answer: unknown, words?: Words): string;
  /**
   * The operation these words run, when it is another than the command's own: a form of the command another operation
   * answers (`settings reset` of several names is one change of them all; `session end --all` ends every login). The
   * command builds the request for it and shows its answer. None, or null: the command's own.
   */
  operation?(words: Words): OperationName | null;
}

/** A mistake in what was typed; the CLI prints it with the command's usage and exits with 2. */
export class UsageError extends Error {
  override name = 'UsageError';
}

/** The largest file a playlist is imported from, as jukecord takes it. */
const IMPORT_MAX = 1024 * 1024;

// The standard input's bytes once read: it can be read only once, to its end.
let standardInput: Buffer | null = null;

// The standard input, read on the first call and kept for the next ones: a command tried again while jukecord starts
// (src/cli/main.ts) sends what the first try read, where it read the input again at its end and sent nothing (an
// empty setting, "the standard input is empty"). A read that fails is not kept, and fails again next time.
function readStandardInput(): Buffer {
  standardInput ??= fs.readFileSync(0);
  return standardInput;
}

/**
 * The text of a playlist file, read here on this machine (jukecord gets the text): `-` reads it from the standard input,
 * which is how ./jukecord hands over a file from where the command was typed (the command inside the container cannot
 * see it there). `input` reads the standard input (tests give it their own).
 */
export function readImport(file: string, input: () => Buffer = readStandardInput): string {
  const what = file === '-' ? 'the standard input' : file;
  let bytes: Buffer;
  try {
    // A file's size is known before it is read; the standard input's only after.
    if (file !== '-' && fs.statSync(file).size > IMPORT_MAX) throw new UsageError(`${file} is larger than 1 MiB`);
    bytes = file === '-' ? input() : fs.readFileSync(file);
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError(`${what} cannot be read`);
  }
  if (bytes.length > IMPORT_MAX) throw new UsageError(`${what} is larger than 1 MiB`);
  return bytes.toString('utf8');
}

/**
 * A file that must hold something (a playlist, certificate authorities), read as readImport reads it: an empty one is
 * said to be empty here. jukecord's answer named the field's size ("up to 1 MiB"), and a test's --ca went on as if none
 * were given.
 */
export function readFilled(file: string, input?: () => Buffer): string {
  const text = readImport(file, input);
  if (text.trim() === '') throw new UsageError(`${file === '-' ? 'the standard input' : file} is empty`);
  return text;
}

// Answers as the CLI reads them (the API's shapes, only the fields the text uses).
interface TrackJson {
  title: string;
  url: string;
  durationMs: number | null;
}
interface ItemJson {
  position: number;
  track: TrackJson;
  addedByName: string | null;
}
interface PlayerJson {
  status: string;
  track: TrackJson | null;
  addedByName: string | null;
  positionMs: number;
  at: number;
  durationMs: number | null;
  repeat: string;
  progress: number | null;
  error: string | null;
  notice: string | null;
  waiting: boolean;
  autoplay?: string;
  // Absent from a jukecord before it.
  stopAfter?: boolean;
}
interface AddJson {
  items: ItemJson[];
  skippedTooLong: number;
  skippedFull: number;
  skippedLimit?: number;
  skippedNotFound?: number;
  // Whether the first item began playing at once (absent from a jukecord before 0.5).
  started?: boolean;
}

// A test's checks, one a line, as the doctor shows its own.
function showChecks(answer: unknown): string {
  const report = answer as { checks: { name: string; status: string; detail: string }[] };
  const marks: Record<string, string> = { ok: 'ok  ', warn: 'warn', fail: 'FAIL' };
  return report.checks
    .map((check) => `${marks[check.status] ?? check.status}  ${check.name}: ${check.detail}`)
    .join('\n');
}

// The text of the words joined, for inputs typed without quotes ("jukecord add never gonna give you up").
function rest(words: Words, what: string): string {
  const text = words.args.join(' ').trim();
  if (!text) throw new UsageError(`say ${what}`);
  return text;
}

// A whole number argument, at least 1.
function number(text: string | undefined, what: string): number {
  if (!text || !/^\d+$/.test(text) || Number(text) < 1) throw new UsageError(`say ${what} (1 or more)`);
  return Number(text);
}

// A Discord ID (a channel's, a role's) as the API takes one, checked here so a wrong one is said in words: the API's
// answer was its pattern ("channelId must match pattern ...").
const DISCORD_ID = new RegExp((Snowflake as { pattern?: string }).pattern ?? '^\\d{17,20}$');
function discordId(text: string, what: string): string {
  if (!DISCORD_ID.test(text)) throw new UsageError(what);
  return text;
}

// The most tracks one person may have queued, as the API takes it.
const PERSON_LIMIT_MAX =
  (API['person-limit'].body?.properties as { tracks?: { maximum?: number } } | undefined)?.tracks?.maximum ?? 1000;

// "on" or "off", for the settings that are one or the other.
function onOff(text: string | undefined): boolean {
  if (text !== 'on' && text !== 'off') throw new UsageError('say on or off');
  return text === 'on';
}

// An option's number, or the fallback when it was not given.
function option(words: Words, name: string, fallback: number): number {
  const value = words.flags.get(name);
  if (value === undefined) return fallback;
  if (value === true || !/^-?\d+$/.test(value)) throw new UsageError(`--${name} takes a number`);
  return Number(value);
}

// "Title · 3:45 · added by Name".
function trackLine(track: TrackJson, by: string | null): string {
  const parts = [track.title];
  if (track.durationMs !== null) parts.push(formatDuration(track.durationMs));
  if (by) parts.push(`added by ${by}`);
  return parts.join(' · ');
}

// Listening time as people say it, in whole minutes with the hours made from them: "3 h 12 min", "45 min". The
// minutes rounded after the hours were taken printed 59 min 59 s as "0 h 60 min".
function hoursMinutes(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

/**
 * A moment as the command prints every one: "2026-11-26 17:41:43", in the time zone of the machine it runs on. The
 * log said UTC as ISO and the history the machine's own format ("11/26/2026, 5:41:43 PM"); one form, sortable, in one
 * zone now. `at` is milliseconds since the epoch, or an ISO time as the log has it.
 */
export function localTime(at: number | string): string {
  const date = new Date(at);
  // A time that cannot be read stays as it came (a log line from another program, say).
  if (Number.isNaN(date.getTime())) return String(at);
  const two = (value: number) => String(value).padStart(2, '0');
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  return `${day} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

function showPlayer(answer: unknown): string {
  const player = answer as PlayerJson;
  const repeat =
    (player.repeat === 'off' ? '' : `\nRepeating ${player.repeat === 'track' ? 'this track' : 'the queue'}`) +
    // Autoplay, when it is on, on a line of its own after the repeat.
    (player.autoplay && player.autoplay !== 'off'
      ? `\nAutoplay: ${player.autoplay === 'history' ? 'past plays' : 'related to the last track'}`
      : '');
  // That the music stops when this track ends, as the panel says it under the track.
  const stops = player.track && player.stopAfter ? '\nStops after this track' : '';
  // What the player did by itself (a track taken out of the loop), on a line of its own.
  const notice = player.notice ? `\n${sayNotice(player.notice, 'en')}` : '';
  if (!player.track)
    // A track that could not be played, on a line of its own as one sentence, as the panel says it.
    return `Nothing is playing${player.error ? `\n${sayFailure(player.error, 'en')}` : ''}${repeat}${notice}`;
  // Where it is now: the snapshot's position plus the time since it was taken, while playing.
  const position =
    player.status === 'playing' ? player.positionMs + Math.max(0, Date.now() - player.at) : player.positionMs;
  // Where it is of how long; with no length known (a file from a site that does not say), where it is alone while it
  // plays, and nothing while it gets ready: "Getting ready:" stood with nothing after it.
  const where = player.durationMs
    ? ` ${formatDuration(position)} / ${formatDuration(player.durationMs)}`
    : player.status === 'loading'
      ? ''
      : ` ${formatDuration(position)}`;
  const state =
    player.status === 'loading'
      ? player.waiting
        ? 'Waiting to download'
        : `Getting ready${player.progress !== null ? ` (${Math.round(player.progress * 100)}%)` : ''}`
      : player.status === 'paused'
        ? 'Paused'
        : 'Playing';
  // The colon only before what follows it.
  return `${state}${where ? `:${where}` : ''}\n${trackLine(player.track, player.addedByName)}${repeat}${stops}${notice}`;
}

function showAdded(answer: unknown): string {
  const added = answer as AddJson;
  const first = added.items[0];
  // A track that plays at once is playing, in no queue: "Added at 1" named a place it was no longer in.
  const lines =
    added.items.length === 1 && first
      ? [
          added.started
            ? `Playing now: ${trackLine(first.track, null)}`
            : `Added at ${first.position + 1}: ${trackLine(first.track, null)}`,
        ]
      : [`Added ${added.items.length} tracks${added.started ? '; the first is playing now' : ''}`];
  if (added.skippedTooLong > 0) lines.push(`${added.skippedTooLong} left out: longer than the limit`);
  if (added.skippedFull > 0) lines.push(`${added.skippedFull} left out: the queue is full`);
  if ((added.skippedLimit ?? 0) > 0) lines.push(`${added.skippedLimit} left out: your limit of tracks in the queue`);
  if ((added.skippedNotFound ?? 0) > 0) lines.push(`${added.skippedNotFound} left out: not found on YouTube`);
  return lines.join('\n');
}

const showOk = () => 'Done';

// How many logins an end of every login ended.
function showEnded(answer: unknown): string {
  const ended = (answer as { ended: number }).ended;
  return ended === 0 ? 'There was no other login to end' : `Ended ${counted(ended, 'login', 'logins')}`;
}
const showRemoved = (answer: unknown) => `Removed ${(answer as { removed: number }).removed}`;

function showVoice(answer: unknown): string {
  const voice = answer as {
    current: { name: string } | null;
    channels: { id: string; name: string; people: number }[];
  };
  // An empty name: the bot is in a channel this login cannot see.
  const lines = [voice.current ? `In ${voice.current.name || 'a channel you cannot see'}` : 'Not in a voice channel'];
  for (const channel of voice.channels) lines.push(`  ${channel.id}  ${channel.name} (${channel.people})`);
  return lines.join('\n');
}

// The sound presets as the CLI names them. The plain sound is the track as it is: "original", as the panel says it
// ("off" read as the sound turned off).
const PRESET_NAMES: Readonly<Record<string, string>> = {
  off: 'original',
  bass: 'more bass',
  voices: 'clearer voices',
  bright: 'brighter',
  night: 'night mode',
};

// A voice channel's sound: "Voice volume 80%, sound: more bass".
function showSound(answer: unknown): string {
  const sound = answer as { volume: number; preset: string };
  return `Voice volume ${sound.volume}%, sound: ${PRESET_NAMES[sound.preset] ?? sound.preset}`;
}

function showSettings(answer: unknown): string {
  const settings = answer as {
    djRoleId: string | null;
    roles: { id: string; name: string }[];
    alertsChannelId: string | null;
    channels: { id: string; name: string }[];
    voteSkip: boolean;
    takeTurns: boolean;
    personLimit: number;
    stay: boolean;
    volume: number;
    sound: string;
  };
  const role = settings.roles.find((entry) => entry.id === settings.djRoleId);
  const onOff = (on: boolean) => (on ? 'on' : 'off');
  const lines = [
    // Whose settings these are: the server's own, apart from jukecord's (`settings list`), whose command reads alike.
    "This server's settings",
    settings.djRoleId === null
      ? 'DJ role: none (everyone may change the music)'
      : `DJ role: ${role?.name ?? settings.djRoleId}`,
    // How people share the music, and the voice channel's sound.
    `Vote to skip: ${onOff(settings.voteSkip)}`,
    `Take turns: ${onOff(settings.takeTurns)}`,
    `Tracks per person: ${settings.personLimit === 0 ? 'no limit' : settings.personLimit}`,
    `Stay in voice: ${onOff(settings.stay)}`,
    `Voice volume: ${settings.volume}%`,
    `Sound: ${PRESET_NAMES[settings.sound] ?? settings.sound}`,
  ];
  // Where jukecord tells the server about trouble, and the channels to choose it from.
  const alerts = settings.channels.find((entry) => entry.id === settings.alertsChannelId);
  lines.push(
    settings.alertsChannelId === null ? 'Alerts: none' : `Alerts: #${alerts?.name ?? settings.alertsChannelId}`,
  );
  if (settings.roles.length > 0) lines.push('Roles:', ...settings.roles.map((entry) => `  ${entry.id}  ${entry.name}`));
  if (settings.channels.length > 0)
    lines.push('Channels:', ...settings.channels.map((entry) => `  ${entry.id}  #${entry.name}`));
  return lines.join('\n');
}

function showPlaylist(answer: unknown): string {
  const playlist = answer as { name: string; size: number };
  return `${playlist.name} (${counted(playlist.size, 'track', 'tracks')})`;
}

// What a server's time in music has, as the CLI reads it (the API's Wrapped, the fields the text uses).
interface WrappedJson {
  period: { kind: string; key: string; from: string; to: string };
  plays: number;
  playedMs: number;
  tracks: number;
  people: number;
  days: number;
  topTracks: { track: TrackJson; plays: number }[];
  topPeople: { name: string | null; plays: number }[];
  weekdays: number[];
  hours: number[];
  longestDay: { day: string; plays: number; playedMs: number } | null;
  firstTrack: { track: TrackJson; playedAt: number; addedByName: string | null } | null;
  song: { track: TrackJson; plays: number; days: number } | null;
  keptFrom: string | null;
}

// "12 h 5 min", "45 min", "45 s": a length as the panel rounds it (core/lengths.ts), as people say it.
function listened(length: Length): string {
  if (length.unit === 'second') return `${length.count} s`;
  const minutes = length.count;
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

// The time Wrapped is asked for, from the options: a year, a month of it (or of this year), or the last 12 months;
// nothing at all is this year, which jukecord picks.
function wrappedPeriod(words: Words): { period?: string } {
  const year = words.flags.get('year');
  const month = words.flags.get('month');
  if (words.flags.has('last')) {
    if (year !== undefined || month !== undefined)
      throw new UsageError('--last is the last 12 months: no --year or --month');
    return { period: 'last-12-months' };
  }
  if (year !== undefined && (year === true || !/^\d{4}$/.test(year)))
    throw new UsageError('--year takes a year (2026)');
  if (month === undefined) return year === undefined ? {} : { period: String(year) };
  if (month !== true && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    // A month with its year names the year itself: another one in --year is a contradiction, said rather than one of
    // the two left out unseen (the month won). The same year twice is no contradiction.
    if (typeof year === 'string' && year !== month.slice(0, 4))
      throw new UsageError(
        `--month ${month} is not in ${year}: say --month ${month} alone, or --year ${year} --month ${Number(month.slice(5))}`,
      );
    return { period: month };
  }
  if (month === true || !/^(0?[1-9]|1[0-2])$/.test(month))
    throw new UsageError('--month takes a month (3) or a year and a month (2026-03)');
  // A month alone is of the year given, or of this year here.
  const of = typeof year === 'string' ? year : String(new Date().getFullYear());
  return { period: `${of}-${month.padStart(2, '0')}` };
}

function showWrapped(answer: unknown): string {
  const wrapped = answer as WrappedJson;
  const { period } = wrapped;
  // "2026", "2026-03" or "the last 12 months", in the title and the song's line.
  const time = period.kind === 'last-12-months' ? 'the last 12 months' : period.key;
  // The feature's name after the time, as the command and the panel's page name it ("2026, wrapped").
  const lines = [`${time.charAt(0).toUpperCase()}${time.slice(1)}, wrapped (${period.from} to ${period.to})`];
  if (wrapped.plays === 0) return [...lines, 'Nothing was played in this period'].join('\n');
  // The time listened and the longest day rounded together, so that they agree as the panel shows them.
  const { total, longest } = withLongest(wrapped.playedMs, wrapped.longestDay?.playedMs ?? 0, wrapped.days);
  lines.push(
    [
      counted(wrapped.plays, 'play', 'plays'),
      listened(total),
      counted(wrapped.tracks, 'track', 'tracks'),
      counted(wrapped.people, 'person', 'people'),
      `music on ${counted(wrapped.days, 'day', 'days')}`,
    ].join(' · '),
  );
  // A song of the time only when one played more than once (core/facts.ts): among tracks played once each, it was only
  // the longest of them.
  if (wrapped.song && hasSong(wrapped)) {
    const song = wrapped.song;
    // "played 3 times" for a song of one day, "played on 4 days, 9 times" otherwise, as people say it.
    const times = `${song.plays} times`;
    lines.push(
      `Song of ${time}: ${song.track.title} (${song.days === 1 ? times : `played on ${song.days} days, ${times}`})`,
    );
  }
  // The counts with their word: they are plays, of a track or of what a person added (not tracks added).
  const plays = (count: number) => counted(count, 'play', 'plays').padStart(10);
  lines.push('Most played:');
  for (const entry of wrapped.topTracks) lines.push(`  ${plays(entry.plays)}  ${entry.track.title}`);
  lines.push('Whose picks played most:');
  for (const entry of wrapped.topPeople) lines.push(`  ${plays(entry.plays)}  ${entry.name ?? 'the host'}`);
  // The busiest day of the week and hour of the day, each where it is true (core/facts.ts: never from a tie, a habit
  // only from a week of days with music, not one long day's), as the panel shows them.
  const weekday = busiestWeekday(wrapped);
  const hour = busiestHour(wrapped);
  const names = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
  // The hour as the panel and the Discord card write it ("20:00 – 21:00"): one way everywhere (core/facts.ts).
  const busiest = [weekday >= 0 ? names[weekday] : null, hour >= 0 ? hourSpan(hour, 'en') : null];
  if (busiest.some(Boolean)) lines.push(`Busiest: ${busiest.filter(Boolean).join(', ')}`);
  if (wrapped.longestDay) {
    const day = wrapped.longestDay;
    lines.push(`Longest day: ${day.day}, ${listened(longest)} (${counted(day.plays, 'play', 'plays')})`);
  }
  if (wrapped.firstTrack) {
    const first = wrapped.firstTrack;
    const by = first.addedByName ? `, added by ${first.addedByName}` : '';
    lines.push(`First track: ${localTime(first.playedAt)}, ${first.track.title}${by}`);
  }
  // The history no longer reaches the time's start: from when it does.
  if (wrapped.keptFrom) lines.push(`The history goes back to ${wrapped.keptFrom}`);
  return lines.join('\n');
}

// The host's settings as the CLI reads them (the API's shapes, only the fields the text uses).
interface SettingJson {
  name: string;
  group: string;
  part: string | null;
  label: { en: string };
  help: { en: string };
  value: string | null;
  set: boolean;
  shown: string | null;
  secret: boolean;
  source: 'environment' | 'saved' | 'default';
  variable: string | null;
  applies: 'now' | 'restart';
  pending: boolean;
  running: string | null;
  refused: string | null;
  defaultNote: { en: string } | null;
  kind: SettingDefinition['kind'];
  off: string | null;
  // A yes or no's two words as it writes them, yes first ("on", "off"); null for every other kind.
  words?: readonly string[] | null;
  // In a split: the answering edge's own value, or the core's (absent from an older jukecord's answer).
  service?: 'core' | 'edge' | null;
}
interface SettingsJson {
  groups: { id: string; label: { en: string }; parts?: { id: string; label: { en: string } }[] }[];
  settings: SettingJson[];
  restart: { pending: string[]; supervisor: string; refusal: string | null };
  // The edge that answered, in a split.
  edge?: string | null;
}

/**
 * A setting's name as the API takes it, from what people type: JUKECORD_LOG_LEVEL, log_level or log-level (the
 * prefix is added, the case and the dashes fixed).
 */
export function settingName(text: string | undefined): string {
  if (!text) throw new UsageError(`say which setting (${commandWord()} settings list shows them)`);
  const upper = text.trim().toUpperCase().replaceAll('-', '_');
  const name = upper.startsWith('JUKECORD_') ? upper : `JUKECORD_${upper}`;
  if (!/^JUKECORD_[A-Z0-9_]+$/.test(name)) throw new UsageError(`"${text}" is not a setting's name`);
  return name;
}

// A setting's value in words: a secret only as set or not, the database's address without its password.
function settingValue(setting: SettingJson): string {
  if (setting.secret) return setting.shown ?? (setting.set ? 'set' : 'not set');
  if (setting.value === null || setting.value === '')
    return setting.defaultNote ? `(${setting.defaultNote.en})` : '(none)';
  // In its unit ("5 min", "2 GiB"), as the page says it.
  return writtenWords(setting, setting.value) ?? setting.value;
}

// Where a setting's value comes from, and whether it waits for a restart. In a split, whose: this edge's own (from its
// environment), or the core's environment; the edge's and the core's showed alike as the core's.
function settingSource(setting: SettingJson): string {
  const whose = setting.service === 'edge' ? "this edge's " : setting.service === 'core' ? "the core's " : '';
  const from =
    setting.source === 'environment'
      ? `${whose}environment (${setting.variable})`
      : setting.source === 'saved'
        ? 'saved'
        : setting.service === 'edge'
          ? "default (this edge's own)"
          : 'default';
  const waits = setting.pending
    ? `, after a restart${setting.running !== null ? ` (now ${inUseWords(setting, setting.running)})` : ''}`
    : '';
  const refused = setting.refused ? `, the saved value was refused: ${setting.refused}` : '';
  return `${from}${waits}${refused}`;
}

// Every setting, group by group: its name, its value and where that comes from; what waits for a restart at the end.
function showHostSettings(answer: unknown): string {
  const view = answer as SettingsJson;
  const width = Math.min(40, Math.max(...view.settings.map((setting) => setting.name.length)));
  // Whose settings these are: jukecord's own (the host's), apart from a server's (`jukecord settings`).
  const lines: string[] = ["jukecord's own settings"];
  for (const group of view.groups) {
    const settings = view.settings.filter((setting) => setting.group === group.id);
    if (settings.length === 0) continue;
    lines.push('');
    lines.push(group.label.en);
    for (const setting of settings) {
      lines.push(`  ${setting.name.padEnd(width)}  ${settingValue(setting)}  [${settingSource(setting)}]`);
    }
  }
  lines.push(...restartLines(view));
  // In a split, which edge the values marked as its own are from.
  if (view.edge)
    lines.push(
      '',
      `This edge: ${view.edge} (each edge reads the settings marked "this edge's" from its own environment)`,
    );
  return lines.join('\n');
}

// What waits for a restart, and how to restart (or why it cannot be asked for here).
function restartLines(view: SettingsJson): string[] {
  if (view.restart.pending.length === 0) return [];
  const how = view.restart.refusal ? view.restart.refusal : `${commandWord()} restart`;
  return ['', `Waiting for a restart: ${view.restart.pending.join(', ')} (${how})`];
}

// One setting whole: what it is, its value, where that comes from.
function showHostSetting(answer: unknown): string {
  const setting = answer as SettingJson;
  return [
    `${setting.name}: ${setting.label.en}`,
    `  ${setting.help.en}`,
    `  Value: ${settingValue(setting)}`,
    `  From: ${settingSource(setting)}`,
    `  Applies: ${setting.applies === 'now' ? 'at once' : 'after a restart'}`,
  ].join('\n');
}

// A value in use in words: a yes or no in the setting's own two words ("on", where the API carries true), nothing as
// off for a setting that can be off (a backup time turned off), or as none; durations and sizes in their units.
function inUse(setting: SettingJson | undefined, raw: string | null): string {
  if (raw === null) return setting?.off != null ? 'off' : '(none)';
  if (setting?.kind === 'boolean' && setting.words && (raw === 'true' || raw === 'false'))
    return (raw === 'true' ? setting.words[0] : setting.words[1]) ?? raw;
  return (setting ? inUseWords(setting, raw) : raw) ?? raw;
}

// What a change did: each setting it touched, and what waits for a restart. `reset`: the change was a reset, which
// only takes saved values away.
function showChanged(answer: unknown, reset = false): string {
  const result = answer as {
    changed: { name: string; from: string | null; to: string | null; applies: string }[];
    view: SettingsJson;
  };
  if (result.changed.length === 0) return 'Nothing changed: the settings already were so';
  const lines = result.changed.map((entry) => {
    const setting = result.view.settings.find((each) => each.name === entry.name);
    const when = entry.applies === 'now' ? ', applied' : ', after a restart';
    // A secret is never shown, either side: whether it is set now (it read as the setting's name alone). Put back
    // where nothing of it waits (saved and reset before a restart), as the other settings say it: it said "after a
    // restart" beside their "nothing waits".
    if (setting?.secret) {
      const set = setting.set ? 'set' : 'not set';
      if (entry.applies === 'restart' && !setting.pending)
        return `${entry.name}: ${set}, as in use; nothing waits for a restart`;
      return `${entry.name}: ${set}${when}`;
    }
    // A reset that left the value in use as it was took a saved value away (a reset changes nothing else): one under
    // the environment's, or one equal to the default. Said so, with where the value in use is from, the setting's
    // name once: it said "debug [environment (JUKECORD_LOG_LEVEL)]; in use as before", and nothing of what it removed.
    if (reset && entry.from === entry.to && setting) {
      const source = settingSource(setting).replace(` (${setting.name})`, '');
      return `${entry.name}: the value saved here is removed; ${settingValue(setting)} [${source}] stays in use`;
    }
    // The value in use is what it was (the same value saved, a default put back that equals it, a setting of a part
    // that is off): saved all the same, and said as such, where "false -> false, applied" read as a change.
    if (entry.from === entry.to && setting)
      return `${entry.name}: ${settingValue(setting)} [${settingSource(setting)}]; in use as before`;
    // A change that waited for a restart, undone: what is in use stays, and nothing waits ("true -> false, after a
    // restart" said something did).
    if (entry.applies === 'restart' && setting && !setting.pending && !setting.secret)
      return `${entry.name}: back to ${inUse(setting, entry.to)}, as in use; nothing waits for a restart`;
    // In the setting's unit, as the values in use come (milliseconds, bytes), and a yes or no in its words.
    return `${entry.name}: ${inUse(setting, entry.from)} -> ${inUse(setting, entry.to)}${when}`;
  });
  lines.push(...restartLines(result.view));
  return lines.join('\n');
}

// A database's --password, apart from its address: "-" reads it from the standard input, so it stays out of the
// shell's history and the address.
function passwordOf(words: Words): { password?: string } {
  const given = words.flags.get('password');
  if (given === undefined) return {};
  if (given === true) throw new UsageError('--password takes the password, or - to read it from the standard input');
  return { password: given === '-' ? readImport('-').replace(/\r?\n$/, '') : given };
}

// A test's --ca: a PEM file of authorities the test trusts besides the ones in use (ones not saved yet).
function authoritiesOf(words: Words): { ca?: string } {
  const file = words.flags.get('ca');
  if (file === undefined) return {};
  if (file === true) throw new UsageError('--ca takes a PEM file of certificate authorities');
  // An empty file is a mistake to say, not a test with no authorities added.
  return { ca: readFilled(file) };
}

/** The certificate authorities: where they come from, each one, and whether a restart applies them. */
function showAuthorities(answer: unknown): string {
  const found = answer as {
    file: string | null;
    source: string;
    variable: string | null;
    certificates: { subject: string; issuer: string; validTo: string; authority: boolean }[];
    problem: string | null;
    pending: boolean;
    inUse: number;
  };
  if (found.file === null)
    return `Node’s own only${found.inUse > 0 ? ` (${found.inUse} more in use until a restart)` : ''}`;
  const from =
    found.source === 'environment'
      ? `set by the environment (${found.variable})`
      : found.source === 'saved'
        ? 'saved'
        : '';
  const lines = [`${found.file}${from ? `, ${from}` : ''}${found.pending ? '; a restart applies it' : ''}`];
  if (found.problem) lines.push(`  ${found.problem}`);
  for (const certificate of found.certificates)
    lines.push(
      `  ${certificate.subject}${certificate.authority ? '' : ' (not an authority)'}`,
      `    signed by ${certificate.issuer}, until ${certificate.validTo.slice(0, 10)}`,
    );
  return lines.join('\n');
}

/** A test of an address for the cache or the bus: what answered there, or why it cannot be used. */
function showServerTest(answer: unknown): string {
  const test = answer as {
    ok: boolean;
    where: string;
    server: string | null;
    roundTripMs: number | null;
    problem: string | null;
  };
  // The cache in memory: nothing to reach.
  if (test.ok && test.where === 'memory') return 'ok    memory: in jukecord’s own memory, nothing to reach';
  const facts = [test.server, test.roundTripMs === null ? null : `${test.roundTripMs} ms there and back`]
    .filter(Boolean)
    .join(', ');
  return `${test.ok ? 'ok  ' : 'FAIL'}  ${test.where}${facts ? `: ${facts}` : ''}${test.problem ? `\n      ${test.problem}` : ''}`;
}

// A database move as it stands.
function showMove(answer: unknown): string {
  const move = answer as {
    phase: string;
    where: string;
    rows: number;
    total: number;
    ms: number | null;
    error: string | null;
  } | null;
  if (!move) return 'No database move';
  const phase =
    move.phase === 'copying'
      ? `copying, ${move.rows} of ${counted(move.total, 'row', 'rows')}`
      : move.phase === 'copied'
        ? `copied ${counted(move.rows, 'row', 'rows')} in ${((move.ms ?? 0) / 1000).toFixed(1)} s (switch with: ${commandWord()} settings move-switch)`
        : move.phase === 'failed'
          ? `failed: ${move.error}`
          : 'switching';
  return `To ${move.where}: ${phase}`;
}

/** Every command, by the operation it runs. */
// The kinds of database /status names, as people write them.
const DATABASE_NAMES: Readonly<Record<string, string>> = {
  sqlite: 'SQLite',
  postgres: 'PostgreSQL',
  mysql: 'MySQL',
  mariadb: 'MariaDB',
};

export const COMMANDS: Readonly<Record<OperationName, Command>> = {
  'now-playing': { name: 'np', usage: '', summary: 'What is playing', request: () => ({}), show: showPlayer },
  'play-now': {
    name: 'play',
    usage: '<address or words>',
    joined: true,
    summary: 'Play now (the current track is skipped)',
    request: (words) => ({ body: { input: rest(words, 'what to play') } }),
    show: showAdded,
  },
  skip: {
    name: 'skip',
    usage: '',
    summary: 'Skip to the next track (a vote, without the DJ role where votes are on)',
    request: () => ({}),
    show: (answer) => {
      // A vote the track did not go by: how it stands. Otherwise the next track.
      const votes = (answer as { votes: { votes: number; needed: number } | null }).votes;
      return votes ? `Voted to skip: ${votes.votes} of ${votes.needed}` : showPlayer(answer);
    },
  },
  'remove-current': {
    name: 'drop',
    usage: '',
    summary: 'Remove this track (not kept in the history)',
    request: () => ({}),
    show: showPlayer,
  },
  pause: { name: 'pause', usage: '', summary: 'Pause', request: () => ({}), show: showPlayer },
  resume: { name: 'resume', usage: '', summary: 'Play on (or start the queue)', request: () => ({}), show: showPlayer },
  seek: {
    name: 'seek',
    usage: '<time: 83, 1:23 or 1m23s>',
    joined: true,
    summary: 'Go to a place in the current track',
    request: (words) => {
      try {
        return { body: { positionMs: parseTimestamp(rest(words, 'where to go')) } };
      } catch (error) {
        throw new UsageError(error instanceof Error ? error.message : String(error));
      }
    },
    show: showPlayer,
  },
  repeat: {
    name: 'repeat',
    usage: '<off|track|queue>',
    summary: 'Repeat nothing, this track or the queue',
    request: (words) => {
      const mode = words.args[0];
      if (mode !== 'off' && mode !== 'track' && mode !== 'queue') throw new UsageError('repeat off, track or queue');
      return { body: { mode } };
    },
    show: showPlayer,
  },
  stop: {
    name: 'stop',
    usage: '',
    summary: 'Stop playing (the queue stays)',
    request: () => ({}),
    show: () => 'Stopped (the queue stays)',
  },

  queue: {
    name: 'queue',
    usage: '',
    summary: 'The queue',
    request: () => ({}),
    show: (answer) => {
      const queue = answer as { items: ItemJson[] };
      if (queue.items.length === 0) return 'The queue is empty';
      return queue.items.map((item) => `${item.position + 1}. ${trackLine(item.track, item.addedByName)}`).join('\n');
    },
  },
  add: {
    name: 'add',
    usage: '<address or words> [--next]',
    joined: true,
    summary: 'Add to the queue (plays if nothing is)',
    request: (words) => ({ body: { input: rest(words, 'what to add'), at: words.flags.has('next') ? 'next' : 'end' } }),
    show: showAdded,
  },
  clear: { name: 'clear', usage: '', summary: 'Empty the queue', request: () => ({}), show: showRemoved },
  remove: {
    name: 'remove',
    usage: '<number>',
    summary: 'Remove a track from the queue',
    request: async (words, lookups) => ({
      params: { item: await lookups.queueItemId(number(words.args[0], 'the number')) },
    }),
    show: showOk,
  },
  move: {
    name: 'move',
    usage: '<number> <new number>',
    summary: 'Move a track in the queue',
    request: async (words, lookups) => {
      const item = await lookups.queueItemId(number(words.args[0], 'the number'));
      const to = number(words.args[1], 'the new number');
      // Past the end, said in the numbers typed: the API counts places from 0 ("position 8 is outside the queue").
      const size = await lookups.queueSize();
      if (to > size) throw new UsageError(`there is no number ${to} in the queue (it has ${size})`);
      return { params: { item }, body: { index: to - 1 } };
    },
    show: showOk,
  },
  jump: {
    name: 'jump',
    usage: '<number>',
    summary: 'Play a queued track now',
    request: async (words, lookups) => ({
      params: { item: await lookups.queueItemId(number(words.args[0], 'the number')) },
    }),
    show: showPlayer,
  },
  shuffle: { name: 'shuffle', usage: '', summary: 'Shuffle the queue', request: () => ({}), show: showOk },
  dedupe: {
    name: 'dedupe',
    usage: '',
    summary: 'Remove tracks queued twice',
    request: () => ({}),
    show: showRemoved,
  },

  history: {
    name: 'history',
    usage: '[--limit 20]',
    summary: 'Recently played',
    request: (words) => ({ query: { limit: option(words, 'limit', 20) } }),
    show: (answer) => {
      const entries = answer as { track: TrackJson; addedByName: string | null; playedAt: number }[];
      if (entries.length === 0) return 'Nothing has been played yet';
      return entries
        .map((entry) => `${localTime(entry.playedAt)}  ${trackLine(entry.track, entry.addedByName)}`)
        .join('\n');
    },
  },
  stats: {
    name: 'stats',
    usage: '[--days 30]',
    summary: 'Listening figures',
    // The time zone of this machine, so "today" is today here.
    request: (words) => ({ query: { days: option(words, 'days', 30), tz: -new Date().getTimezoneOffset() } }),
    show: (answer) => {
      const stats = answer as {
        span: number;
        plays: number;
        playedMs: number;
        tracks: number;
        topTracks: { track: TrackJson; plays: number }[];
        topPeople: { name: string | null; plays: number }[];
      };
      const lines = [
        `${stats.span === 1 ? 'The last day' : `The last ${stats.span} days`}: ${counted(stats.plays, 'play', 'plays')}, ${hoursMinutes(stats.playedMs)}, ${counted(stats.tracks, 'track', 'tracks')}`,
      ];
      // The counts with their word: they are plays, of a track or of what a person added (not tracks added).
      const plays = (count: number) => counted(count, 'play', 'plays').padStart(10);
      if (stats.topTracks.length > 0) lines.push('Most played:');
      for (const entry of stats.topTracks.slice(0, 10)) lines.push(`  ${plays(entry.plays)}  ${entry.track.title}`);
      if (stats.topPeople.length > 0) lines.push('Whose picks played most:');
      for (const entry of stats.topPeople.slice(0, 5))
        lines.push(`  ${plays(entry.plays)}  ${entry.name ?? 'the host'}`);
      return lines.join('\n');
    },
  },

  playlists: {
    name: 'playlists',
    usage: '',
    summary: 'Saved playlists',
    request: () => ({}),
    show: (answer) => {
      const playlists = answer as { name: string; size: number }[];
      return playlists.length === 0 ? 'No saved playlists' : playlists.map(showPlaylist).join('\n');
    },
  },
  'playlist-save': {
    name: 'playlist save',
    usage: '<name>',
    joined: true,
    summary: 'Save the current track and the queue',
    request: (words) => ({ body: { name: rest(words, 'a name') } }),
    show: showPlaylist,
  },
  'playlist-load': {
    name: 'playlist load',
    usage: '<name> [--next]',
    joined: true,
    summary: 'Add a saved playlist to the queue',
    request: (words) => ({
      params: { name: rest(words, 'which playlist') },
      body: { at: words.flags.has('next') ? 'next' : 'end' },
    }),
    show: showAdded,
  },
  'playlist-rename': {
    name: 'playlist rename',
    usage: '<name> <new name>',
    summary: 'Rename a saved playlist (quote spaced names)',
    request: (words) => {
      const [name, next] = words.args;
      if (!name || !next) throw new UsageError('say the playlist and its new name');
      return { params: { name }, body: { name: next } };
    },
    show: showPlaylist,
  },
  'playlist-delete': {
    name: 'playlist delete',
    usage: '<name>',
    joined: true,
    summary: 'Delete a saved playlist',
    request: (words) => ({ params: { name: rest(words, 'which playlist') } }),
    show: showOk,
  },

  'voice-channels': {
    name: 'channels',
    usage: '',
    summary: 'Where the bot is, and where it can go',
    request: () => ({}),
    show: showVoice,
  },
  join: {
    name: 'join',
    usage: '[channel ID]',
    summary: 'Join a voice channel',
    request: (words) => ({
      body: words.args[0]
        ? { channelId: discordId(words.args[0], `say a voice channel ID (see ${commandWord()} channels)`) }
        : {},
    }),
    show: (answer) => {
      const voice = answer as { current: { name: string } | null };
      return voice.current ? `Joined ${voice.current.name || 'a channel you cannot see'}` : 'Not in a voice channel';
    },
  },
  leave: {
    name: 'leave',
    usage: '',
    summary: 'Leave the voice channel',
    request: () => ({}),
    show: () => 'Left the voice channel',
  },

  settings: {
    name: 'settings',
    usage: '',
    // Named apart from jukecord's own settings (settings list, get, set ...), which read alike in the help.
    summary: "This server's settings: the DJ role, votes, turns, the voice channel's sound, alerts",
    request: () => ({}),
    show: showSettings,
  },
  'dj-role': {
    name: 'dj',
    usage: '<role ID|none>',
    summary: 'Who may change the music (none: everyone)',
    request: (words) => {
      const role = words.args[0];
      const what = `say a role ID (see ${commandWord()} settings) or none`;
      if (!role) throw new UsageError(what);
      return { body: { roleId: role === 'none' ? null : discordId(role, what) } };
    },
    show: showSettings,
  },
  status: {
    name: 'status',
    usage: '',
    summary: 'The version and the connection to Discord',
    request: () => ({}),
    show: (answer) => {
      const status = answer as {
        version: string;
        mode: string;
        discord: boolean;
        discordTrouble?: LoginTrouble | null;
        uptimeMs: number;
        database?: string;
        databaseAnswers?: boolean;
      };
      // Not connected after a login that failed: why, in Discord's terms (out of reach, or the token refused).
      const trouble = status.discordTrouble ? ` (${troubleWords(status.discordTrouble)})` : '';
      const discord =
        status.mode === 'browser-only'
          ? 'browser-only (no bot)'
          : status.discord
            ? 'connected'
            : `not connected${trouble}`;
      // Past a day, days and hours ("9 d 0 h"); a clock's hours ran to "216:00:00".
      const day = 86_400_000;
      const up =
        status.uptimeMs >= day
          ? `${Math.floor(status.uptimeMs / day)} d ${Math.floor((status.uptimeMs % day) / 3_600_000)} h`
          : formatDuration(status.uptimeMs);
      // The kind of database, by its name (a jukecord from before 0.4 does not say it).
      // One that does not answer says so: its name alone read as if all was well.
      const silent = status.databaseAnswers === false ? ' (not answering)' : '';
      const database = status.database
        ? `\nDatabase: ${DATABASE_NAMES[status.database] ?? status.database}${silent}`
        : '';
      return `jukecord ${status.version}\nDiscord: ${discord}${database}\nUp for ${up}`;
    },
  },

  me: {
    name: 'whoami',
    usage: '',
    summary: 'Who this token belongs to',
    request: () => ({}),
    show: (answer) => {
      const me = answer as { kind: string; name: string; scope: string };
      return `${me.kind === 'host' ? 'the host' : me.name} (${me.scope})`;
    },
  },
  guilds: {
    name: 'servers',
    usage: '',
    summary: 'The servers you can use',
    request: () => ({}),
    show: (answer) => {
      const guilds = answer as { id: string; name: string; mayControl: boolean }[];
      if (guilds.length === 0) return 'No servers';
      return guilds.map((guild) => `${guild.id}  ${guild.name}${guild.mayControl ? '' : ' (view only)'}`).join('\n');
    },
  },
  tokens: {
    name: 'token list',
    usage: '',
    summary: 'Your API tokens',
    request: () => ({}),
    show: (answer) => {
      const tokens = answer as { id: number; name: string; scope: string; usedAt: number | null }[];
      if (tokens.length === 0) return 'No tokens';
      return tokens
        .map(
          (token) =>
            `${token.id}  ${token.name} (${token.scope}), ${token.usedAt ? `used ${localTime(token.usedAt)}` : 'never used'}`,
        )
        .join('\n');
    },
  },
  'token-create': {
    name: 'token create',
    usage: '<name> [--scope read|control|admin]',
    joined: true,
    summary: 'Make an API token (shown once)',
    request: (words) => {
      const scope = words.flags.get('scope') ?? 'control';
      if (scope !== 'read' && scope !== 'control' && scope !== 'admin')
        throw new UsageError('--scope read, control or admin');
      return { body: { name: rest(words, 'a name for the token'), scope } };
    },
    show: (answer) => {
      const created = answer as { token: string; info: { id: number; scope: string } };
      return `${created.token}\n(token ${created.info.id}, ${created.info.scope}; it is not shown again)`;
    },
  },
  'token-revoke': {
    name: 'token revoke',
    usage: '<token ID>',
    summary: 'Revoke an API token',
    request: (words) => ({ params: { id: number(words.args[0], 'the token ID') } }),
    show: showOk,
  },
  sessions: {
    name: 'session list',
    usage: '',
    summary: 'Every panel login that has not ended',
    request: () => ({}),
    show: (answer) => {
      const sessions = answer as {
        id: string;
        way: string;
        kind: string;
        name: string | null;
        scope: string;
        seenAt: number;
        expiresAt: number;
        current: boolean;
        wayOff?: boolean;
      }[];
      if (sessions.length === 0) return 'No logins';
      const whose = (session: (typeof sessions)[number]) =>
        session.kind === 'host' ? 'the host' : session.kind === 'friend' ? 'a friend' : (session.name ?? 'someone');
      return sessions
        .map(
          (session) =>
            `${session.id}  ${whose(session)} (${session.way}, ${session.scope}), seen ${localTime(session.seenAt)}, ends ${localTime(session.expiresAt)}${session.current ? ' (this one)' : ''}${session.wayOff ? ' (its way of logging in is off: it logs nobody in)' : ''}`,
        )
        .join('\n');
    },
  },
  'session-end': {
    name: 'session end',
    usage: '<login ID | --all>',
    summary: 'End a panel login (its browser is logged out); --all: every one',
    // --all: every login at once (one by one, each said "Done", was the way).
    operation: (words) => (words.flags.has('all') ? 'sessions-end' : null),
    request: (words) => {
      if (words.flags.has('all')) {
        if (words.args.length > 0) throw new UsageError('say a login ID or --all, not both');
        return {};
      }
      const id = words.args[0] ?? '';
      if (!/^[0-9a-f]{16}$/.test(id)) throw new UsageError(`say the login ID, from ${commandWord()} session list`);
      return { params: { id } };
    },
    show: (answer, words) => (words?.flags.has('all') ? showEnded(answer) : showOk()),
  },
  // Also typed "jukecord session end --all", which the command above runs.
  'sessions-end': {
    name: 'session end --all',
    usage: '',
    summary: 'End every panel login (their browsers are logged out)',
    request: () => ({}),
    show: (answer) => showEnded(answer),
  },
  logs: {
    name: 'logs',
    usage: '[--limit 100] [--level warn] [--component discord]',
    summary: "jukecord's log",
    request: (words) => {
      const level = words.flags.get('level');
      const component = words.flags.get('component');
      return {
        query: {
          limit: option(words, 'limit', 100),
          ...(typeof level === 'string' ? { level } : {}),
          ...(typeof component === 'string' ? { component } : {}),
        },
      };
    },
    show: (answer) => {
      const records = answer as {
        time: string;
        level: string;
        component: string;
        msg: string;
        fields: Record<string, unknown>;
      }[];
      // An empty answer says so, rather than printing nothing.
      if (records.length === 0) return 'No log records';
      return records
        .map((record) => {
          const fields = Object.entries(record.fields)
            .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
            .join(' ');
          return `${localTime(record.time)} ${record.level.padEnd(5)} ${record.component}: ${record.msg}${fields ? ` ${fields}` : ''}`;
        })
        .join('\n');
    },
  },
  'login-link': {
    name: 'link',
    // Every scope the refusal of a wrong one names: admin (the host, as without --scope) was missing here.
    usage: '[--scope read|control|admin]',
    summary: 'A one-time login link (10 minutes): the host (admin), or a friend who may view (read) or control',
    request: (words) => {
      const scope = words.flags.get('scope');
      if (scope === undefined) return {};
      if (scope !== 'read' && scope !== 'control' && scope !== 'admin')
        throw new UsageError('--scope read, control or admin');
      return { query: { scope } };
    },
    show: (answer) => (answer as { url: string }).url,
  },
  backup: {
    name: 'backup',
    usage: '',
    summary: 'Copy the database to the backups folder',
    request: () => ({}),
    show: (answer) => {
      const backup = answer as { file: string; bytes: number };
      return `${backup.file} (${Math.max(1, Math.round(backup.bytes / 1024))} KiB)`;
    },
  },
  doctor: {
    name: 'doctor',
    usage: '',
    summary: 'Check the parts jukecord needs',
    request: () => ({}),
    show: (answer) => {
      const report = answer as {
        checks: { name: string; status: string; detail: string; service?: 'core' | 'edge' }[];
        settings: Record<string, string>;
        edge?: { name: string; settings: Record<string, string> };
      };
      const marks: Record<string, string> = { ok: 'ok  ', warn: 'warn', fail: 'FAIL' };
      // In a split, whose part each is: an edge showed the core's folder and disk as if they were its own.
      const whose = (service?: 'core' | 'edge') =>
        service === 'edge' ? ' (this edge)' : service === 'core' ? ' (the core)' : '';
      // The core's own check, said while it does not answer (an edge's), names it already: not "core (the core)".
      const lines = report.checks.map(
        (check) =>
          `${marks[check.status] ?? check.status}  ${check.name}${check.name === 'core' ? '' : whose(check.service)}: ${check.detail}`,
      );
      const settings = (shown: Record<string, string>) =>
        Object.entries(shown).map(([key, value]) => `${key}: ${value}`);
      if (!report.edge) {
        lines.push('', ...settings(report.settings));
        return lines.join('\n');
      }
      // A split: the core's settings (without what the edge has of its own, its logins), then the edge's, each under
      // its name.
      const core = Object.fromEntries(
        Object.entries(report.settings).filter(([key]) => !(key in (report.edge?.settings ?? {}))),
      );
      // None while the core does not answer: said so, not a heading over nothing.
      if (Object.keys(core).length === 0) lines.push('', "The core's settings: not known while it does not answer");
      else lines.push('', "The core's settings:", ...settings(core).map((line) => `  ${line}`));
      lines.push(
        '',
        `This edge's settings (${report.edge.name}):`,
        ...settings(report.edge.settings).map((line) => `  ${line}`),
      );
      return lines.join('\n');
    },
  },
  'auth-methods': {
    name: 'auth methods',
    usage: '',
    summary: 'The ways of logging in that are set up here',
    request: () => ({}),
    show: (answer) => {
      const methods = answer as {
        discord: boolean;
        sso: { label: string | null } | null;
        directory: { label: string | null } | null;
      };
      return [
        `Discord: ${methods.discord ? 'on' : 'off'}`,
        `SSO (OIDC): ${methods.sso ? `on${methods.sso.label ? ` (${methods.sso.label})` : ''}` : 'off'}`,
        `Directory (LDAP): ${methods.directory ? `on${methods.directory.label ? ` (${methods.directory.label})` : ''}` : 'off'}`,
      ].join('\n');
    },
  },
  'auth-test-oidc': {
    name: 'auth test-oidc',
    usage: '[--ca <file>]',
    summary: 'Test logging in through the identity provider (OIDC), logging no one in',
    request: (words) => ({ body: { ...authoritiesOf(words) } }),
    show: (answer) => showChecks(answer),
  },
  'auth-test-ldap': {
    name: 'auth test-ldap',
    usage: '[username] [--ca <file>]',
    joined: true,
    summary: 'Test logging in with a directory account (LDAP), and look a name up (no password)',
    request: (words) => {
      const username = words.args.join(' ').trim();
      return { body: { ...(username ? { username } : {}), ...authoritiesOf(words) } };
    },
    show: (answer) => showChecks(answer),
  },
  'auth-test-discord': {
    name: 'auth test-discord',
    usage: '',
    summary: 'Test logging in with Discord (the application’s ID and secret), logging no one in',
    request: () => ({ body: {} }),
    show: (answer) => showChecks(answer),
  },
  wrapped: {
    name: 'wrapped',
    usage: '[--year 2026] [--month 3] [--last]',
    summary: 'A year in music (a month, or --last: 12 months)',
    // The time zone of this machine, so "this year" and the days are the ones here.
    request: (words) => ({ query: { ...wrappedPeriod(words), tz: -new Date().getTimezoneOffset() } }),
    show: showWrapped,
  },

  'alerts-channel': {
    name: 'alerts',
    usage: '<channel ID|none>',
    summary: 'Where jukecord tells this server about trouble (none: nowhere)',
    request: (words) => {
      const channel = words.args[0];
      const what = `say a channel ID (see ${commandWord()} settings) or none`;
      if (!channel) throw new UsageError(what);
      return { body: { channelId: channel === 'none' ? null : discordId(channel, what) } };
    },
    show: showSettings,
  },

  lyrics: {
    name: 'lyrics',
    usage: '[--synced]',
    summary: 'The lyrics of the track playing (--synced: with their times)',
    request: () => ({}),
    show: (answer, words) => {
      const lyrics = answer as {
        kind: string;
        lines: { atMs: number; text: string }[];
        text: string | null;
        source: { name: string; url: string } | null;
      };
      if (lyrics.kind === 'none') return 'No lyrics found for this track';
      if (lyrics.kind === 'instrumental') return `Instrumental (${lyrics.source?.name ?? 'LRCLIB'})`;
      // With --synced, each line after its time ("[1:02] words"); a pause is its time alone.
      const body =
        words?.flags.has('synced') && lyrics.lines.length > 0
          ? lyrics.lines.map((line) => `[${formatDuration(line.atMs)}] ${line.text}`.trimEnd()).join('\n')
          : (lyrics.text ?? '');
      return `${body}\n\nLyrics from ${lyrics.source?.name ?? 'LRCLIB'} (${lyrics.source?.url ?? 'https://lrclib.net'})`;
    },
  },
  // Also typed "jukecord stop --after-track", which main.ts turns into this.
  'stop-after': {
    name: 'stop-after',
    usage: '[on|off]',
    summary: 'Stop when this track ends (off: play on after it)',
    request: (words) => {
      const choice = words.args[0] ?? 'on';
      if (choice !== 'on' && choice !== 'off') throw new UsageError('stop-after on or off');
      return { body: { on: choice === 'on' } };
    },
    show: (answer) => ((answer as PlayerJson).stopAfter ? 'Stops after this track' : 'Plays on after this track'),
  },
  'listen-links': {
    name: 'shares',
    usage: '',
    summary: "The server's listening links that still work",
    request: () => ({}),
    show: (answer) => {
      const links = answer as {
        id: number;
        createdByName: string | null;
        createdBy: string | null;
        expiresAt: number;
        guests: number;
        maxGuests: number;
      }[];
      if (links.length === 0) return 'No listening links';
      return links
        .map(
          (link) =>
            `${link.id}  until ${localTime(link.expiresAt)}, ${link.guests} of ${counted(link.maxGuests, 'guest', 'guests')}, made by ${link.createdBy ? (link.createdByName ?? link.createdBy) : 'the host'}`,
        )
        .join('\n');
    },
  },
  'listen-link-create': {
    name: 'share',
    usage: '[--days 1|7|30]',
    summary: 'A link to listen along without a Discord account (shown once)',
    request: (words) => {
      const days = option(words, 'days', 7);
      if (days !== 1 && days !== 7 && days !== 30) throw new UsageError('--days 1, 7 or 30');
      return { body: { days } };
    },
    show: (answer) => {
      const created = answer as { url: string; link: { id: number; expiresAt: number; maxGuests: number } };
      return `${created.url}\n(link ${created.link.id}, until ${localTime(created.link.expiresAt)}, up to ${counted(created.link.maxGuests, 'guest', 'guests')}; it is not shown again)`;
    },
  },
  'listen-link-revoke': {
    name: 'unshare',
    usage: '<link ID>',
    summary: 'Revoke a listening link (its guests are out at once)',
    request: (words) => ({ params: { id: number(words.args[0], `the link ID (see ${commandWord()} shares)`) } }),
    show: showOk,
  },

  stay: {
    name: 'stay',
    usage: '<on|off>',
    summary: 'Stay in voice when everyone has left',
    request: (words) => ({ body: { on: onOff(words.args[0]) } }),
    show: (answer) =>
      (answer as { stay: boolean }).stay
        ? 'Stays in voice when everyone has left'
        : 'Leaves voice after the time alone the host set',
  },
  'vote-skip': {
    name: 'voteskip',
    usage: '<on|off>',
    summary: 'Whether Skip without the DJ role is a vote',
    request: (words) => ({ body: { on: onOff(words.args[0]) } }),
    show: (answer) =>
      (answer as { voteSkip: boolean }).voteSkip
        ? 'People without the DJ role can skip when half of the listeners agree'
        : 'Skip needs the DJ role',
  },
  'take-turns': {
    name: 'turns',
    usage: '<on|off>',
    summary: 'Take turns: tracks added go in turn',
    request: (words) => ({ body: { on: onOff(words.args[0]) } }),
    show: (answer) =>
      (answer as { takeTurns: boolean }).takeTurns
        ? 'The queue plays one track from each person in turn'
        : 'Tracks added go at the end',
  },
  'turns-now': {
    name: 'turns now',
    usage: '',
    summary: 'Put the queue in turns, once',
    request: () => ({}),
    show: (answer) => {
      const moved = (answer as { moved: number }).moved;
      return moved === 0
        ? 'The queue already takes turns'
        : `Moved ${counted(moved, 'track', 'tracks')} so people take turns`;
    },
  },
  'person-limit': {
    name: 'limit',
    usage: '<tracks, 0 for none>',
    summary: 'How many tracks each person may have queued',
    request: (words) => {
      const text = words.args[0];
      // The most the API takes, said here rather than as its field's range ("tracks is 0 to 1000") after asking.
      if (!text || !/^\d+$/.test(text) || Number(text) > PERSON_LIMIT_MAX)
        throw new UsageError(`say how many tracks, 0 to ${PERSON_LIMIT_MAX} (0 for no limit)`);
      return { body: { tracks: Number(text) } };
    },
    show: (answer) => {
      const limit = (answer as { personLimit: number }).personLimit;
      return limit === 0
        ? 'No limit of tracks per person'
        : `Each person may have ${counted(limit, 'track', 'tracks')} in the queue`;
    },
  },
  volume: {
    name: 'volume',
    usage: '<0-200>',
    summary: "The voice channel's volume, in percent",
    request: (words) => {
      const text = words.args[0];
      if (!text || !/^\d+$/.test(text) || Number(text) > 200) throw new UsageError('say a volume from 0 to 200');
      return { body: { percent: Number(text) } };
    },
    show: showSound,
  },
  sound: {
    name: 'sound',
    usage: '<original|bass|voices|bright|night>',
    summary: "The voice channel's sound, in browsers too",
    request: (words) => {
      // "original" is how the plain sound is shown, and the API's "off" is still taken.
      const typed = words.args[0] === 'original' ? 'off' : words.args[0];
      if (!typed || !(typed in PRESET_NAMES)) throw new UsageError('sound original, bass, voices, bright or night');
      return { body: { preset: typed } };
    },
    show: showSound,
  },

  likes: {
    name: 'likes',
    usage: '',
    summary: 'The tracks you liked, newest first',
    request: () => ({}),
    show: (answer) => {
      const liked = answer as { track: TrackJson }[];
      if (liked.length === 0) return 'No liked tracks';
      return liked.map((entry, index) => `${index + 1}. ${trackLine(entry.track, null)}`).join('\n');
    },
  },
  like: {
    name: 'like',
    usage: '',
    summary: 'Like the track playing now',
    request: async (_words, lookups) => ({ params: { track: await lookups.currentTrackId() } }),
    show: (answer) => `Liked: ${(answer as { track: TrackJson }).track.title}`,
  },
  unlike: {
    name: 'unlike',
    usage: '<number>',
    summary: 'Take back a like (its number in the likes list)',
    request: async (words, lookups) => ({
      params: { track: await lookups.likedTrackId(number(words.args[0], 'the number')) },
    }),
    show: showOk,
  },
  'likes-add': {
    name: 'likes add',
    usage: '[--next]',
    summary: 'Add every track you liked to the queue',
    request: (words) => ({ body: { at: words.flags.has('next') ? 'next' : 'end' } }),
    show: showAdded,
  },

  autoplay: {
    name: 'autoplay',
    usage: '<off|history|related>',
    summary: 'When the queue runs out: nothing, past plays, or related tracks',
    request: (words) => {
      const mode = words.args[0];
      if (mode !== 'off' && mode !== 'history' && mode !== 'related')
        throw new UsageError('autoplay off, history or related');
      return { body: { mode } };
    },
    show: showPlayer,
  },

  'playlist-export': {
    name: 'playlist export',
    usage: '<name> [--format text|m3u|json]',
    joined: true,
    summary: 'A saved playlist as a file, printed (redirect it into one)',
    request: (words) => {
      const format = words.flags.get('format') ?? 'text';
      if (format !== 'text' && format !== 'm3u' && format !== 'json')
        throw new UsageError('--format text, m3u or json');
      return { params: { name: rest(words, 'which playlist') }, query: { format } };
    },
    // The file as it is, so `> name.m3u` makes the file.
    show: (answer) => (answer as { content: string }).content.replace(/\n$/, ''),
  },
  'playlist-import': {
    name: 'playlist import',
    usage: '<name> <file> (quote a spaced name; - reads the file from the standard input)',
    summary: 'Make a playlist from a file: addresses, M3U or jukecord JSON',
    request: (words) => {
      const [name, file] = words.args;
      if (!name || !file) throw new UsageError('say the new playlist name and the file');
      return { body: { name, content: readFilled(file) } };
    },
    show: (answer) => {
      const result = answer as {
        playlist: { name: string };
        tracks: number;
        leftOut: number;
        cut?: number;
        most?: number;
      };
      // A file cut at the most a playlist holds says so, with how many it had (it was "500 tracks, 501 left out").
      if ((result.cut ?? 0) > 0)
        return `Imported ${result.playlist.name}: ${result.tracks} of ${result.tracks + result.leftOut} tracks; a playlist holds at most ${result.most}`;
      const left = result.leftOut > 0 ? `, ${result.leftOut} left out` : '';
      return `Imported ${result.playlist.name}: ${counted(result.tracks, 'track', 'tracks')}${left}`;
    },
  },

  // The host's settings.
  'host-settings': {
    name: 'settings list',
    usage: '',
    summary: "jukecord's own settings (the host's), by group: each value and where it is from",
    request: () => ({}),
    show: showHostSettings,
  },
  'host-setting': {
    name: 'settings get',
    usage: '<name>',
    summary: 'One jukecord setting: what it is, its value, where it is from',
    request: (words) => ({ params: { name: settingName(words.args[0]) } }),
    show: showHostSetting,
  },
  'host-settings-change': {
    name: 'settings set',
    usage: '<name> <value> [<name> <value> ...]',
    summary: 'Change jukecord settings, all or nothing (-: a value from stdin)',
    request: (words) => {
      // A setting written as an .env line has it one word where a name goes, which reads as a name with no value (or
      // the next setting as its value): said how to write it. A value may hold "=" (an address's query); a name never.
      const joined = words.args.find((word, index) => index % 2 === 0 && /^[A-Za-z][\w-]*=/.test(word));
      if (joined) {
        const at = joined.indexOf('=');
        throw new UsageError(
          `write each setting and its value apart, with a space: ${joined.slice(0, at)} ${joined.slice(at + 1)}`,
        );
      }
      if (words.args.length === 0 || words.args.length % 2 !== 0)
        throw new UsageError('say each setting and its value');
      // The standard input is read once, whole: a second "-" was saved as an empty value (the setting's default), with
      // nothing said. Refused before anything is read.
      const fromInput = words.args.filter((word, index) => index % 2 === 1 && word === '-').length;
      if (fromInput > 1)
        throw new UsageError('only one value can come from the standard input (-); set the others one at a time');
      const values: Record<string, string> = {};
      for (let index = 0; index < words.args.length; index += 2) {
        const value = words.args[index + 1] ?? '';
        // A secret typed on the line stays in the shell's history: "-" takes it from the standard input instead.
        values[settingName(words.args[index])] = value === '-' ? readImport('-').replace(/\r?\n$/, '') : value;
      }
      return { body: { values } };
    },
    show: (answer) => showChanged(answer),
  },
  'host-setting-reset': {
    name: 'settings reset',
    usage: '<name> [<name> ...]',
    summary: 'Put jukecord settings back to their defaults, several checked together',
    // Several names: one change of them all to their defaults, checked together (the names after the first were left
    // out, and SSO could not be taken off: each of its settings alone was refused by the others' rules).
    operation: (words) => (words.args.length > 1 ? 'host-settings-change' : null),
    request: (words) => {
      if (words.args.length <= 1) return { params: { name: settingName(words.args[0]) } };
      return { body: { values: Object.fromEntries(words.args.map((word) => [settingName(word), null])) } };
    },
    // A reset only takes saved values away: said as such where the value in use stays.
    show: (answer) => showChanged(answer, true),
  },
  'settings-test-database': {
    name: 'settings test-database',
    usage: '<address> [--password -] [--ca <file>]',
    joined: true,
    summary: 'Try a database’s address without saving it',
    request: (words) => ({
      body: {
        url: rest(words, 'a database’s address (postgres://..., mysql://..., sqlite:...)'),
        ...passwordOf(words),
        ...authoritiesOf(words),
      },
    }),
    show: (answer) => {
      const test = answer as {
        ok: boolean;
        where: string;
        server: string | null;
        roundTripMs: number | null;
        schema: number | null;
        latest: number;
        rows: number | null;
        newFile: boolean;
        problem: string | null;
      };
      const facts = test.newFile
        ? 'a new file, made by the move'
        : [
            test.server,
            test.roundTripMs === null ? null : `${test.roundTripMs} ms there and back`,
            test.schema === null ? null : test.schema === 0 ? 'no jukecord data' : `schema ${test.schema}`,
            test.rows === null || test.schema === 0 ? null : counted(test.rows, 'row', 'rows'),
          ]
            .filter(Boolean)
            .join(', ');
      return `${test.ok ? 'ok  ' : 'FAIL'}  ${test.where}${facts ? `: ${facts}` : ''}${test.problem ? `\n      ${test.problem}` : ''}`;
    },
  },
  'settings-test-cache': {
    name: 'settings test-cache',
    usage: '<address> [--ca <file>]',
    joined: true,
    summary: 'Try an address for the shared cache without saving it (memory, or redis://...)',
    request: (words) => ({
      body: {
        url: rest(words, 'an address for the cache (memory, redis://..., rediss://...)'),
        ...authoritiesOf(words),
      },
    }),
    show: showServerTest,
  },
  'settings-test-bus': {
    name: 'settings test-bus',
    usage: '<address> [--ca <file>]',
    joined: true,
    summary: 'Try an address for the bus without saving it (redis://...)',
    request: (words) => ({
      body: { url: rest(words, 'an address for the bus (redis://..., rediss://...)'), ...authoritiesOf(words) },
    }),
    show: showServerTest,
  },
  'settings-test-bot': {
    name: 'settings test-bot',
    usage: '[<token>|-]',
    summary: 'Try a bot’s token at Discord without saving it (none: the one in use; -: from stdin)',
    request: (words) => {
      const given = words.args[0];
      // A token typed on the line stays in the shell's history: "-" takes it from the standard input instead.
      if (given === undefined) return { body: {} };
      return {
        body: {
          token:
            given === '-'
              ? readFilled('-')
                  .replace(/\r?\n$/, '')
                  .trim()
              : given,
        },
      };
    },
    // Each check, then the bot it is.
    show: (answer) => {
      const found = answer as { bot: { id: string; name: string } | null };
      return `${showChecks(answer)}${found.bot ? `\nBot: ${found.bot.name} (${found.bot.id})` : ''}`;
    },
  },
  'settings-authorities': {
    name: 'settings ca',
    usage: '',
    summary: 'The certificate authorities every TLS connection trusts besides Node’s own, and where they come from',
    request: () => ({}),
    show: showAuthorities,
  },
  'settings-authorities-import': {
    name: 'settings ca import',
    usage: '<file>',
    joined: true,
    summary: 'Save certificate authorities from a PEM file (- reads the standard input); a restart applies them',
    request: (words) => ({ body: { pem: readFilled(rest(words, 'a PEM file of certificate authorities')) } }),
    show: (answer) => showChanged(answer),
  },
  'settings-authorities-remove': {
    name: 'settings ca remove',
    usage: '',
    summary: 'Put the certificate authorities away (Node’s own only, after a restart)',
    request: () => ({}),
    show: (answer) => showChanged(answer),
  },
  'database-move': {
    name: 'settings move-database',
    usage: '<address> [--replace] [--password -]',
    joined: true,
    summary: 'Copy every row into another database while jukecord runs',
    request: (words) => ({
      body: {
        url: rest(words, 'a database’s address'),
        ...passwordOf(words),
        ...(words.flags.has('replace') ? { replace: true } : {}),
      },
    }),
    show: showMove,
  },
  'database-move-status': {
    name: 'settings move-status',
    usage: '',
    summary: 'The database move as it stands',
    request: () => ({}),
    show: (answer) => {
      const status = answer as { state: unknown; lastFailure: { where: string; reason: string } | null };
      const failed = status.lastFailure
        ? `\nThe last switch, to ${status.lastFailure.where}, did not finish: ${status.lastFailure.reason}`
        : '';
      return `${showMove(status.state)}${failed}`;
    },
  },
  'database-move-switch': {
    name: 'settings move-switch',
    usage: '',
    summary: 'Switch to the database copied into, and start again on it',
    request: () => ({}),
    show: (answer) =>
      (answer as { restarts: boolean }).restarts
        ? 'Switching: jukecord stops, copies the last changes and starts again on the new database'
        : 'Switching: jukecord stops after the last copy; start it again to use the new database',
  },
  'database-move-cancel': {
    name: 'settings move-cancel',
    usage: '',
    summary: 'Stop the database move (the target keeps what it held)',
    request: () => ({}),
    // A cancel with no move under way stops nothing, and says so (a jukecord before 0.5 does not say: as stopped).
    show: (answer) =>
      (answer as { stopped?: boolean }).stopped === false
        ? 'There was no database move to stop'
        : 'The database move was stopped',
  },
  restart: {
    name: 'restart',
    usage: '',
    summary: 'Restart jukecord (what runs it starts it again)',
    request: () => ({}),
    show: (answer) => {
      const { supervisor } = answer as { supervisor: string };
      // Named as people know it: "launcher starts jukecord again" named a part of the program.
      const who = { docker: 'Docker', kubernetes: 'Kubernetes', launcher: 'its launcher' }[supervisor] ?? supervisor;
      return `Restarting: ${who} starts jukecord again`;
    },
  },

  search: {
    name: 'search',
    usage: '<words> [--limit 8]',
    joined: true,
    summary: 'What YouTube finds, each with the address that adds it',
    request: (words) => ({ query: { q: rest(words, 'what to search for'), limit: option(words, 'limit', 8) } }),
    show: (answer) => {
      const found = answer as {
        results: { url: string; title: string; uploader: string | null; durationMs: number | null }[];
      };
      if (found.results.length === 0) return 'Nothing was found';
      // "1. Title · Channel · 3:45", the address under it: what `jukecord add` or `jukecord play` takes.
      return found.results
        .map((result, index) => {
          const parts = [result.title, ...(result.uploader ? [result.uploader] : [])];
          if (result.durationMs !== null) parts.push(formatDuration(result.durationMs));
          return `${index + 1}. ${parts.join(' · ')}\n   ${result.url}`;
        })
        .join('\n');
    },
  },
};

/** Whether an operation's path names a server (and so the command needs one). */
export function needsGuild(operation: OperationName): boolean {
  return API[operation].path.includes('{guild}');
}

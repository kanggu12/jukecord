/**
 * The shapes the HTTP API takes and returns, as JSON Schema (written with TypeBox).
 *
 * Each schema does three jobs: Fastify checks requests against it, Fastify writes responses with it (fields not in a
 * response schema are never sent, so an internal field cannot leak by accident), and the OpenAPI document is built
 * from it. The TypeScript types of the handlers come from the same schemas, so the three cannot drift apart.
 */
import { type TSchema, Type } from 'typebox';

// "A value or null", which JSON Schema spells as a union.
export function Nullable<T extends TSchema>(schema: T) {
  return Type.Union([schema, Type.Null()]);
}

/** The schema of one field of the API, as much of it as misfit reads (TypeBox writes plain JSON Schema). */
export interface FieldSchema {
  readonly type?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly anyOf?: readonly { readonly const?: unknown }[];
  readonly description?: string;
}

// "a, b or c".
function listed(items: readonly string[]): string {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`;
}

/**
 * What is wrong with a value for a field, as the end of a sentence about it ("is 1 to 200", "is debug, info, warn or
 * error"), or null when the API takes it.
 */
export function misfit(schema: FieldSchema | undefined, value: unknown): string | null {
  if (!schema) return null;
  // A choice of fixed values (TypeBox's union of literals).
  const choices = (schema.anyOf ?? []).flatMap((option) => (option.const === undefined ? [] : [String(option.const)]));
  if (choices.length > 0) return choices.includes(String(value)) ? null : `is ${listed(choices)}`;
  if (schema.type === 'integer' || schema.type === 'number') {
    // Text that is no number at all ("abc" in a path) is not taken for zero: Number('') is 0, and a blank is no 0.
    const number = typeof value === 'string' && value.trim() === '' ? Number.NaN : Number(value);
    const low = schema.minimum ?? Number.NEGATIVE_INFINITY;
    const high = schema.maximum ?? Number.POSITIVE_INFINITY;
    const whole = schema.type === 'number' || Number.isInteger(number);
    if (Number.isFinite(number) && whole && number >= low && number <= high) return null;
    // The range in words: both ends, or the one there is ("1 to 200", "0 or more").
    const range =
      Number.isFinite(low) && Number.isFinite(high)
        ? `${low} to ${high}`
        : Number.isFinite(low)
          ? `${low} or more`
          : Number.isFinite(high)
            ? `${high} or less`
            : '';
    // A value that is no number, or no whole number where one is needed, is told what kind of number it takes, with
    // the range: "1.5" was told "is 0 or more", which 1.5 is, and "abc" "is 1 or more", which says nothing of letters.
    if (!Number.isFinite(number) || !whole) {
      const kind = schema.type === 'integer' ? 'a whole number' : 'a number';
      return range ? `is ${kind}, ${range}` : `is ${kind}`;
    }
    return `is ${range}`;
  }
  if (schema.maxLength !== undefined && String(value).length > schema.maxLength)
    return `is at most ${schema.maxLength} characters`;
  // Too short: an empty text where some is needed says so (it fell through to the field's description, "the file's
  // text (up to 1 MiB)", which read as a file too large).
  if (schema.minLength !== undefined && String(value).length < schema.minLength)
    return String(value).length === 0 ? 'is empty' : `is at least ${schema.minLength} characters`;
  return null;
}

/** A Discord server ID (a snowflake), or "local" for the queue of browser-only mode. */
export const GuildId = Type.String({ pattern: '^(\\d{17,20}|local)$', description: 'A Discord server ID, or "local"' });

/** A Discord ID of anything else (user, channel, role). */
export const Snowflake = Type.String({ pattern: '^\\d{17,20}$' });

export const TrackSchema = Type.Object(
  {
    id: Type.Integer(),
    url: Type.String({ description: 'The page of the track' }),
    title: Type.String(),
    uploader: Nullable(Type.String()),
    durationMs: Nullable(Type.Integer({ description: 'Null for live streams and sites that do not say' })),
    thumbnail: Nullable(Type.String()),
  },
  { title: 'Track' },
);

export const QueueItemSchema = Type.Object(
  {
    id: Type.Integer(),
    position: Type.Integer({ description: '0 is next' }),
    track: TrackSchema,
    addedBy: Nullable(
      Type.String({
        description:
          'Discord user ID; "autoplay" for what autoplay queued; null for the host; "someone" for anyone else, to a guest of a listening link, who is given names, not IDs',
      }),
    ),
    addedByName: Nullable(Type.String()),
    addedAt: Type.Integer(),
  },
  { title: 'QueueItem' },
);

export const QueueSchema = Type.Object(
  {
    items: Type.Array(QueueItemSchema),
    version: Type.Integer({
      description:
        'Grows by one with every change of the queue; starts from the clock when jukecord starts, so it only grows',
    }),
  },
  { title: 'Queue' },
);

export const PlayerSchema = Type.Object(
  {
    guildId: Type.String(),
    status: Type.Union([
      Type.Literal('idle'),
      Type.Literal('loading'),
      Type.Literal('playing'),
      Type.Literal('paused'),
    ]),
    track: Nullable(TrackSchema),
    addedBy: Nullable(
      Type.String({
        description:
          'Who added the track, as a queue item says it ("someone" for anyone but the host and autoplay, to a guest)',
      }),
    ),
    addedByName: Nullable(Type.String()),
    positionMs: Type.Number({ description: 'Where the track was at time "at"; while playing, add the time since' }),
    at: Type.Integer({ description: 'Server time of positionMs, in milliseconds since the epoch' }),
    durationMs: Nullable(Type.Integer()),
    error: Nullable(Type.String()),
    repeat: Type.Union([Type.Literal('off'), Type.Literal('track'), Type.Literal('queue')]),
    progress: Nullable(Type.Number({ description: 'Download progress (0 to 1) while loading' })),
    version: Type.Integer({
      description:
        'Grows with every change of the player; starts from the clock when jukecord starts, so it only grows',
    }),
    notice: Nullable(
      Type.String({
        description: 'What the player did by itself ("Title: taken out of the looping queue"); kept until a change',
      }),
    ),
    waiting: Type.Boolean({ description: 'Whether the loading track waits for its turn among the fetches' }),
    stopAfter: Type.Boolean({ description: 'Whether the player stops when the current track ends' }),
    autoplay: Type.Union([Type.Literal('off'), Type.Literal('history'), Type.Literal('related')], {
      description: 'When the queue runs out: nothing, a track from past plays, or one related to the last track',
    }),
  },
  { title: 'Player' },
);

/** A skip's answer: the player after it, and how the vote stands when it was a vote the track did not go by. */
export const SkipSchema = Type.Object(
  {
    ...PlayerSchema.properties,
    votes: Nullable(
      Type.Object(
        { votes: Type.Integer(), needed: Type.Integer() },
        { description: 'The votes to skip that count, and the votes it takes; null when the track went' },
      ),
    ),
  },
  { title: 'Skip' },
);

export const AddResultSchema = Type.Object(
  {
    items: Type.Array(QueueItemSchema),
    skippedTooLong: Type.Integer(),
    skippedFull: Type.Integer(),
    skippedLimit: Type.Integer({ description: "Left out: over the server's limit of tracks per person" }),
    skippedNotFound: Type.Integer({
      description: 'Tracks of a Deezer, Spotify or Apple Music link not found on YouTube',
    }),
    started: Type.Boolean({
      description:
        'Whether the first item began playing at once: it is the current track, out of the queue, and the others stand one place nearer the front than their positions',
    }),
  },
  { title: 'AddResult' },
);

export const HistoryEntrySchema = Type.Object(
  {
    id: Type.Integer(),
    track: TrackSchema,
    addedBy: Nullable(Type.String()),
    addedByName: Nullable(Type.String()),
    playedAt: Type.Integer(),
    playedMs: Type.Integer(),
  },
  { title: 'HistoryEntry' },
);

export const PlaylistSchema = Type.Object(
  {
    id: Type.Integer(),
    name: Type.String(),
    createdBy: Nullable(Type.String()),
    createdAt: Type.Integer(),
    updatedAt: Type.Integer(),
    size: Type.Integer(),
  },
  { title: 'Playlist' },
);

export const VoiceSchema = Type.Object(
  {
    current: Nullable(Type.Object({ channelId: Type.String(), name: Type.String() })),
    channels: Type.Array(Type.Object({ id: Type.String(), name: Type.String(), people: Type.Integer() })),
  },
  { title: 'Voice' },
);

const Count = Type.Object({ plays: Type.Integer(), playedMs: Type.Integer() });

export const StatsSchema = Type.Object(
  {
    span: Type.Integer({ description: 'Days covered' }),
    from: Type.String({ description: 'The first day, YYYY-MM-DD in the time zone asked for' }),
    plays: Type.Integer(),
    playedMs: Type.Integer(),
    tracks: Type.Integer(),
    people: Type.Integer(),
    days: Type.Array(Type.Object({ day: Type.String(), plays: Type.Integer(), playedMs: Type.Integer() })),
    hours: Type.Array(Type.Integer(), { minItems: 24, maxItems: 24 }),
    topTracks: Type.Array(Type.Object({ track: TrackSchema, plays: Type.Integer(), playedMs: Type.Integer() })),
    topPeople: Type.Array(
      Type.Object({
        userId: Nullable(Type.String()),
        name: Nullable(Type.String()),
        avatar: Nullable(Type.String()),
        plays: Count.properties.plays,
        playedMs: Count.properties.playedMs,
      }),
    ),
  },
  { title: 'Stats' },
);

// One time's top person: who, by name and avatar as jukecord met them, and how much of theirs played.
const Person = Type.Object({
  userId: Nullable(Type.String({ description: 'Discord user ID; null for the host' })),
  name: Nullable(Type.String()),
  avatar: Nullable(Type.String()),
  plays: Type.Integer(),
  playedMs: Type.Integer(),
});

export const WrappedSchema = Type.Object(
  {
    period: Type.Object({
      kind: Type.Union([Type.Literal('year'), Type.Literal('month'), Type.Literal('last-12-months')]),
      key: Type.String({ description: 'The time as it is asked for: 2026, 2026-03 or last-12-months' }),
      from: Type.String({ description: 'The first day, YYYY-MM-DD in the time zone asked for' }),
      to: Type.String({ description: 'The last day: today while the time lasts' }),
    }),
    plays: Type.Integer(),
    playedMs: Type.Integer(),
    tracks: Type.Integer({ description: 'Different tracks played' }),
    people: Type.Integer({ description: 'People whose tracks were played (the host counts as one)' }),
    days: Type.Integer({ description: 'Days with music' }),
    topTracks: Type.Array(Type.Object({ track: TrackSchema, plays: Type.Integer(), playedMs: Type.Integer() }), {
      maxItems: 5,
    }),
    topPeople: Type.Array(Person, { maxItems: 5 }),
    weekdays: Type.Array(Type.Integer(), {
      minItems: 7,
      maxItems: 7,
      description: 'Plays by day of the week, Sunday first',
    }),
    hours: Type.Array(Type.Integer(), { minItems: 24, maxItems: 24, description: 'Plays by hour of the day' }),
    longestDay: Nullable(
      Type.Object(
        { day: Type.String(), plays: Type.Integer(), playedMs: Type.Integer() },
        { description: 'The day with the most time listened' },
      ),
    ),
    firstTrack: Nullable(
      Type.Object(
        {
          track: TrackSchema,
          playedAt: Type.Integer(),
          addedBy: Nullable(Type.String()),
          addedByName: Nullable(Type.String()),
        },
        { description: 'The first track played in the time' },
      ),
    ),
    song: Nullable(
      Type.Object(
        {
          track: TrackSchema,
          plays: Type.Integer(),
          playedMs: Type.Integer(),
          days: Type.Integer({ description: 'The days it was played on' }),
        },
        { description: 'The song of the time: the track played on the most days, then the most times' },
      ),
    ),
    keptFrom: Nullable(
      Type.String({ description: 'The first day the history still reaches, when the time goes back further' }),
    ),
    years: Type.Array(Type.String(), { description: 'The years with plays, newest first' }),
    months: Type.Array(Type.String(), { description: 'The months with plays (YYYY-MM), newest first' }),
  },
  { title: 'Wrapped' },
);

/**
 * A sound preset of the voice channel, which browsers listening along apply too: the presets of core/sound.ts, written
 * out so that TypeBox keeps each one's literal type (tests/unit/sound.test.ts holds the two lists together).
 */
export const SoundPresetSchema = Type.Union(
  [Type.Literal('off'), Type.Literal('bass'), Type.Literal('voices'), Type.Literal('bright'), Type.Literal('night')],
  { description: 'off, more bass, clearer voices, brighter, or night mode' },
);

export const SettingsSchema = Type.Object(
  {
    djRoleId: Nullable(Type.String()),
    roles: Type.Array(Type.Object({ id: Type.String(), name: Type.String(), color: Type.Integer() })),
    alertsChannelId: Nullable(Type.String({ description: 'Where jukecord tells this server about trouble' })),
    channels: Type.Array(Type.Object({ id: Type.String(), name: Type.String() }), {
      description: 'The text channels the bot may post in',
    }),
    voteSkip: Type.Boolean({ description: 'Skip from someone without the DJ role is a vote (with a DJ role set)' }),
    takeTurns: Type.Boolean({ description: 'The queue plays one track from each person in turn' }),
    personLimit: Type.Integer({ description: 'How many tracks each person may have queued; 0 for no limit' }),
    stay: Type.Boolean({ description: 'The bot stays in voice when everyone has left' }),
    volume: Type.Integer({ description: "The voice channel's volume, in percent" }),
    sound: SoundPresetSchema,
  },
  { title: 'Settings' },
);

export const StatusSchema = Type.Object(
  {
    version: Type.String(),
    discord: Type.Boolean({ description: 'Whether the bot is connected to Discord' }),
    // Why the bot is not logged in, after a login that failed (jukecord runs browser-only meanwhile); null otherwise.
    discordTrouble: Nullable(
      Type.Object(
        {
          kind: Type.Union([Type.Literal('unreachable'), Type.Literal('refused')], {
            description:
              'Discord could not be reached (tried again), or it refused the bot token (not until it changes)',
          }),
          why: Nullable(Type.String({ description: 'What the connection met, when Discord could not be reached' })),
        },
        { description: 'Why the bot is not logged in, after a login that failed; null otherwise' },
      ),
    ),
    mode: Type.Union([Type.Literal('discord'), Type.Literal('browser-only')]),
    uptimeMs: Type.Integer(),
    login: Type.Object({ discord: Type.Boolean({ description: 'Whether logging in with Discord is set up' }) }),
    lyrics: Type.Boolean({ description: 'Whether lyrics are looked up here (JUKECORD_LYRICS)' }),
    database: Type.Union(
      [Type.Literal('sqlite'), Type.Literal('postgres'), Type.Literal('mysql'), Type.Literal('mariadb')],
      {
        description: 'The kind of database jukecord keeps its data in (JUKECORD_DATABASE_URL)',
      },
    ),
    databaseAnswers: Type.Optional(
      Type.Boolean({ description: 'Whether that database answers now, as /readyz says (absent before 0.7.1)' }),
    ),
  },
  { title: 'Status' },
);

export const GuildSchema = Type.Object(
  {
    id: Type.String(),
    name: Type.String(),
    icon: Nullable(Type.String()),
    mayControl: Type.Boolean(),
    mayManage: Type.Boolean(),
  },
  { title: 'Guild' },
);

export const ScopeSchema = Type.Union([Type.Literal('read'), Type.Literal('control'), Type.Literal('admin')]);

export const MeSchema = Type.Object(
  {
    kind: Type.Union(
      [
        Type.Literal('host'),
        Type.Literal('user'),
        Type.Literal('friend'),
        Type.Literal('member'),
        Type.Literal('guest'),
      ],
      {
        description:
          "friend: let in by the host with a login link; member: logged in through the host's identity provider (OIDC) or directory (LDAP); guest: in with a listening link",
      },
    ),
    id: Nullable(Type.String()),
    name: Type.String(),
    avatar: Nullable(Type.String()),
    scope: ScopeSchema,
    csrf: Nullable(Type.String({ description: 'Send as the x-jukecord-csrf header with every change (panel only)' })),
    bot: Nullable(Type.Object({ id: Type.String(), name: Type.String(), avatar: Nullable(Type.String()) })),
    guest: Nullable(
      Type.Object(
        { guildId: Type.String(), expiresAt: Type.Integer() },
        { description: "A guest's server, and when its listening link stops working" },
      ),
    ),
    member: Nullable(
      Type.Object(
        {
          provider: Type.Union([Type.Literal('oidc'), Type.Literal('ldap')]),
          level: ScopeSchema,
        },
        {
          description:
            'For a member, and a Discord user who logged in through OIDC: where they logged in, and the level their groups gave (admin: what the host may; control: change the music everywhere; read: look and listen); it changes at their next login',
        },
      ),
    ),
  },
  { title: 'Me' },
);

export const TokenSchema = Type.Object(
  {
    id: Type.Integer(),
    name: Type.String(),
    kind: Type.Union([Type.Literal('host'), Type.Literal('user')]),
    userId: Nullable(Type.String()),
    scope: ScopeSchema,
    createdAt: Type.Integer(),
    usedAt: Nullable(Type.Integer()),
  },
  { title: 'Token' },
);

export const SessionSchema = Type.Object(
  {
    id: Type.String({ description: "The login's ID: the start of the hash of its cookie, never the cookie itself" }),
    way: Type.Union([Type.Literal('link'), Type.Literal('discord'), Type.Literal('oidc'), Type.Literal('ldap')], {
      description: 'How it logged in: a login link, Discord, the identity provider (SSO), or the directory',
    }),
    kind: Type.Union([Type.Literal('host'), Type.Literal('user'), Type.Literal('friend'), Type.Literal('member')]),
    userId: Nullable(Type.String({ description: "The Discord user's ID, or the member's key" })),
    name: Nullable(Type.String()),
    scope: ScopeSchema,
    createdAt: Type.Integer(),
    seenAt: Type.Integer(),
    expiresAt: Type.Integer(),
    current: Type.Boolean({ description: 'Whether it is the login that asks' }),
    wayOff: Type.Boolean({
      description:
        'Whether its way of logging in (SSO, the directory) is no longer set up here: it logs nobody in while so, and lets in again once the way is back',
    }),
  },
  { title: 'Session' },
);

export const TokenCreatedSchema = Type.Object(
  {
    token: Type.String({ description: 'The secret: shown this once, stored only as a hash' }),
    info: TokenSchema,
  },
  { title: 'TokenCreated' },
);

export const LogRecordSchema = Type.Object(
  {
    time: Type.String(),
    level: Type.Union([Type.Literal('debug'), Type.Literal('info'), Type.Literal('warn'), Type.Literal('error')]),
    component: Type.String(),
    msg: Type.String(),
    fields: Type.Record(Type.String(), Type.Unknown()),
  },
  { title: 'LogRecord' },
);

export const DoctorSchema = Type.Object(
  {
    ok: Type.Boolean({ description: 'False when any check failed' }),
    checks: Type.Array(
      Type.Object({
        name: Type.String(),
        status: Type.Union([Type.Literal('ok'), Type.Literal('warn'), Type.Literal('fail')]),
        detail: Type.String(),
        service: Type.Optional(
          Type.Union([Type.Literal('core'), Type.Literal('edge')], {
            description: "In a split jukecord, whose part it is: the core's, or the answering edge's own",
          }),
        ),
      }),
    ),
    settings: Type.Record(Type.String(), Type.String(), {
      description: "The settings in effect (in a split, the core's), secrets only as set or not set",
    }),
    edge: Type.Optional(
      Type.Object(
        {
          name: Type.String({ description: 'The edge that answered, by its name on the bus' }),
          settings: Type.Record(Type.String(), Type.String()),
        },
        { description: "In a split jukecord, the answering edge's own settings in effect, from its own environment" },
      ),
    ),
  },
  { title: 'Doctor' },
);

/** What the login page shows: the ways of logging in that are set up here, with the words of their keys. */
export const AuthMethodsSchema = Type.Object(
  {
    discord: Type.Boolean({ description: 'Whether logging in with Discord is set up' }),
    sso: Nullable(
      Type.Object(
        {
          label: Nullable(
            Type.String({ description: "The login key's words as the host wrote them; null: the panel's own" }),
          ),
        },
        { description: "Logging in through the host's identity provider (OIDC); null when it is not set up" },
      ),
    ),
    directory: Nullable(
      Type.Object(
        {
          label: Nullable(
            Type.String({ description: "The form key's words as the host wrote them; null: the panel's own" }),
          ),
        },
        { description: 'Logging in with a directory account (LDAP, Active Directory); null when it is not set up' },
      ),
    ),
  },
  { title: 'AuthMethods' },
);

// One finding of a settings test, as the doctor's.
const CheckSchema = Type.Object({
  name: Type.String(),
  status: Type.Union([Type.Literal('ok'), Type.Literal('warn'), Type.Literal('fail')]),
  detail: Type.String(),
});

/** Settings not saved yet to test instead of the ones in use, by their environment names (JUKECORD_OIDC_*...). */
export const LoginSettingsSchema = Type.Record(Type.String({ maxLength: 64 }), Type.String({ maxLength: 4000 }), {
  // As many as there are login settings, and a few to spare for the names a test refuses one by one.
  maxProperties: 40,
  description:
    'Values to test in place of the ones in use, by environment name; the others stay as they are. A secret left out is the one in use.',
});

export const OidcTestSchema = Type.Object(
  {
    ok: Type.Boolean({ description: 'False when any check failed' }),
    checks: Type.Array(CheckSchema),
  },
  { title: 'OidcTest' },
);

export const LdapTestSchema = Type.Object(
  {
    ok: Type.Boolean({ description: 'False when any check failed' }),
    checks: Type.Array(CheckSchema),
    groups: Nullable(Type.Array(Type.String(), { description: "The person's groups by DN, when a name was given" })),
    level: Type.Union([ScopeSchema, Type.Null()], {
      description: 'The level those groups give (null: the person would be refused, or no name was given)',
    }),
  },
  { title: 'LdapTest' },
);

export const DiscordTestSchema = Type.Object(
  {
    ok: Type.Boolean({ description: 'False when any check failed' }),
    checks: Type.Array(CheckSchema),
  },
  { title: 'DiscordTest' },
);

export const BotTestSchema = Type.Object(
  {
    ok: Type.Boolean({ description: 'False when any check failed (Discord refused the token, or was not reached)' }),
    checks: Type.Array(CheckSchema),
    // The bot the token is, when Discord takes it.
    bot: Nullable(
      Type.Object({
        id: Type.String({ description: "The bot's user ID, which is its application's too" }),
        name: Type.String({ description: "The bot's name at Discord" }),
      }),
    ),
  },
  { title: 'BotTest' },
);

export const ErrorSchema = Type.Object(
  {
    error: Type.Object({
      code: Type.String({
        description: 'invalid, unauthorized, forbidden, not-found, conflict, too-many, unavailable',
      }),
      message: Type.String(),
      // A refused change of the host's settings says each problem with the settings it is about.
      problems: Type.Optional(
        Type.Array(Type.Object({ names: Type.Array(Type.String()), message: Type.String() }), {
          description: 'A refused change of settings: each problem and the settings it is about',
        }),
      ),
    }),
  },
  { title: 'Error' },
);

/** An empty answer: the change was made and there is nothing to show. */
export const OkSchema = Type.Object({ ok: Type.Literal(true) }, { title: 'Ok' });

/** How many things a change removed. */
export const RemovedSchema = Type.Object({ removed: Type.Integer() }, { title: 'Removed' });

/** How many logins an end of them ended. */
export const EndedSchema = Type.Object({ ended: Type.Integer() }, { title: 'Ended' });

/** The lyrics of the track playing. */
export const LyricsSchema = Type.Object(
  {
    trackId: Type.Integer({ description: 'The track they are for (the one playing when asked)' }),
    kind: Type.Union(
      [Type.Literal('synced'), Type.Literal('plain'), Type.Literal('instrumental'), Type.Literal('none')],
      {
        description: 'synced: timed lines; plain: words without timings; instrumental: no words; none: none found',
      },
    ),
    lines: Type.Array(
      Type.Object({
        atMs: Type.Integer({ description: 'When the line starts, in milliseconds from the start of the track' }),
        text: Type.String({ description: 'Its words; empty for a pause' }),
      }),
      { description: 'The timed lines, for kind synced; empty otherwise' },
    ),
    text: Nullable(Type.String({ description: 'The words without timings' })),
    source: Nullable(
      Type.Object({ name: Type.String(), url: Type.String() }, { description: 'Where they come from (LRCLIB)' }),
    ),
  },
  { title: 'Lyrics' },
);

/** A listening link as it is listed: never its code, which is shown once, when it is made. */
export const ListenLinkSchema = Type.Object(
  {
    id: Type.Integer(),
    createdBy: Nullable(Type.String({ description: 'Discord user ID; null for the host' })),
    createdByName: Nullable(Type.String()),
    createdAt: Type.Integer(),
    expiresAt: Type.Integer({ description: 'When it stops working, and its guests are out' }),
    guests: Type.Integer({ description: 'The browsers in with it now' }),
    maxGuests: Type.Integer({ description: 'The most browsers it lets in at once' }),
  },
  { title: 'ListenLink' },
);

export const ListenLinkCreatedSchema = Type.Object(
  {
    url: Type.String({ description: 'The link to give guests: shown in this answer only, stored only as a hash' }),
    link: ListenLinkSchema,
  },
  { title: 'ListenLinkCreated' },
);

/** A voice channel's sound: its volume and its preset (browsers listening along apply the preset). */
export const SoundSchema = Type.Object(
  {
    volume: Type.Integer({ description: "The voice channel's volume, in percent (each browser keeps its own)" }),
    preset: SoundPresetSchema,
  },
  { title: 'Sound' },
);

/** How many queued tracks a change moved to another place. */
export const MovedSchema = Type.Object({ moved: Type.Integer() }, { title: 'Moved' });

/** One thing a search found: a track not added yet, so without an ID (its address adds it). */
export const SearchResultSchema = Type.Object(
  {
    url: Type.String({ description: 'The page of the track: give it to add or play-now' }),
    title: Type.String(),
    uploader: Nullable(Type.String()),
    durationMs: Nullable(Type.Integer()),
    thumbnail: Nullable(Type.String()),
  },
  { title: 'SearchResult' },
);

export const SearchSchema = Type.Object(
  {
    query: Type.String({ description: 'The words searched for, as the search read them' }),
    results: Type.Array(SearchResultSchema),
  },
  { title: 'Search' },
);

/** A track a login liked, with when. */
export const LikedSchema = Type.Object(
  {
    track: TrackSchema,
    likedAt: Type.Integer({ description: 'When it was liked, in milliseconds since the epoch' }),
  },
  { title: 'Liked' },
);

/** A saved playlist as a file. */
export const PlaylistFileSchema = Type.Object(
  {
    name: Type.String(),
    format: Type.Union([Type.Literal('text'), Type.Literal('m3u'), Type.Literal('json')]),
    filename: Type.String({ description: 'A name to save it under' }),
    content: Type.String({ description: "The file's text" }),
  },
  { title: 'PlaylistFile' },
);

/** What an import made. */
export const ImportResultSchema = Type.Object(
  {
    playlist: PlaylistSchema,
    tracks: Type.Integer({ description: 'How many tracks the playlist holds' }),
    leftOut: Type.Integer({ description: 'Entries left out: not found, not an address, or past the limits' }),
    cut: Type.Integer({ description: 'Of those, how many were past the most a playlist holds (most)' }),
    most: Type.Integer({ description: 'The most tracks a playlist holds, saved or imported' }),
  },
  { title: 'ImportResult' },
);

// Words in each language the panel speaks (the settings' labels and lines).
const WordsSchema = Type.Object({ en: Type.String(), ko: Type.String() });

/** One host setting as the settings page shows it: what it is, its value, where that comes from, and its state. */
export const SettingStateSchema = Type.Object(
  {
    name: Type.String({ description: 'Its environment variable, which is its name everywhere' }),
    group: Type.String({ description: 'The group of the settings page it is in' }),
    part: Nullable(Type.String({ description: 'The part of its group (the ways of logging in), if any' })),
    kind: Type.Union([
      Type.Literal('text'),
      Type.Literal('secret'),
      Type.Literal('url'),
      Type.Literal('integer'),
      Type.Literal('duration'),
      Type.Literal('size'),
      Type.Literal('boolean'),
      Type.Literal('choice'),
      Type.Literal('time'),
      Type.Literal('list'),
    ]),
    label: WordsSchema,
    help: WordsSchema,
    default: Nullable(Type.String({ description: 'The default as the environment would hold it' })),
    defaultNote: Nullable(WordsSchema),
    min: Nullable(Type.String()),
    max: Nullable(Type.String()),
    choices: Nullable(Type.Array(Type.String())),
    separator: Nullable(Type.String({ description: 'What a list’s items are written apart with' })),
    off: Nullable(Type.String({ description: 'The word that turns it off' })),
    words: Nullable(Type.Array(Type.String(), { description: 'Yes and no as it writes them' })),
    maxLength: Nullable(Type.Integer()),
    applies: Type.Union([Type.Literal('now'), Type.Literal('restart')]),
    bootstrap: Type.Boolean({ description: 'Needed before the database opens (kept in settings.json)' }),
    secret: Type.Boolean({ description: 'Never shown: only whether it is set' }),
    roles: Type.Array(Type.String(), { description: 'The services of a split jukecord it changes something in' }),
    value: Nullable(Type.String({ description: 'Its text as it reads after a restart; null when unset or a secret' })),
    set: Type.Boolean(),
    shown: Nullable(Type.String({ description: 'The database’s address in words, without its user or password' })),
    source: Type.Union([Type.Literal('environment'), Type.Literal('saved'), Type.Literal('default')]),
    variable: Nullable(Type.String({ description: 'The variable that sets it, when the environment does' })),
    editable: Type.Boolean(),
    locked: Nullable(Type.Union([Type.Literal('environment'), Type.Literal('split'), Type.Literal('start')])),
    revision: Type.Integer({ description: 'Its saved revision (0: never saved), for a change to say what it read' }),
    pending: Type.Boolean({ description: 'Its value waits for a restart' }),
    running: Nullable(Type.String({ description: 'The value in use while one waits for a restart' })),
    refused: Nullable(Type.String({ description: 'Why its saved value was refused when jukecord started' })),
    // Named here, or the answer's serializer leaves it out: the page's "saved …, hidden by the environment" and its
    // Remove key read it (src/settings/service.ts fills it in).
    savedUnder: Nullable(
      Type.Object(
        { value: Nullable(Type.String({ description: 'The value saved; null for a secret, which is never shown' })) },
        {
          description:
            "A value saved under the environment's, which the environment hides and which applies again once it no longer sets the setting; null when none is",
        },
      ),
    ),
    service: Nullable(
      Type.Union([Type.Literal('core'), Type.Literal('edge')], {
        description:
          "In a split jukecord, whose value this is: the answering edge's own (from its environment), or the core's; null in one process",
      }),
    ),
  },
  { title: 'Setting' },
);

/** A database move as it stands. */
export const MoveSchema = Type.Object(
  {
    phase: Type.Union([
      Type.Literal('copying'),
      Type.Literal('copied'),
      Type.Literal('failed'),
      Type.Literal('switching'),
    ]),
    where: Type.String({ description: 'The target in words, never its user or password' }),
    kind: Nullable(Type.String()),
    replace: Type.Boolean(),
    startedAt: Type.Integer(),
    finishedAt: Nullable(Type.Integer()),
    rows: Type.Integer({ description: 'Rows copied so far' }),
    total: Type.Integer({ description: 'Rows there are to copy' }),
    table: Nullable(Type.String({ description: 'The table being copied' })),
    ms: Nullable(Type.Integer({ description: 'How long the copy took' })),
    error: Nullable(Type.String()),
  },
  { title: 'DatabaseMove' },
);

/** The move under way or done, and the last switch that did not finish. */
export const MoveStateSchema = Type.Object(
  {
    state: Nullable(MoveSchema),
    lastFailure: Nullable(
      Type.Object({ at: Type.Integer(), where: Type.String(), reason: Type.String() }, { title: 'MoveFailure' }),
    ),
  },
  { title: 'DatabaseMoveState' },
);

/** A database move's cancel: done, and whether there was a move to stop (a cancel of none changes nothing). */
export const MoveCancelledSchema = Type.Object(
  {
    ok: Type.Literal(true),
    stopped: Type.Boolean({
      description: 'Whether a move was under way (copying, copied or failed) and is now stopped',
    }),
  },
  { title: 'DatabaseMoveCancelled' },
);

/** Every host setting, the restart that waits, and the database move. */
/** The host's certificate authorities: where they come from and what their file holds. */
export const AuthoritiesSchema = Type.Object(
  {
    file: Nullable(Type.String({ description: 'The file JUKECORD_CA_FILE names, as it reads after a restart' })),
    source: Type.Union([Type.Literal('environment'), Type.Literal('saved'), Type.Literal('default')]),
    variable: Nullable(Type.String({ description: 'The variable that sets it, when the environment does' })),
    locked: Nullable(Type.Union([Type.Literal('environment'), Type.Literal('split'), Type.Literal('start')])),
    kept: Type.Boolean({ description: 'A file the settings keep in the data folder (removed with the setting)' }),
    certificates: Type.Array(
      Type.Object(
        {
          subject: Type.String(),
          issuer: Type.String(),
          validFrom: Type.String({ description: 'ISO time' }),
          validTo: Type.String({ description: 'ISO time' }),
          authority: Type.Boolean({ description: 'An authority’s certificate (CA:TRUE)' }),
          fingerprint: Type.String({ description: 'SHA-256' }),
        },
        { title: 'Certificate' },
      ),
    ),
    problem: Nullable(Type.String({ description: 'Why the file cannot be read now' })),
    pending: Type.Boolean({ description: 'They differ from the ones in use: a restart applies them' }),
    inUse: Type.Integer({ description: 'How many this process trusts besides Node’s own' }),
    revision: Type.Integer(),
  },
  { title: 'Authorities' },
);

export const SettingsViewSchema = Type.Object(
  {
    groups: Type.Array(
      Type.Object({
        id: Type.String(),
        label: WordsSchema,
        parts: Type.Optional(Type.Array(Type.Object({ id: Type.String(), label: WordsSchema }))),
      }),
    ),
    settings: Type.Array(SettingStateSchema),
    restart: Type.Object({
      pending: Type.Array(Type.String(), { description: 'The settings whose change waits for a restart' }),
      supervisor: Type.String({
        description: 'What starts jukecord again: docker, kubernetes, systemd, launcher, none',
      }),
      refusal: Nullable(Type.String({ description: 'Why a restart cannot be asked for here' })),
    }),
    role: Type.Union([Type.Literal('all'), Type.Literal('core'), Type.Literal('edge')]),
    strays: Type.Array(Type.String(), { description: 'Saved names that are no setting kept where they are' }),
    move: MoveStateSchema,
    services: Type.Array(
      Type.Object(
        {
          role: Type.Union([Type.Literal('core'), Type.Literal('edge')]),
          name: Type.String({ description: "Its run's name on the bus" }),
          version: Type.String(),
          startedAt: Nullable(Type.Integer()),
          ready: Nullable(Type.Boolean()),
          seenAt: Type.Integer({ description: 'When it was last heard of' }),
        },
        { title: 'Service' },
      ),
      { description: 'The services of a split jukecord: the core and each edge (none in one process)' },
    ),
    authorities: AuthoritiesSchema,
    edge: Nullable(
      Type.String({
        description: 'The edge that answered (its name on the bus), whose own values the settings marked edge are',
      }),
    ),
    // Where Docker Compose publishes jukecord on its machine; null where nothing publishes it.
    published: Nullable(
      Type.Object(
        {
          address: Type.String({ description: 'The address of its machine Compose publishes it on (JUKECORD_BIND)' }),
          port: Type.Integer({ description: 'The port it is published on there (JUKECORD_PUBLISHED_PORT)' }),
        },
        { description: 'Where Docker Compose publishes jukecord on its machine; null where nothing publishes it' },
      ),
    ),
    // How a database move is done by hand where nothing starts jukecord again; null where the page can do one.
    byHand: Type.Optional(
      Nullable(
        Type.Object(
          {
            command: Type.String({ description: 'The jukecord command as its host types it where this jukecord runs' }),
            database: Type.String({
              description: 'The database in use as db copy takes it: sqlite:<file>, or configured for a server',
            }),
          },
          { description: 'How a database move is done by hand; null where the page can do one' },
        ),
      ),
    ),
    // Where the data of the SQLite database in use was copied to be used, and when; null when it was not.
    copiedTo: Type.Optional(
      Nullable(
        Type.Object(
          {
            to: Type.String({ description: 'The database its data went to, in words without a password' }),
            at: Type.Integer({ description: 'When (milliseconds since the epoch)' }),
          },
          { description: 'Where the data of the SQLite database in use was copied to be used; null when it was not' },
        ),
      ),
    ),
    // The address the Discord login sends people back to, which the application's OAuth2 redirects must list. Left out
    // by a split's core of an older release alone (while its services are updated one after another).
    discordRedirect: Type.Optional(
      Type.String({
        description:
          'Where the Discord login sends people back to (<public address>/auth/callback), as the settings read now: the application’s OAuth2 redirects must list it',
      }),
    ),
    // The same for single sign-on, and the bot's ID: left out by an older release's core too.
    ssoRedirect: Type.Optional(
      Type.String({
        description:
          'Where the identity provider sends people back to (<public address>/auth/sso/callback), as the settings read now: its client must list it',
      }),
    ),
    discordBot: Type.Optional(
      Nullable(Type.String({ description: 'The bot’s ID, as its token says it; null without a token' })),
    ),
  },
  { title: 'HostSettings' },
);

/** What a change did: each setting it touched (a secret's values never), and every setting after it. */
export const SettingsChangedSchema = Type.Object(
  {
    changed: Type.Array(
      Type.Object({
        name: Type.String(),
        from: Nullable(Type.String()),
        to: Nullable(Type.String()),
        applies: Type.Union([Type.Literal('now'), Type.Literal('restart')]),
      }),
    ),
    view: SettingsViewSchema,
    refused: Type.Optional(
      Type.Array(Type.Object({ name: Type.String(), message: Type.String() }), {
        description:
          'The names a reset of several left out, each as one that cannot be put back here by itself, and why; the others were put back',
      }),
    ),
  },
  { title: 'SettingsChanged' },
);

/** What a test of a database's address found. */
export const DatabaseTestSchema = Type.Object(
  {
    ok: Type.Boolean({ description: 'Whether jukecord can move there' }),
    where: Type.String({ description: 'The address in words, never its user or password' }),
    kind: Nullable(Type.String()),
    server: Nullable(Type.String({ description: 'The program and its version' })),
    roundTripMs: Nullable(Type.Number()),
    schema: Nullable(Type.Integer({ description: 'The jukecord schema it holds (0: none)' })),
    latest: Type.Integer({ description: "This jukecord's schema" }),
    rows: Nullable(Type.Integer({ description: "The rows of jukecord's tables there" })),
    inUse: Type.Boolean({ description: 'It is the database jukecord uses now' }),
    newFile: Type.Boolean({ description: 'A SQLite file that is not there yet (the move makes it)' }),
    problem: Nullable(Type.String({ description: 'Why it cannot be moved to, in one sentence' })),
  },
  { title: 'DatabaseTest' },
);

/** A test of an address for the shared cache or the bus. */
export const ServerTestSchema = Type.Object(
  {
    ok: Type.Boolean({ description: 'Whether jukecord reached it and it answered' }),
    where: Type.String({ description: 'The address in words, never its user or password' }),
    server: Nullable(Type.String({ description: 'The program and its version' })),
    roundTripMs: Nullable(Type.Number({ description: 'A ping there and back, in milliseconds' })),
    problem: Nullable(Type.String({ description: 'Why it cannot be used, in one sentence' })),
  },
  { title: 'ServerTest' },
);

/** A restart or a switch asked for: what starts jukecord again. */
export const RestartSchema = Type.Object(
  {
    supervisor: Type.String({ description: 'What starts jukecord again' }),
    restarts: Type.Boolean({ description: 'Whether it is started again (false: it stays stopped)' }),
  },
  { title: 'Restart' },
);

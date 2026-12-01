/**
 * The HTTP API, one entry per operation: its method, path, who may call it, what it takes and what it returns.
 *
 * This table is the single description of the API. The server registers its routes from it, the OpenAPI document is
 * built from it, and the CLI builds its requests from it, so the three cannot disagree about a path or a field. Every
 * shared action (src/app/actions.ts) has an entry under the same name; the entries after them are about the login,
 * not a server (who am I, tokens, logs, backups). A test checks that every operation is also a CLI command and that
 * the panel offers every action.
 */
import { type TObject, type TSchema, Type } from 'typebox';
import type { ActionName } from '../app/actions.ts';
import {
  AddResultSchema,
  AuthMethodsSchema,
  AuthoritiesSchema,
  BotTestSchema,
  DatabaseTestSchema,
  DiscordTestSchema,
  DoctorSchema,
  EndedSchema,
  GuildId,
  GuildSchema,
  HistoryEntrySchema,
  ImportResultSchema,
  LdapTestSchema,
  LikedSchema,
  ListenLinkCreatedSchema,
  ListenLinkSchema,
  LoginSettingsSchema,
  LogRecordSchema,
  LyricsSchema,
  MeSchema,
  MoveCancelledSchema,
  MovedSchema,
  MoveSchema,
  MoveStateSchema,
  Nullable,
  OidcTestSchema,
  OkSchema,
  PlayerSchema,
  PlaylistFileSchema,
  PlaylistSchema,
  QueueSchema,
  RemovedSchema,
  RestartSchema,
  ScopeSchema,
  SearchSchema,
  ServerTestSchema,
  SessionSchema,
  SettingStateSchema,
  SettingsChangedSchema,
  SettingsSchema,
  SettingsViewSchema,
  SkipSchema,
  Snowflake,
  SoundPresetSchema,
  SoundSchema,
  StatsSchema,
  StatusSchema,
  TokenCreatedSchema,
  TokenSchema,
  VoiceSchema,
  WrappedSchema,
} from './schemas.ts';

/** The operations about the login rather than a server. */
export const ACCOUNT_OPERATIONS = [
  'me',
  'guilds',
  'tokens',
  'token-create',
  'token-revoke',
  'sessions',
  'session-end',
  'sessions-end',
  'logs',
  'login-link',
  'backup',
  'doctor',
  'auth-methods',
  'auth-test-oidc',
  'auth-test-ldap',
  'auth-test-discord',
  'host-settings',
  'host-setting',
  'host-settings-change',
  'host-setting-reset',
  'settings-test-database',
  'settings-test-cache',
  'settings-test-bus',
  'settings-test-bot',
  'settings-authorities',
  'settings-authorities-import',
  'settings-authorities-remove',
  'database-move',
  'database-move-status',
  'database-move-switch',
  'database-move-cancel',
  'restart',
] as const;

export type AccountOperation = (typeof ACCOUNT_OPERATIONS)[number];

/** Every operation of the API: the shared actions and the account operations. */
export type OperationName = ActionName | AccountOperation;

/**
 * Who may call an operation:
 * - public: anyone, logged in or not (the version, for the login page);
 * - read: any login or token;
 * - control: a login, or a token with the control or admin scope (the action still checks the DJ role);
 * - admin: a login, or a token with the admin scope;
 * - host: the host only (the machine's own CLI and login links), for what spans every server.
 */
export type Permission = 'public' | 'read' | 'control' | 'admin' | 'host';

export interface OperationSpec {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** OpenAPI style, relative to /api/v1: "/guilds/{guild}/queue". */
  readonly path: string;
  readonly summary: string;
  /** The group it is listed under in the API document. */
  readonly tag: 'player' | 'queue' | 'history' | 'playlists' | 'voice' | 'server' | 'account' | 'host';
  readonly access: Permission;
  readonly params?: TObject;
  readonly query?: TObject;
  readonly body?: TObject;
  readonly response: TSchema;
  /** The largest body it takes, in bytes, when more than the server's usual 64 KiB (an imported playlist file). */
  readonly bodyLimit?: number;
}

// Keeps each entry's exact types (the literal method, the schemas), which the handlers' types are computed from.
function op<const S extends OperationSpec>(spec: S): S {
  return spec;
}

// Path parameters, shared by the entries below.
const InGuild = Type.Object({ guild: GuildId });
const InGuildItem = Type.Object({ guild: GuildId, item: Type.Integer({ minimum: 1, description: 'A queue item ID' }) });
const InGuildPlaylist = Type.Object({ guild: GuildId, name: Type.String({ minLength: 1, maxLength: 100 }) });
const InGuildTrack = Type.Object({ guild: GuildId, track: Type.Integer({ minimum: 1, description: 'A track ID' }) });

// What to play: an address or words to search for (the same limit as the slash commands).
const Input = Type.String({ minLength: 1, maxLength: 500, description: 'An address or words to search for' });
const At = Type.Union([Type.Literal('end'), Type.Literal('next')], { description: 'Where in the queue; default end' });

// Request bodies refuse fields they do not know (400, naming the field: src/web/server.ts), so a typo cannot pass as set.
const strict = { additionalProperties: false } as const;

// A host setting's name: its environment variable.
const SettingName = Type.String({
  pattern: '^JUKECORD_[A-Z0-9_]+$',
  maxLength: 64,
  description: 'A setting by its environment name',
});
// A database's address as JUKECORD_DATABASE_URL takes it.
const DatabaseUrl = Type.String({ minLength: 1, maxLength: 4000, description: 'As JUKECORD_DATABASE_URL takes it' });
// A database's password given apart from its address, which it goes into (so the address need not show it).
const DatabasePassword = Type.Optional(
  Type.String({ maxLength: 1024, description: 'The password, in place of one in the address' }),
);
// Certificate authorities in PEM a test trusts besides the ones in use (the settings page's, not saved yet).
const TestAuthorities = Type.Optional(
  Type.String({
    maxLength: 1024 * 1024,
    description: 'Certificate authorities in PEM the test also trusts (ones not saved yet)',
  }),
);
// A Redis or Valkey server's address as the shared cache's and the bus's settings take it.
const ServerUrl = (name: string) =>
  Type.String({ minLength: 1, maxLength: 4000, description: `As ${name} takes it, its own password in it` });

/** The API, by operation name. */
export const API = {
  // Player.
  'now-playing': op({
    method: 'GET',
    path: '/guilds/{guild}/player',
    summary: 'What is playing and where',
    tag: 'player',
    access: 'read',
    params: InGuild,
    response: PlayerSchema,
  }),
  'play-now': op({
    method: 'POST',
    path: '/guilds/{guild}/player/play',
    summary: 'Play now: what the input finds goes first and the current track is skipped',
    tag: 'player',
    access: 'control',
    params: InGuild,
    body: Type.Object({ input: Input }, strict),
    response: AddResultSchema,
  }),
  skip: op({
    method: 'POST',
    path: '/guilds/{guild}/player/skip',
    summary: 'Skip to the next track; without the DJ role where votes are on, a vote (the answer says how it stands)',
    tag: 'player',
    access: 'control',
    params: InGuild,
    query: Type.Object({
      track: Type.Optional(
        Type.Integer({ minimum: 1, description: 'The track the skip is for: once another plays, nothing more goes' }),
      ),
    }),
    response: SkipSchema,
  }),
  'remove-current': op({
    method: 'POST',
    path: '/guilds/{guild}/player/drop',
    summary: 'Drop the current track without counting it as played',
    tag: 'player',
    access: 'control',
    params: InGuild,
    response: PlayerSchema,
  }),
  pause: op({
    method: 'POST',
    path: '/guilds/{guild}/player/pause',
    summary: 'Pause',
    tag: 'player',
    access: 'control',
    params: InGuild,
    response: PlayerSchema,
  }),
  resume: op({
    method: 'POST',
    path: '/guilds/{guild}/player/resume',
    summary: 'Play on: resume what is paused, or start the queue when nothing plays',
    tag: 'player',
    access: 'control',
    params: InGuild,
    response: PlayerSchema,
  }),
  seek: op({
    method: 'POST',
    path: '/guilds/{guild}/player/seek',
    summary: 'Go to a place in the current track',
    tag: 'player',
    access: 'control',
    params: InGuild,
    body: Type.Object({ positionMs: Type.Number({ minimum: 0 }) }, strict),
    response: PlayerSchema,
  }),
  repeat: op({
    method: 'PUT',
    path: '/guilds/{guild}/player/repeat',
    summary: 'Repeat nothing, the current track, or the queue',
    tag: 'player',
    access: 'control',
    params: InGuild,
    body: Type.Object(
      { mode: Type.Union([Type.Literal('off'), Type.Literal('track'), Type.Literal('queue')]) },
      strict,
    ),
    response: PlayerSchema,
  }),
  stop: op({
    method: 'POST',
    path: '/guilds/{guild}/player/stop',
    summary: 'Stop playing; the queue stays',
    tag: 'player',
    access: 'control',
    params: InGuild,
    response: PlayerSchema,
  }),

  // Queue.
  queue: op({
    method: 'GET',
    path: '/guilds/{guild}/queue',
    summary: 'The queue in play order',
    tag: 'queue',
    access: 'read',
    params: InGuild,
    response: QueueSchema,
  }),
  add: op({
    method: 'POST',
    path: '/guilds/{guild}/queue',
    summary: 'Add what an address or a search finds (all of a playlist); playing starts if nothing was',
    tag: 'queue',
    access: 'control',
    params: InGuild,
    body: Type.Object({ input: Input, at: Type.Optional(At) }, strict),
    response: AddResultSchema,
  }),
  clear: op({
    method: 'DELETE',
    path: '/guilds/{guild}/queue',
    summary: 'Empty the queue',
    tag: 'queue',
    access: 'control',
    params: InGuild,
    response: RemovedSchema,
  }),
  remove: op({
    method: 'DELETE',
    path: '/guilds/{guild}/queue/{item}',
    summary: 'Remove a track from the queue',
    tag: 'queue',
    access: 'control',
    params: InGuildItem,
    response: OkSchema,
  }),
  move: op({
    method: 'POST',
    path: '/guilds/{guild}/queue/{item}/move',
    summary: 'Move a queued track to a place (0 is next)',
    tag: 'queue',
    access: 'control',
    params: InGuildItem,
    body: Type.Object({ index: Type.Integer({ minimum: 0 }) }, strict),
    response: OkSchema,
  }),
  jump: op({
    method: 'POST',
    path: '/guilds/{guild}/queue/{item}/play',
    summary: 'Play a queued track now (the current one is skipped)',
    tag: 'queue',
    access: 'control',
    params: InGuildItem,
    response: PlayerSchema,
  }),
  shuffle: op({
    method: 'POST',
    path: '/guilds/{guild}/queue/shuffle',
    summary: 'Shuffle the queue',
    tag: 'queue',
    access: 'control',
    params: InGuild,
    response: OkSchema,
  }),
  dedupe: op({
    method: 'POST',
    path: '/guilds/{guild}/queue/dedupe',
    summary: 'Remove later copies of tracks queued twice',
    tag: 'queue',
    access: 'control',
    params: InGuild,
    response: RemovedSchema,
  }),

  // History and statistics.
  history: op({
    method: 'GET',
    path: '/guilds/{guild}/history',
    summary: 'Played tracks, newest first',
    tag: 'history',
    access: 'read',
    params: InGuild,
    query: Type.Object({
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
      before: Type.Optional(Type.Integer({ minimum: 1, description: 'Page back from this entry ID' })),
    }),
    response: Type.Array(HistoryEntrySchema),
  }),
  stats: op({
    method: 'GET',
    path: '/guilds/{guild}/stats',
    summary: 'Listening figures: plays per day and hour, most played tracks, whose picks played most',
    tag: 'history',
    access: 'read',
    params: InGuild,
    query: Type.Object({
      days: Type.Optional(Type.Integer({ minimum: 1, maximum: 366, default: 30 })),
      tz: Type.Optional(
        Type.Integer({ minimum: -720, maximum: 840, default: 0, description: 'Minutes east of UTC (Seoul is 540)' }),
      ),
    }),
    response: StatsSchema,
  }),

  // Playlists.
  playlists: op({
    method: 'GET',
    path: '/guilds/{guild}/playlists',
    summary: 'Saved playlists',
    tag: 'playlists',
    access: 'read',
    params: InGuild,
    response: Type.Array(PlaylistSchema),
  }),
  'playlist-save': op({
    method: 'POST',
    path: '/guilds/{guild}/playlists',
    summary: 'Save the current track and the queue under a name (replacing a list of that name); 2000 tracks at most',
    tag: 'playlists',
    access: 'control',
    params: InGuild,
    body: Type.Object({ name: Type.String({ minLength: 1, maxLength: 100 }) }, strict),
    response: PlaylistSchema,
  }),
  'playlist-load': op({
    method: 'POST',
    path: '/guilds/{guild}/playlists/{name}/load',
    summary: 'Add a saved playlist to the queue',
    tag: 'playlists',
    access: 'control',
    params: InGuildPlaylist,
    body: Type.Object({ at: Type.Optional(At) }, strict),
    response: AddResultSchema,
  }),
  'playlist-rename': op({
    method: 'PATCH',
    path: '/guilds/{guild}/playlists/{name}',
    summary: 'Rename a saved playlist',
    tag: 'playlists',
    access: 'control',
    params: InGuildPlaylist,
    body: Type.Object({ name: Type.String({ minLength: 1, maxLength: 100 }) }, strict),
    response: PlaylistSchema,
  }),
  'playlist-delete': op({
    method: 'DELETE',
    path: '/guilds/{guild}/playlists/{name}',
    summary: 'Delete a saved playlist',
    tag: 'playlists',
    access: 'control',
    params: InGuildPlaylist,
    response: OkSchema,
  }),

  // Voice.
  'voice-channels': op({
    method: 'GET',
    path: '/guilds/{guild}/voice',
    summary: 'The voice channel the bot is in and the ones it could join',
    tag: 'voice',
    access: 'read',
    params: InGuild,
    response: VoiceSchema,
  }),
  join: op({
    method: 'PUT',
    path: '/guilds/{guild}/voice',
    summary: 'Join a voice channel (your own when none is named)',
    tag: 'voice',
    access: 'control',
    params: InGuild,
    body: Type.Object({ channelId: Type.Optional(Snowflake) }, strict),
    response: VoiceSchema,
  }),
  leave: op({
    method: 'DELETE',
    path: '/guilds/{guild}/voice',
    summary: 'Leave the voice channel; the music goes on in the browsers',
    tag: 'voice',
    access: 'control',
    params: InGuild,
    response: VoiceSchema,
  }),

  // Server settings.
  settings: op({
    method: 'GET',
    path: '/guilds/{guild}/settings',
    summary: "The server's settings and its roles",
    tag: 'server',
    access: 'read',
    params: InGuild,
    response: SettingsSchema,
  }),
  'dj-role': op({
    method: 'PUT',
    path: '/guilds/{guild}/settings/dj-role',
    summary: 'Set the role that may change the music (null: everyone); needs Manage Server',
    tag: 'server',
    access: 'admin',
    params: InGuild,
    body: Type.Object({ roleId: Nullable(Snowflake) }, strict),
    response: SettingsSchema,
  }),
  status: op({
    method: 'GET',
    path: '/status',
    summary: 'The version, the mode and whether Discord is connected',
    tag: 'server',
    access: 'public',
    response: StatusSchema,
  }),

  // The login.
  me: op({
    method: 'GET',
    path: '/me',
    summary: 'Who is logged in',
    tag: 'account',
    access: 'read',
    response: MeSchema,
  }),
  guilds: op({
    method: 'GET',
    path: '/guilds',
    summary: 'The servers you can open and what you may do in each',
    tag: 'account',
    access: 'read',
    response: Type.Array(GuildSchema),
  }),
  tokens: op({
    method: 'GET',
    path: '/tokens',
    summary: 'Your API tokens (the host sees every token)',
    tag: 'account',
    access: 'admin',
    response: Type.Array(TokenSchema),
  }),
  'token-create': op({
    method: 'POST',
    path: '/tokens',
    summary: 'Make an API token; the secret is shown in this answer only',
    tag: 'account',
    access: 'admin',
    body: Type.Object({ name: Type.String({ minLength: 1, maxLength: 100 }), scope: ScopeSchema }, strict),
    response: TokenCreatedSchema,
  }),
  'token-revoke': op({
    method: 'DELETE',
    path: '/tokens/{id}',
    summary: 'Revoke an API token',
    tag: 'account',
    access: 'admin',
    params: Type.Object({ id: Type.Integer({ minimum: 1 }) }),
    response: OkSchema,
  }),

  // The host.
  sessions: op({
    method: 'GET',
    path: '/sessions',
    summary:
      'Every panel login that has not ended, the most recently seen first (the guests of listening links apart: they end with their link)',
    tag: 'host',
    access: 'host',
    response: Type.Array(SessionSchema),
  }),
  'session-end': op({
    method: 'DELETE',
    path: '/sessions/{id}',
    summary: 'End a panel login: its browser is logged out at once',
    tag: 'host',
    access: 'host',
    params: Type.Object({
      id: Type.String({ pattern: '^[0-9a-f]{16}$', description: "A login's ID, from the list of logins" }),
    }),
    response: OkSchema,
  }),
  'sessions-end': op({
    method: 'DELETE',
    path: '/sessions',
    summary: 'End every panel login but the one asking: their browsers are logged out at once',
    tag: 'host',
    access: 'host',
    response: EndedSchema,
  }),
  logs: op({
    method: 'GET',
    path: '/logs',
    summary: 'The newest log records, oldest first',
    tag: 'host',
    access: 'host',
    query: Type.Object({
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000, default: 200 })),
      level: Type.Optional(
        Type.Union([Type.Literal('debug'), Type.Literal('info'), Type.Literal('warn'), Type.Literal('error')], {
          description: 'The lowest level shown',
        }),
      ),
      component: Type.Optional(Type.String({ maxLength: 40 })),
      before: Type.Optional(Type.String({ maxLength: 40, description: 'Only records older than this ISO time' })),
    }),
    response: Type.Array(LogRecordSchema),
  }),
  'login-link': op({
    method: 'POST',
    path: '/login-links',
    summary:
      'Make a one-time link that logs a browser in (valid for 10 minutes): as the host, or as a friend who may only look (read) or also change the music (control)',
    tag: 'host',
    access: 'host',
    // Who the browser logs in as: the host itself (admin, the default), or a friend who may view (read) or control.
    // In the query, so a request without a body (every one before friends) still makes the host's link; and in the
    // body, where every other change takes its options (a scope sent there was dropped, and the link was the host's).
    // The query's wins when both say one.
    query: Type.Object({ scope: Type.Optional(ScopeSchema) }),
    body: Type.Object({ scope: Type.Optional(ScopeSchema) }, strict),
    response: Type.Object({
      url: Type.String(),
      expiresAt: Type.Integer(),
      scope: ScopeSchema,
      // The same link at the machine's addresses, when it listens on every address with no public address set (url
      // then carries localhost, which another machine cannot open).
      others: Type.Optional(
        Type.Array(Type.String(), {
          description:
            'The same link at the addresses other machines reach, when jukecord listens on every address with no public address',
        }),
      ),
    }),
  }),
  backup: op({
    method: 'POST',
    path: '/backups',
    summary: 'Write a copy of the database to the backups folder of the data directory',
    tag: 'host',
    access: 'host',
    response: Type.Object({ file: Type.String(), bytes: Type.Integer() }),
  }),
  doctor: op({
    method: 'GET',
    path: '/doctor',
    summary: 'Check the parts jukecord needs and show the settings (secrets as set or not set)',
    tag: 'host',
    access: 'host',
    response: DoctorSchema,
  }),
  // Logging in.
  'auth-methods': op({
    method: 'GET',
    path: '/auth/methods',
    summary: 'The ways of logging in that are set up here (what the login page shows)',
    tag: 'account',
    access: 'public',
    response: AuthMethodsSchema,
  }),
  'auth-test-oidc': op({
    method: 'POST',
    path: '/auth/test-oidc',
    summary:
      'Test logging in through the identity provider (OIDC) without logging anyone in: its document, its keys, the client and its secret; with settings not saved yet, or the ones in use',
    tag: 'host',
    access: 'host',
    body: Type.Object({ settings: Type.Optional(LoginSettingsSchema), ca: TestAuthorities }, strict),
    response: OidcTestSchema,
  }),
  'auth-test-ldap': op({
    method: 'POST',
    path: '/auth/test-ldap',
    summary:
      'Test logging in with a directory account (LDAP) without logging anyone in: the connection, the service account, the base DN, and with a name the person, their groups and their level (no password)',
    tag: 'host',
    access: 'host',
    body: Type.Object(
      {
        username: Type.Optional(Type.String({ minLength: 1, maxLength: 256, description: 'A name to look up' })),
        settings: Type.Optional(LoginSettingsSchema),
        ca: TestAuthorities,
      },
      strict,
    ),
    response: LdapTestSchema,
  }),
  'auth-test-discord': op({
    method: 'POST',
    path: '/auth/test-discord',
    summary:
      'Test logging in with Discord without logging anyone in: the application’s client ID and secret at Discord, and the address it must list; with settings not saved yet, or the ones in use',
    tag: 'host',
    access: 'host',
    body: Type.Object({ settings: Type.Optional(LoginSettingsSchema) }, strict),
    response: DiscordTestSchema,
  }),

  // The host's settings (src/settings): every one, with its source and state; changing, putting back, a database's
  // test, the database move, and the restart that a change may wait for.
  'host-settings': op({
    method: 'GET',
    path: '/settings',
    summary:
      "Every jukecord setting: what it is, its value (a secret's only whether it is set), where it comes from, whether it waits for a restart",
    tag: 'host',
    access: 'host',
    response: SettingsViewSchema,
  }),
  'host-setting': op({
    method: 'GET',
    path: '/settings/{name}',
    summary: 'One jukecord setting, by its environment name',
    tag: 'host',
    access: 'host',
    params: Type.Object({ name: SettingName }),
    response: SettingStateSchema,
  }),
  'host-settings-change': op({
    method: 'PATCH',
    path: '/settings',
    summary:
      'Change settings, checked by the rules of the start, all or nothing; with revisions, refused when one changed meanwhile',
    tag: 'host',
    access: 'host',
    body: Type.Object(
      {
        values: Type.Record(SettingName, Nullable(Type.String({ maxLength: 4000 })), {
          maxProperties: 80,
          description: 'Each setting by its environment name: its new text, or null for its default',
        }),
        revisions: Type.Optional(
          Type.Record(SettingName, Type.Integer({ minimum: 0 }), {
            maxProperties: 80,
            description: 'The revision each was read at; a setting changed since is a conflict',
          }),
        ),
      },
      strict,
    ),
    response: SettingsChangedSchema,
  }),
  'host-setting-reset': op({
    method: 'DELETE',
    path: '/settings/{name}',
    summary: 'Put a setting back to its default (the environment’s value, when it has one, applies again)',
    tag: 'host',
    access: 'host',
    params: Type.Object({ name: SettingName }),
    query: Type.Object({
      revision: Type.Optional(Type.Integer({ minimum: 0, description: 'The revision it was read at' })),
    }),
    response: SettingsChangedSchema,
  }),
  'settings-test-database': op({
    method: 'POST',
    path: '/settings/test-database',
    summary:
      'Try a database’s address without saving it: whether it answers, its version and round trip, its schema and rows',
    tag: 'host',
    access: 'host',
    body: Type.Object({ url: DatabaseUrl, password: DatabasePassword, ca: TestAuthorities }, strict),
    response: DatabaseTestSchema,
  }),
  'settings-test-cache': op({
    method: 'POST',
    path: '/settings/test-cache',
    summary:
      'Try an address for the shared cache without saving it (memory, or a Redis or Valkey server): its version and round trip',
    tag: 'host',
    access: 'host',
    body: Type.Object({ url: ServerUrl('JUKECORD_CACHE_URL'), ca: TestAuthorities }, strict),
    response: ServerTestSchema,
  }),
  'settings-test-bus': op({
    method: 'POST',
    path: '/settings/test-bus',
    summary: 'Try an address for the bus without saving it (a Redis or Valkey server): its version and round trip',
    tag: 'host',
    access: 'host',
    body: Type.Object({ url: ServerUrl('JUKECORD_BUS_URL'), ca: TestAuthorities }, strict),
    response: ServerTestSchema,
  }),
  'settings-test-bot': op({
    method: 'POST',
    path: '/settings/test-bot',
    summary:
      'Try a bot’s token at Discord without saving it or starting a bot: whether Discord takes it, and the bot it is; with no token, the one the settings hold',
    tag: 'host',
    access: 'host',
    body: Type.Object(
      {
        token: Type.Optional(
          Type.String({
            minLength: 1,
            maxLength: 512,
            description: 'A bot token not saved yet (none: the one in use)',
          }),
        ),
      },
      strict,
    ),
    response: BotTestSchema,
  }),
  'settings-authorities': op({
    method: 'GET',
    path: '/settings/authorities',
    summary:
      'The certificate authorities every TLS connection trusts besides Node’s own: where they come from, each one',
    tag: 'host',
    access: 'host',
    response: AuthoritiesSchema,
  }),
  'settings-authorities-import': op({
    method: 'PUT',
    path: '/settings/authorities',
    summary:
      'Save certificate authorities from a PEM: checked (an authority’s certificate, never a key), kept in the data folder, applied after a restart',
    tag: 'host',
    access: 'host',
    body: Type.Object(
      { pem: Type.String({ minLength: 1, maxLength: 1024 * 1024, description: 'The certificates in PEM' }) },
      strict,
    ),
    response: SettingsChangedSchema,
  }),
  'settings-authorities-remove': op({
    method: 'DELETE',
    path: '/settings/authorities',
    summary: 'Put the certificate authorities away: Node’s own only, after a restart',
    tag: 'host',
    access: 'host',
    response: SettingsChangedSchema,
  }),
  'database-move': op({
    method: 'POST',
    path: '/settings/database-move',
    summary:
      'Start moving to another database: every row copied into it while jukecord runs (replace empties one that holds data)',
    tag: 'host',
    access: 'host',
    body: Type.Object({ url: DatabaseUrl, password: DatabasePassword, replace: Type.Optional(Type.Boolean()) }, strict),
    response: MoveSchema,
  }),
  'database-move-status': op({
    method: 'GET',
    path: '/settings/database-move',
    summary: 'The database move as it stands, and the last switch that did not finish',
    tag: 'host',
    access: 'host',
    response: MoveStateSchema,
  }),
  'database-move-switch': op({
    method: 'POST',
    path: '/settings/database-move/switch',
    summary:
      'Switch to the database a finished copy went into: jukecord stops, copies once more, saves the address and starts again on it',
    tag: 'host',
    access: 'host',
    response: RestartSchema,
  }),
  'database-move-cancel': op({
    method: 'DELETE',
    path: '/settings/database-move',
    summary: 'Stop a database move’s copy (the target keeps what it held) and forget the move',
    tag: 'host',
    access: 'host',
    response: MoveCancelledSchema,
  }),
  restart: op({
    method: 'POST',
    path: '/restart',
    summary:
      'Restart jukecord: it stops as on SIGTERM for what runs it to start it again (refused where nothing would)',
    tag: 'host',
    access: 'host',
    response: RestartSchema,
  }),

  // Wrapped.
  wrapped: op({
    method: 'GET',
    path: '/guilds/{guild}/wrapped',
    summary:
      "The server's year (or a month, or the last 12 months) in music: totals, top five tracks and people, moments",
    tag: 'history',
    access: 'read',
    params: InGuild,
    query: Type.Object({
      period: Type.Optional(
        Type.String({
          pattern: '^(\\d{4}|\\d{4}-(0[1-9]|1[0-2])|last-12-months)$',
          description: 'A year (2026), a month (2026-03) or last-12-months; this year when left out',
        }),
      ),
      tz: Type.Optional(
        Type.Integer({ minimum: -720, maximum: 840, default: 0, description: 'Minutes east of UTC (Seoul is 540)' }),
      ),
    }),
    response: WrappedSchema,
  }),
  // Server settings, added later.
  'alerts-channel': op({
    method: 'PUT',
    path: '/guilds/{guild}/settings/alerts-channel',
    summary: 'Set the text channel where jukecord tells this server about trouble (null: nowhere); needs Manage Server',
    tag: 'server',
    access: 'admin',
    params: InGuild,
    body: Type.Object({ channelId: Nullable(Snowflake) }, strict),
    response: SettingsSchema,
  }),
  // Listening together.
  lyrics: op({
    method: 'GET',
    path: '/guilds/{guild}/lyrics',
    summary: 'The lyrics of the track playing, timed when they can be (from LRCLIB, kept once found)',
    tag: 'player',
    access: 'read',
    params: InGuild,
    response: LyricsSchema,
  }),
  'stop-after': op({
    method: 'PUT',
    path: '/guilds/{guild}/player/stop-after',
    summary: 'Stop when the current track ends (on), or play on after it (off); the queue stays',
    tag: 'player',
    access: 'control',
    params: InGuild,
    body: Type.Object({ on: Type.Boolean() }, strict),
    response: PlayerSchema,
  }),
  'listen-links': op({
    method: 'GET',
    path: '/guilds/{guild}/listen-links',
    summary: "The server's listening links that still work: yours, or all of them with Manage Server",
    tag: 'server',
    access: 'control',
    params: InGuild,
    response: Type.Array(ListenLinkSchema),
  }),
  'listen-link-create': op({
    method: 'POST',
    path: '/guilds/{guild}/listen-links',
    summary: 'Make a link that lets guests without a Discord account listen along (1, 7 or 30 days); shown once',
    tag: 'server',
    access: 'control',
    params: InGuild,
    body: Type.Object(
      { days: Type.Union([Type.Literal(1), Type.Literal(7), Type.Literal(30)], { description: 'How long it works' }) },
      strict,
    ),
    response: ListenLinkCreatedSchema,
  }),
  'listen-link-revoke': op({
    method: 'DELETE',
    path: '/guilds/{guild}/listen-links/{id}',
    summary: 'Revoke a listening link: its guests are out at once (its maker, or Manage Server)',
    tag: 'server',
    access: 'control',
    params: Type.Object({ guild: GuildId, id: Type.Integer({ minimum: 1, description: 'A listening link ID' }) }),
    response: OkSchema,
  }),

  // How a server's people share the music, and how its voice channel sounds.
  stay: op({
    method: 'PUT',
    path: '/guilds/{guild}/settings/stay',
    summary: "Stay in voice when everyone has left (off: leave after the host's time alone); needs Manage Server",
    tag: 'server',
    access: 'admin',
    params: InGuild,
    body: Type.Object({ on: Type.Boolean() }, strict),
    response: SettingsSchema,
  }),
  'vote-skip': op({
    method: 'PUT',
    path: '/guilds/{guild}/settings/vote-skip',
    summary: 'Whether Skip from someone without the DJ role is a vote (on) or refused (off); needs Manage Server',
    tag: 'server',
    access: 'admin',
    params: InGuild,
    body: Type.Object({ on: Type.Boolean() }, strict),
    response: SettingsSchema,
  }),
  'take-turns': op({
    method: 'PUT',
    path: '/guilds/{guild}/settings/take-turns',
    summary: 'Take turns: the queue plays one track from each person in turn; needs Manage Server',
    tag: 'server',
    access: 'admin',
    params: InGuild,
    body: Type.Object({ on: Type.Boolean() }, strict),
    response: SettingsSchema,
  }),
  'turns-now': op({
    method: 'POST',
    path: '/guilds/{guild}/queue/turns',
    summary: "Put the queue in turns once: each person's next track in turn",
    tag: 'queue',
    access: 'control',
    params: InGuild,
    response: MovedSchema,
  }),
  'person-limit': op({
    method: 'PUT',
    path: '/guilds/{guild}/settings/person-limit',
    summary: 'How many tracks each person may have queued (0: no limit); needs Manage Server',
    tag: 'server',
    access: 'admin',
    params: InGuild,
    body: Type.Object({ tracks: Type.Integer({ minimum: 0, maximum: 1000 }) }, strict),
    response: SettingsSchema,
  }),
  volume: op({
    method: 'PUT',
    path: '/guilds/{guild}/voice/volume',
    summary: "The voice channel's volume, 0 to 200 percent (each browser keeps its own)",
    tag: 'voice',
    access: 'control',
    params: InGuild,
    body: Type.Object({ percent: Type.Integer({ minimum: 0, maximum: 200 }) }, strict),
    response: SoundSchema,
  }),
  sound: op({
    method: 'PUT',
    path: '/guilds/{guild}/voice/sound',
    summary: "The voice channel's sound preset; browsers listening along apply it too",
    tag: 'voice',
    access: 'control',
    params: InGuild,
    body: Type.Object({ preset: SoundPresetSchema }, strict),
    response: SoundSchema,
  }),

  // Discovery: searching, held to a rate of its own (see web/limits.ts).
  search: op({
    method: 'GET',
    path: '/guilds/{guild}/search',
    summary: 'What YouTube finds for some words, to pick from before adding',
    tag: 'queue',
    access: 'control',
    params: InGuild,
    query: Type.Object({
      q: Type.String({ minLength: 1, maxLength: 200, description: 'Words to search for (an address is refused)' }),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 10, default: 8 })),
    }),
    response: SearchSchema,
  }),

  // Likes: each login's own, in any server it opens.
  likes: op({
    method: 'GET',
    path: '/guilds/{guild}/likes',
    summary: 'The tracks you liked, newest first',
    tag: 'history',
    access: 'read',
    params: InGuild,
    response: Type.Array(LikedSchema),
  }),
  like: op({
    method: 'PUT',
    path: '/guilds/{guild}/likes/{track}',
    summary: 'Like a track this server is playing, has queued or played (the DJ role is not needed)',
    tag: 'history',
    access: 'control',
    params: InGuildTrack,
    response: LikedSchema,
  }),
  unlike: op({
    method: 'DELETE',
    path: '/guilds/{guild}/likes/{track}',
    summary: 'Take a like back',
    tag: 'history',
    access: 'control',
    params: InGuildTrack,
    response: OkSchema,
  }),
  'likes-add': op({
    method: 'POST',
    path: '/guilds/{guild}/likes/queue',
    summary: 'Add every track you liked to the queue, newest first',
    tag: 'history',
    access: 'control',
    params: InGuild,
    body: Type.Object({ at: Type.Optional(At) }, strict),
    response: AddResultSchema,
  }),

  // Autoplay.
  autoplay: op({
    method: 'PUT',
    path: '/guilds/{guild}/player/autoplay',
    summary: 'When the queue runs out: nothing, a track from past plays, or one related to the last track',
    tag: 'player',
    access: 'control',
    params: InGuild,
    body: Type.Object(
      { mode: Type.Union([Type.Literal('off'), Type.Literal('history'), Type.Literal('related')]) },
      strict,
    ),
    response: PlayerSchema,
  }),

  // Playlists in and out, as files.
  'playlist-export': op({
    method: 'GET',
    path: '/guilds/{guild}/playlists/{name}/export',
    summary: "A saved playlist as a file: addresses (text), M3U, or jukecord's JSON",
    tag: 'playlists',
    access: 'read',
    params: InGuildPlaylist,
    query: Type.Object({
      format: Type.Optional(
        Type.Union([Type.Literal('text'), Type.Literal('m3u'), Type.Literal('json')], { default: 'text' }),
      ),
    }),
    response: PlaylistFileSchema,
  }),
  'playlist-import': op({
    method: 'POST',
    path: '/guilds/{guild}/playlists/import',
    summary:
      'Make a playlist from a file (addresses, M3U or jukecord JSON) or a pasted list, under a new name; its first 2000 tracks',
    tag: 'playlists',
    access: 'control',
    params: InGuild,
    body: Type.Object(
      {
        name: Type.String({ minLength: 1, maxLength: 100 }),
        content: Type.String({ minLength: 1, maxLength: 1_048_576, description: "The file's text (up to 1 MiB)" }),
      },
      strict,
    ),
    response: ImportResultSchema,
    // A file of up to 1 MiB (a playlist's 2000 tracks with their titles fit), written as JSON inside JSON.
    bodyLimit: 2 * 1024 * 1024,
  }),
} satisfies Record<OperationName, OperationSpec>;

/** The operations in a stable order: the table's own. */
export const OPERATIONS = Object.keys(API) as OperationName[];

/** The prefix every API path is under. */
export const API_PREFIX = '/api/v1';

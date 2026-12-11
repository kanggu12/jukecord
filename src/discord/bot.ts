/**
 * The Discord bot: logs in, registers the slash commands in every server it is in, and turns commands and button
 * presses into actions.
 *
 * It asks Discord for two intents only, Guilds and GuildVoiceStates: no message content and no member list, which are
 * privileged and which a music bot does not need. Commands are registered per server, where Discord applies them at
 * once (global ones can take a while to reach every server).
 */
import { createHash } from 'node:crypto';
import {
  ActivityType,
  AttachmentBuilder,
  type AutocompleteInteraction,
  type ButtonInteraction,
  ChannelType,
  type ChatInputCommandInteraction,
  Client,
  Events,
  GatewayIntentBits,
  type Guild,
  MessageFlags,
  type NewsChannel,
  PermissionFlagsBits,
  Status,
  type TextChannel,
} from 'discord.js';
import {
  type ActionContext,
  type Actions,
  type Directory,
  djRoleNow,
  type GuildInfo,
  type MemberInfo,
  type RoleInfo,
  type TextChannelInfo,
} from '../app/actions.ts';
import type { Alert, AlertSink } from '../app/alerts.ts';
import { ActionError } from '../app/errors.ts';
import type { Bus } from '../core/bus.ts';
import { type Clock, steadyNow, systemClock } from '../core/clock.ts';
import type { PlayerSnapshot } from '../core/player.ts';
import type { Players } from '../core/players.ts';
import type { Logger } from '../log.ts';
import type { PublicFetch } from '../media/fetch.ts';
import type { Ffmpeg } from '../media/ffmpeg.ts';
import type { GATEWAY_STATES } from '../metrics/service.ts';
import { ConnectionError, DATABASE_DOWN } from '../store/network.ts';
import type { Outage } from '../store/outage.ts';
import {
  type DiscordRepository,
  type SettingsRepository,
  StoreError,
  type UserRepository,
  type VoiceChannelRepository,
} from '../store/store.ts';
import { counted } from '../util/count.ts';
import { parseTimestamp } from '../util/time.ts';
import {
  addedCard,
  alertsCard,
  djCard,
  historyCard,
  type Lang,
  langOf,
  likesCard,
  listenLinkCard,
  listenLinksCard,
  lyricsCard,
  note,
  nowCard,
  plain,
  playlistsCard,
  problem,
  queueCard,
  relativePeriod,
  soundCard,
  statsCard,
  votedNote,
  wrappedCard,
} from './cards.ts';
import { commandDefinitions } from './commands.ts';

// The names of this version's commands, to tell one from an older registration that it no longer has.
const COMMAND_NAMES: ReadonlySet<string> = new Set(commandDefinitions().map((definition) => definition.name));

import { sayError } from './errors.ts';
import { CardKeeper, type CardPayload, type KeptCard } from './keeper.ts';
import { VoiceMemory } from './rejoin.ts';
import { suggestions } from './suggest.ts';
import { type LoginTrouble, loginTrouble } from './trouble.ts';
import { VoiceManager } from './voice.ts';

export interface BotOptions {
  readonly token: string;
  readonly actions: Actions;
  readonly players: Players;
  readonly bus: Bus;
  readonly ffmpeg: Ffmpeg;
  readonly settings: SettingsRepository;
  readonly log: Logger;
  /** The panel's address, for the "listen along" link; null when no public address is set. */
  readonly panelUrl: string | null;
  /** Where the fingerprint of the registered commands is kept. */
  readonly discord: DiscordRepository;
  /** How long the bot waits alone in a voice channel before leaving (0: never). */
  readonly voiceIdleMs: number;
  /** Where the people who use commands are remembered, so the panel can show who added what. */
  readonly users: UserRepository;
  /** Where the voice channel each server's bot is in is kept, to come back to after a restart (none: it does not). */
  readonly voiceChannels?: VoiceChannelRepository;
  /** The clock the cards kept current are edited by (tests pass a fake one). */
  readonly clock?: Clock;
  /** How a file attached to /playlist import is fetched (public addresses only); without it, that is refused. */
  readonly fetch?: PublicFetch;
  /**
   * The database not answering, as the bot's own work meets it (a card drawn again, a voice stream's new sound): waited
   * out, and done once it answers (store/outage.ts).
   */
  readonly outage?: Outage;
  /**
   * How the bot logs in with a client (discord.js's own login by default). Tests give their own, so that nothing of
   * theirs reaches Discord.
   */
  readonly login?: (client: Client, token: string) => Promise<unknown>;
  /** How long to wait before the next login after `failures` failed ones in a row (see RETRY; tests shorten it). */
  readonly retryMs?: (failures: number) => number;
}

/**
 * The wait before the next login after failed ones: five seconds after the first, twice as long after each next, five
 * minutes at most, so a machine that starts before its network, or a Discord out of reach for a while, is logged in
 * soon after, without asking Discord every few seconds for hours.
 */
export const RETRY = (failures: number): number => Math.min(300_000, 5_000 * 2 ** Math.max(0, failures - 1));

// The gateway's closes after which discord.js does not connect again by itself (discord.js's own list): the token
// refused (4004) is said as such; the others are tried again with a new client.
const CLOSED_FOR_GOOD: ReadonlySet<number> = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

// A Discord client asking for the two intents the bot needs (see the module's comment).
function newClient(): Client {
  return new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
}

// discord.js's gateway states, by the names the metrics give them.
const GATEWAY_STATE: Readonly<Record<Status, (typeof GATEWAY_STATES)[number]>> = {
  [Status.Ready]: 'ready',
  [Status.Connecting]: 'connecting',
  [Status.Reconnecting]: 'reconnecting',
  [Status.Idle]: 'idle',
  [Status.Nearly]: 'nearly',
  [Status.Disconnected]: 'disconnected',
  [Status.WaitingForGuilds]: 'waiting-for-guilds',
  [Status.Identifying]: 'identifying',
  [Status.Resuming]: 'resuming',
};

export class Bot implements Directory, AlertSink {
  readonly voice: VoiceManager;
  private readonly options: BotOptions;
  // The client of the login under way: a new one for each try (see attempt), since discord.js destroys a client whose
  // login failed, and a destroyed one never says it is ready again.
  private current: Client;
  // Why the bot is not logged in, after a login that failed; null before any did, and once one works.
  private problem: LoginTrouble | null = null;
  // The logins that failed in a row (for the wait before the next), the next one's timer, and whether the bot stops.
  private failures = 0;
  private retry: NodeJS.Timeout | null = null;
  private stopping = false;
  // Settled by the first client that logs in, whichever try that is, for everyone who waits for Discord (connected).
  private readonly firstLogin: Promise<void>;
  private loggedInNow: () => void = () => {};
  // The wait of everyone who waits for Discord on the client of now: its own ready, or the first login of any client,
  // made by the first to wait on each client (see connected).
  private waiting: { readonly client: Client; readonly ready: Promise<void> } | null = null;
  // Set by the first login: from then on the server list is known (a reconnect later keeps the list it had).
  private serversKnown = false;
  // The voice channels kept for a restart (see rejoin.ts), when there is somewhere to keep them.
  private readonly memory: VoiceMemory | null;
  // The last now-playing card of each server, kept current as the player changes (see keeper.ts).
  private readonly keeper: CardKeeper;

  constructor(options: BotOptions) {
    this.options = options;
    this.current = newClient();
    this.firstLogin = new Promise((resolve) => {
      this.loggedInNow = resolve;
    });
    this.voice = new VoiceManager({
      // The client of the login under way, asked each time (it is a new one after a login that failed).
      client: () => this.client,
      players: options.players,
      ffmpeg: options.ffmpeg,
      log: options.log,
      idleMs: options.voiceIdleMs,
      bus: options.bus,
      ...(options.outage ? { outage: options.outage } : {}),
      // A server's stay setting, read at each change of who is in voice (a lookup by the primary key).
      stays: async (guildId) => (await options.settings.community(guildId)).stay,
      // A server's voice sound, read at each start of a voice stream.
      sound: async (guildId) => {
        const settings = await options.settings.community(guildId);
        return { volume: settings.volume, preset: settings.sound };
      },
    });
    this.memory = options.voiceChannels
      ? new VoiceMemory({ bus: options.bus, channels: options.voiceChannels, log: options.log })
      : null;
    this.memory?.start();
    this.keeper = new CardKeeper({
      clock: options.clock ?? systemClock,
      // Drawn as every card is, with the vote to skip under way.
      render: (snapshot, lang) => this.card(snapshot, lang),
      log: options.log,
      // A server's player as it is now, without making one for a server that has none.
      current: (guildId) => options.players.existing(guildId)?.snapshot() ?? null,
      ...(options.outage ? { outage: options.outage } : {}),
    });
    // Every change of a player draws its server's card again (soon, and only when it shows something else).
    options.bus.on('player', (snapshot) => this.keeper.changed(snapshot));
    // So does a change of the votes to skip, which comes without one of the player (a vote, a voter who left): the
    // card's Skip button says how the vote stands.
    options.bus.on('votes', ({ guildId }) => {
      const snapshot = options.players.existing(guildId)?.snapshot();
      if (snapshot) this.keeper.changed(snapshot);
    });
  }

  /** The Discord client the bot logs in with now (a new one after each login that failed). */
  get client(): Client {
    return this.current;
  }

  /**
   * Why the bot is not logged in, after a login that failed (Discord out of reach, or the token refused), for status,
   * doctor and the panel; null while it is logged in, and before any login failed.
   */
  trouble(): LoginTrouble | null {
    return this.client.isReady() ? null : this.problem;
  }

  self(): { id: string; name: string; avatar: string | null } | null {
    const user = this.client.user;
    return user ? { id: user.id, name: user.displayName, avatar: user.avatar } : null;
  }

  loaded(): boolean {
    return this.serversKnown;
  }

  guilds(): GuildInfo[] {
    return [...this.client.guilds.cache.values()]
      .map((guild) => ({ id: guild.id, name: guild.name, icon: guild.icon }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  roles(guildId: string): RoleInfo[] {
    return this.knownRoles(guildId) ?? [];
  }

  /** A server's roles as Discord says now, or null for a server the bot does not see (then nothing is known). */
  knownRoles(guildId: string): RoleInfo[] | null {
    const guild = this.client.guilds.cache.get(guildId);
    if (!guild) return null;
    return (
      [...guild.roles.cache.values()]
        // @everyone is the "no DJ role" case, and bot-managed roles belong to their bots; neither is a DJ role.
        .filter((role) => role.id !== guild.id && !role.managed)
        // Highest first, the way Discord lists roles.
        .sort((a, b) => b.position - a.position)
        .map((role) => ({ id: role.id, name: role.name, color: role.color }))
    );
  }

  async member(guildId: string, userId: string): Promise<MemberInfo | null> {
    const guild = this.client.guilds.cache.get(guildId);
    if (!guild) return null;
    try {
      // Fetched afresh: without the members intent Discord does not tell the bot when roles change.
      const member = await guild.members.fetch({ user: userId, force: true });
      return { roles: [...member.roles.cache.keys()], manage: member.permissions.has(PermissionFlagsBits.ManageGuild) };
    } catch (error) {
      // 10007 is Discord's "Unknown Member": not in the server. Anything else is a failure worth passing on.
      if ((error as { code?: number }).code === 10007) return null;
      throw error;
    }
  }

  // Remembers the name and avatar of whoever used a command, for the panel's "added by".
  private async remember(interaction: ChatInputCommandInteraction | ButtonInteraction): Promise<void> {
    try {
      await this.options.users.upsert({
        id: interaction.user.id,
        name: interaction.user.displayName,
        avatar: interaction.user.avatar,
      });
    } catch (error) {
      this.options.log.debug('could not remember a user', { error });
    }
  }

  // The "listening to" line under the bot's name. Discord limits presence updates, so changes are sent at most every
  // 15 s, the newest one winning.
  private activity: string | null = null;
  private activityTimer: NodeJS.Timeout | null = null;
  // On the steady clock (core/clock.ts).
  private activitySentAt = Number.NEGATIVE_INFINITY;
  private showActivity(title: string | null): void {
    // "Listening to" is the same line in every server; with more than one it would show one server's track to all.
    this.activity = this.client.guilds.cache.size === 1 ? title : null;
    if (this.activityTimer !== null) return;
    const wait = Math.max(0, this.activitySentAt + 15_000 - steadyNow());
    this.activityTimer = setTimeout(() => {
      this.activityTimer = null;
      this.activitySentAt = steadyNow();
      const name = this.activity;
      this.client.user?.setActivity(name ? { name: name.slice(0, 120), type: ActivityType.Listening } : undefined);
    }, wait);
    this.activityTimer.unref();
  }

  // After a play from Discord, joins the person's voice channel when the bot is not in one yet, as people expect from
  // a music bot. A failure here (no permission, say) does not undo the add; the person can still /join.
  // When the bot cannot join (the person is in no voice channel, or a permission is missing), the person is told,
  // privately: the track is in the queue, but nothing sounds in Discord yet.
  private async autoJoin(interaction: ChatInputCommandInteraction, context: ActionContext, lang: Lang): Promise<void> {
    if (!interaction.inCachedGuild() || this.voice.channel(context.guildId)) return;
    let reason: string;
    if (!interaction.guild.voiceStates.cache.get(interaction.user.id)?.channelId) {
      reason =
        lang === 'ko'
          ? '봇이 음성 채널에 없음: 음성 채널에 들어간 뒤 /참가를 쓰세요'
          : 'The bot is not in a voice channel: join one and use /join';
    } else {
      try {
        await this.options.actions.join(context, null);
        return;
      } catch (error) {
        this.options.log.debug('could not join the voice channel after a play', { error });
        reason = sayError(error instanceof Error ? error.message : String(error), lang);
      }
    }
    await interaction.followUp({ embeds: [note(lang, reason, reason)], flags: MessageFlags.Ephemeral }).catch(() => {});
  }

  /** Whether the bot is logged in and receiving events. */
  ready(): boolean {
    return this.client.isReady();
  }

  /** The gateway's state as the metrics name it, and its last heartbeat's round trip (-1 before one). */
  gateway(): { state: (typeof GATEWAY_STATES)[number]; pingMs: number } {
    return { state: GATEWAY_STATE[this.client.ws.status] ?? 'idle', pingMs: this.client.ws.ping };
  }

  /** A server's text channels the bot may post in (and embed in), in Discord's order: where alerts can go. */
  textChannels(guildId: string): TextChannelInfo[] {
    const guild = this.client.guilds.cache.get(guildId);
    const me = guild?.members.me;
    if (!guild || !me) return [];
    const rights = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
    return (
      [...guild.channels.cache.values()]
        // Text and announcement channels: where people read what jukecord says.
        .filter(
          (channel): channel is TextChannel | NewsChannel =>
            channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement,
        )
        .filter((channel) => channel.permissionsFor(me)?.has(rights))
        .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
        .map((channel) => ({ id: channel.id, name: channel.name }))
    );
  }

  /** Posts an alert in a server's alerts channel (see app/alerts.ts), waiting for Discord after a start. */
  async post(guildId: string, channelId: string, alert: Alert): Promise<void> {
    await this.connected(120_000);
    const guild = this.client.guilds.cache.get(guildId);
    const channel = guild?.channels.cache.get(channelId);
    if (!guild || !channel?.isSendable()) throw new Error('the alerts channel is not there, or not one to post in');
    // The server's own language: nobody asked, so there is no one person's to answer in.
    const lang = langOf(guild.preferredLocale);
    const text = lang === 'ko' ? alert.ko : alert.en;
    // Trouble has the colour of a problem; the end of it does not.
    await channel.send({ embeds: [alert.over ? note(lang, text, text) : problem(text)] });
  }

  // Resolves once the bot is connected to Discord, or rejects after `ms`. Everyone waiting shares one listener: an
  // alert for every server at the start (a full disk) added one each, past the eleven Node warns about.
  private connected(ms: number): Promise<void> {
    if (this.client.isReady()) return Promise.resolve();
    // The one wait on this client, made by the first to wait on it: its own ready, or the first login of any client (a
    // login that failed makes a new client, which those waiting are not left behind on).
    const client = this.client;
    if (this.waiting?.client !== client) {
      const ready = new Promise<void>((resolve) => client.once(Events.ClientReady, () => resolve()));
      this.waiting = { client, ready: Promise.race([this.firstLogin, ready]) };
    }
    const loggedIn = this.waiting.ready;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the bot did not connect to Discord in time')), ms);
      // Waiting for Discord never keeps jukecord running by itself.
      timer.unref();
      void loggedIn.then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /**
   * Logs in and starts answering. Resolves once the first login has worked or failed; it never fails jukecord's start.
   * A login that fails (Discord out of reach, a name that does not resolve, the token refused) leaves jukecord running
   * browser-only: it is said in Discord's terms in the log, in status, doctor and the panel (trouble), and tried again
   * with longer waits, except a refused token, which only a new token mends. It ended jukecord at every start, on a
   * sentence that blamed JUKECORD_HOST for discord.com, and a token saved from the panel stranded its host.
   * Registration of commands follows a login in the background.
   */
  async start(): Promise<void> {
    // The "listening to" line under the bot's name follows the last server that changed (once, whatever the client).
    this.options.bus.on('player', (snapshot) => {
      const title = snapshot.status === 'playing' ? (snapshot.track?.title ?? null) : null;
      this.showActivity(title);
    });
    await this.attempt();
  }

  // What the bot answers on one client: its login, the servers that add or remove it, the commands and buttons, the
  // people in voice, and a gateway that closes for good after the login (the token refused there).
  private wire(client: Client): void {
    const log = this.options.log;
    client.once(Events.ClientReady, (ready) => {
      this.serversKnown = true;
      // Logged in: the trouble of earlier tries is over, and the next failure waits the shortest time again.
      this.problem = null;
      this.failures = 0;
      log.info('logged in to Discord', { as: ready.user.tag, servers: ready.guilds.cache.size });
      this.loggedInNow();
      for (const guild of ready.guilds.cache.values()) void this.register(guild);
      // Back to the voice channels the bot was in before the restart, where people are now.
      void this.comeBackToVoice();
    });
    // A server that adds the bot later gets the commands at once.
    client.on(Events.GuildCreate, (guild) => void this.register(guild));
    // A server that removes the bot (an outage comes as GuildUnavailable instead, and needs nothing).
    client.on(Events.GuildDelete, (guild) => void this.removed(guild.id));
    client.on(Events.InteractionCreate, (interaction) => {
      if (interaction.isChatInputCommand()) void this.onCommand(interaction);
      else if (interaction.isButton()) void this.onButton(interaction);
      else if (interaction.isAutocomplete()) void this.onAutocomplete(interaction);
    });
    // People coming and going in voice decide whether the bot is alone in its channel (see VoiceManager).
    client.on(Events.VoiceStateUpdate, (before, after) => {
      void this.voice.voiceStateChanged(after.guild.id ?? before.guild.id);
    });
    // The gateway closed for good (discord.js does not connect again by itself): a token refused there, or a close
    // only a new client gets past, said and tried as a login that failed. Not this client's any more: nothing.
    client.on(Events.ShardDisconnect, (event) => {
      if (this.stopping || client !== this.current || !CLOSED_FOR_GOOD.has(event.code)) return;
      this.failed(loginTrouble({ code: event.code }));
    });
  }

  // One login, with the client made for it: its trouble said, and the next try set, when it fails.
  private async attempt(): Promise<void> {
    const client = this.current;
    this.wire(client);
    const login = this.options.login ?? ((each: Client, token: string) => each.login(token));
    try {
      await login(client, this.options.token);
    } catch (error) {
      // A stop under way ended the login: that is the stop, not a failure to say or to try again.
      if (this.stopping || client !== this.current) return;
      this.failed(loginTrouble(error));
    }
  }

  // A login that failed: said in Discord's terms, jukecord running browser-only meanwhile, and tried again with a new
  // client after a longer wait each time, unless the token was refused (a restart with a new token tries it).
  private failed(trouble: LoginTrouble): void {
    const log = this.options.log;
    const before = this.problem;
    this.problem = trouble;
    this.failures += 1;
    // The client is done with (discord.js has destroyed one whose login failed; a gateway closed for good has not).
    void this.current.destroy().catch(() => {});
    if (trouble.kind === 'refused') {
      // Worded so the log's redaction of an authorization ("Bot <token>") leaves it whole: "bot token" and "Bot page"
      // read as one to it.
      log.warn(
        "Discord refused the bot's token: reset it on the bot's page in the Developer Portal, and give jukecord the new one (the panel's Discord sheet, or JUKECORD_DISCORD_TOKEN); it runs browser-only until then",
      );
      return;
    }
    const wait = (this.options.retryMs ?? RETRY)(this.failures);
    // Said as a warning when it is new (the first failure, or another reason); the same again is the log's alone.
    const fields = { reason: trouble.why ?? 'it did not answer', inSeconds: Math.round(wait / 1000) };
    const again = before?.kind === trouble.kind && before.why === trouble.why;
    if (again) log.info('Discord still cannot be reached; trying again', fields);
    else log.warn('Discord could not be reached; jukecord runs browser-only meanwhile, and tries again', fields);
    this.retry = setTimeout(() => {
      this.retry = null;
      if (this.stopping) return;
      // A new client for the next try (see current).
      this.current = newClient();
      void this.attempt();
    }, wait);
    // The wait never keeps jukecord running by itself.
    this.retry.unref();
  }

  /**
   * The bot was removed from a server (kicked, or the server deleted). Its player stops, so nothing is fetched for a
   * server nobody can reach any more; the bot is out of its voice channel; and the commands are registered again if
   * the server adds the bot back: Discord removed them with the bot, and the stored fingerprint would say they are
   * there. The queue, the history and the playlists stay, for that day.
   */
  async removed(guildId: string): Promise<void> {
    this.options.log.info('removed from a server', { guild: guildId });
    await this.options.discord.clearCommandsHash(guildId);
    await this.voice.leave(guildId);
    await this.options.players.existing(guildId)?.stop();
  }

  /**
   * Leaves voice everywhere and logs out. Handing over (`handOver`: another jukecord acts now, with the same bot), it
   * closes its voice connections without telling Discord it left (see VoiceManager.leaveAll).
   */
  async stop(options: { readonly handOver?: boolean } = {}): Promise<void> {
    // No login after this one: a try waiting for its turn is called off, one under way ends with the client.
    this.stopping = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    // Leaving every channel now is jukecord stopping: the channels stay kept for the restart.
    this.memory?.freeze();
    this.keeper.stop();
    await this.voice.leaveAll(options);
    await this.client.destroy();
  }

  // Goes back, after a restart, to the voice channels the bot was in where people are now (or where its server asked
  // it to stay), and says so in each (see rejoin.ts): with the now-playing card, paused, so the people there can play
  // on.
  private async comeBackToVoice(): Promise<void> {
    if (!this.memory) return;
    const channelOf = (guildId: string, channelId: string) =>
      this.client.guilds.cache.get(guildId)?.channels.cache.get(channelId);
    await this.memory
      .rejoin({
        people: (guildId, channelId) => {
          const channel = channelOf(guildId, channelId);
          return channel?.isVoiceBased() ? channel.members.filter((member) => !member.user.bot).size : 0;
        },
        // A server's stay setting: the bot goes back to its channel with nobody in it too.
        stays: async (guildId) => (await this.options.settings.community(guildId)).stay,
        // In voice by the voice manager's own account (a connection it made since the start).
        inVoice: (guildId) => this.voice.channel(guildId) !== null,
        join: (guildId, channelId) => this.voice.join(guildId, channelId, null),
        told: async (guildId, channelId) => {
          const guild = this.client.guilds.cache.get(guildId);
          const channel = channelOf(guildId, channelId);
          const me = guild?.members.me;
          // A voice channel's own chat, when the bot may post there; nothing otherwise.
          if (!guild || !me || !channel?.isTextBased() || !channel.isVoiceBased()) return;
          const rights = [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks,
          ];
          if (!channel.permissionsFor(me)?.has(rights)) return;
          // The server's own language: nobody asked, so there is no one person's to answer in.
          const lang = langOf(guild.preferredLocale);
          const card = await this.card(
            this.options.actions.nowPlaying({ guildId, userId: null, mayControl: false, mayManage: false }),
            lang,
          );
          const message = await channel.send({
            embeds: [
              note(lang, 'jukecord restarted and is back in this channel', 'jukecord가 다시 시작해 이 채널로 돌아옴'),
              ...card.embeds,
            ],
            components: card.components,
          });
          // The card people in the channel use from now on, kept current (its first edit drops the note above).
          this.keeper.keep(guildId, { lang, edit: (payload) => message.edit(payload as never) }, card);
        },
      })
      .catch((error: unknown) => this.options.log.warn('could not come back to voice after a restart', { error }));
  }

  // Puts this version's commands in a server (replacing whatever an older version registered).
  private async register(guild: Guild): Promise<void> {
    try {
      const definitions = commandDefinitions();
      // Discord allows 200 registrations per server a day; a restart with unchanged commands registers nothing.
      const hash = createHash('sha256').update(JSON.stringify(definitions)).digest('hex');
      if ((await this.options.discord.commandsHash(guild.id)) === hash) return;
      await guild.commands.set(definitions);
      await this.options.discord.setCommandsHash(guild.id, hash);
      this.options.log.info('registered commands', { server: guild.name });
    } catch (error) {
      this.options.log.warn('could not register commands', { server: guild.name, error });
    }
  }

  // Who is asking and whether they may change the music: everyone, unless the server set a DJ role (one deleted in
  // Discord since counts as none, see djRoleNow). People who can manage the server always may.
  private async context(
    interaction: ChatInputCommandInteraction | ButtonInteraction | AutocompleteInteraction,
  ): Promise<ActionContext | null> {
    if (!interaction.inGuild()) return null;
    const role = djRoleNow(
      (await this.options.settings.get(interaction.guildId)).djRoleId,
      this.knownRoles(interaction.guildId),
    );
    const roles = interaction.member.roles;
    const hasRole = role === null || (Array.isArray(roles) ? roles.includes(role) : roles.cache.has(role));
    const manager = interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
    return {
      guildId: interaction.guildId,
      userId: interaction.user.id,
      mayControl: hasRole || manager,
      mayManage: manager,
    };
  }

  private async onCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    const lang = langOf(interaction.locale);
    // Commands are a server's: elsewhere there is nothing to answer.
    if (!interaction.inGuild()) return;
    const actions = this.options.actions;
    const options = interaction.options;
    try {
      // Lookups can take seconds; answer "thinking" first so Discord does not time the command out (3 s). Commands
      // that only look something up answer the person alone, so the channel keeps the music, not the questions: the
      // history and the statistics too, and a command this version no longer has. The now-playing card (/np) is the
      // channel's, with its keys for everyone.
      const sub = interaction.options.getSubcommand(false);
      // A like and a person's likes are theirs alone, so they are answered to that person too (adding them all to the
      // queue is everyone's, and said in the channel).
      const lookup =
        ['version', 'queue', 'history', 'stats', 'lyrics', 'share', 'like'].includes(interaction.commandName) ||
        !COMMAND_NAMES.has(interaction.commandName) ||
        (interaction.commandName === 'dj' && sub === 'show') ||
        (interaction.commandName === 'playlist' && (sub === 'list' || sub === 'export')) ||
        (interaction.commandName === 'alerts' && sub === 'show') ||
        (interaction.commandName === 'likes' && sub !== 'add');
      await interaction.deferReply(lookup ? { flags: MessageFlags.Ephemeral } : {});
      // Who asks, and whether they may change the music, read from the database after the answer is deferred (a
      // database slow to answer would have Discord give up on the command first) and inside the try: a database that
      // does not answer is said to the person, where it left them with "the application did not respond".
      const context = await this.context(interaction);
      if (!context) return;
      await this.remember(interaction);
      switch (interaction.commandName) {
        case 'add': {
          const at = options.getString('where') === 'next' ? 'next' : 'end';
          const result = await actions.add(context, options.getString('input', true), at);
          await interaction.editReply({ embeds: [addedCard(result, lang)] });
          await this.autoJoin(interaction, context, lang);
          return;
        }
        case 'play': {
          const result = await actions.playNow(context, options.getString('input', true));
          await interaction.editReply({ embeds: [addedCard(result, lang)] });
          await this.autoJoin(interaction, context, lang);
          return;
        }
        case 'skip': {
          // Without the DJ role it may be a vote: the card then says how the vote stands.
          const { snapshot } = await actions.skip(context);
          await this.replyCard(interaction, snapshot, lang);
          return;
        }
        case 'drop':
          await this.replyCard(interaction, await actions.removeCurrent(context), lang);
          return;
        case 'pause':
          await this.replyCard(interaction, await actions.pause(context), lang);
          return;
        case 'resume':
          await this.replyCard(interaction, await actions.resume(context), lang);
          return;
        case 'repeat':
          await this.replyCard(interaction, await actions.repeat(context, options.getString('mode', true)), lang);
          return;
        case 'seek': {
          let at: number;
          try {
            at = parseTimestamp(options.getString('time', true));
          } catch (error) {
            throw new ActionError('invalid', error instanceof Error ? error.message : String(error));
          }
          await this.replyCard(interaction, await actions.seek(context, at), lang);
          return;
        }
        case 'stop': {
          // With after-track: when this track ends (True), or not after all (False); the card says which.
          const after = options.getBoolean('after-track');
          if (after !== null) {
            // A now-playing card like any other, kept current as the player changes (it stayed as it was drawn).
            await this.replyCard(interaction, await actions.stopAfter(context, after), lang);
            return;
          }
          await actions.stop(context);
          await interaction.editReply({
            // Stopped as the panel says it, 정지됨.
            embeds: [note(lang, 'Stopped (the queue stays)', '정지됨(대기열은 그대로)')],
          });
          return;
        }
        case 'np':
          await this.replyCard(interaction, actions.nowPlaying(context), lang);
          return;
        case 'queue':
          await interaction.editReply({
            embeds: [queueCard((await actions.queue(context)).items, options.getInteger('page') ?? 1, lang)],
          });
          return;
        case 'remove': {
          // People see 1-based numbers in /queue; the action takes the item's ID.
          const item = (await actions.queue(context)).items[options.getInteger('position', true) - 1];
          if (!item) throw new ActionError('not-found', 'there is no track with that number in the queue');
          await actions.remove(context, item.id);
          const title = item.track.title;
          await interaction.editReply({ embeds: [note(lang, `Removed "${plain(title)}"`, `"${plain(title)}" 뺌`)] });
          return;
        }
        case 'move': {
          const items = (await actions.queue(context)).items;
          const item = items[options.getInteger('from', true) - 1];
          if (!item) throw new ActionError('not-found', 'there is no track with that number in the queue');
          // A place past the end is said, as the command line and the API say it: it was moved to the end unsaid.
          const to = options.getInteger('to', true);
          if (to > items.length)
            throw new ActionError('invalid', `there is no number ${to} in the queue (it has ${items.length})`);
          await actions.move(context, item.id, to - 1);
          const title = item.track.title;
          await interaction.editReply({
            embeds: [note(lang, `Moved "${plain(title)}" to ${to}`, `"${plain(title)}" ${to}번으로 옮김`)],
          });
          return;
        }
        case 'jump': {
          const item = (await actions.queue(context)).items[options.getInteger('position', true) - 1];
          if (!item) throw new ActionError('not-found', 'there is no track with that number in the queue');
          await this.replyCard(interaction, await actions.jump(context, item.id), lang);
          return;
        }
        case 'shuffle':
          await actions.shuffle(context);
          await interaction.editReply({ embeds: [note(lang, 'Shuffled the queue', '대기열 섞음')] });
          return;
        case 'dedupe': {
          const removed = await actions.dedupe(context);
          await interaction.editReply({
            embeds: [
              removed === 0
                ? note(lang, 'No duplicates', '중복 없음')
                : note(
                    lang,
                    removed === 1 ? 'Removed 1 duplicate' : `Removed ${removed} duplicates`,
                    `중복 ${removed}곡 제거함`,
                  ),
            ],
          });
          return;
        }
        case 'clear': {
          const removed = await actions.clear(context);
          await interaction.editReply({
            embeds: [
              // Nothing to take out is said as such: "Removed 0 tracks" read as if something had gone wrong.
              removed === 0
                ? note(lang, 'The queue is empty already', '대기열이 이미 비어 있음')
                : note(lang, removed === 1 ? 'Removed 1 track' : `Removed ${removed} tracks`, `${removed}곡 뺌`),
            ],
          });
          return;
        }
        case 'history':
          await interaction.editReply({ embeds: [historyCard(await actions.history(context, 10), lang)] });
          return;
        case 'playlist':
          await this.onPlaylist(interaction, context, lang);
          return;
        case 'join': {
          const joined = await actions.join(context, options.getChannel('channel')?.id ?? null);
          await interaction.editReply({
            embeds: [note(lang, `Joined ${plain(joined.name)}`, `${plain(joined.name)}에 들어옴`)],
          });
          return;
        }
        case 'leave': {
          // The channel's name, read before leaving it.
          const left = this.voice.channel(context.guildId)?.name ?? '';
          await actions.leave(context);
          await interaction.editReply({ embeds: [note(lang, `Left ${plain(left)}`, `${plain(left)}에서 나감`)] });
          return;
        }
        case 'listen':
          await interaction.editReply({
            embeds: [
              this.options.panelUrl
                ? note(lang, `Listen along: ${this.options.panelUrl}`, `같이 듣기: ${this.options.panelUrl}`)
                : note(lang, 'The panel has no address people can open', '아직 열 수 있는 패널 주소가 없음'),
            ],
          });
          return;
        case 'stats':
          await interaction.editReply({
            embeds: [
              statsCard(
                await actions.stats(context, options.getInteger('days') ?? 30, offsetOf(interaction.locale)),
                lang,
              ),
            ],
          });
          return;
        case 'dj': {
          const sub = options.getSubcommand();
          const settings =
            sub === 'show'
              ? await actions.settings(context)
              : await actions.djRole(context, sub === 'set' ? options.getRole('role', true).id : null);
          await interaction.editReply({ embeds: [djCard(settings, lang)] });
          return;
        }
        case 'version': {
          const status = actions.status();
          await interaction.editReply({
            embeds: [note(lang, `jukecord ${status.version}`, `jukecord ${status.version}`)],
          });
          return;
        }
        case 'wrapped': {
          // The choice ("this month") as the time it names where the person is, then that time in music.
          const offset = offsetOf(interaction.locale);
          const period = relativePeriod(options.getString('period'), offset);
          await interaction.editReply(
            wrappedCard(
              await actions.wrapped(context, period, offset),
              lang,
              interaction.guild?.name ?? '',
              this.options.panelUrl,
              offset,
            ),
          );
          return;
        }
        case 'alerts': {
          // Where jukecord tells this server about trouble: shown, chosen (a text channel), or nowhere.
          const sub = options.getSubcommand();
          const settings =
            sub === 'show'
              ? await actions.settings(context)
              : await actions.alertsChannel(
                  context,
                  sub === 'set' ? (options.getChannel('channel', true)?.id ?? null) : null,
                );
          await interaction.editReply({ embeds: [alertsCard(settings, lang)] });
          return;
        }
        case 'share':
          await this.onShare(interaction, context, lang);
          return;
        case 'lyrics': {
          // The title of the track the lyrics are for: the action takes the track playing as it is called.
          const title = actions.nowPlaying(context).track?.title ?? '';
          const lyrics = await actions.lyrics(context);
          await interaction.editReply({ embeds: [lyricsCard(lyrics, title, options.getInteger('page') ?? 1, lang)] });
          return;
        }
        case 'stay': {
          const settings = await actions.stay(context, options.getString('mode', true) === 'on');
          await interaction.editReply({
            embeds: [
              settings.stay
                ? note(lang, 'Stays in voice when everyone has left', '모두 나가도 음성 채널에 남음')
                : note(lang, 'Leaves voice after a while alone', '혼자 남으면 잠시 뒤 음성 채널에서 나감'),
            ],
          });
          return;
        }
        case 'voteskip': {
          const settings = await actions.voteSkip(context, options.getString('mode', true) === 'on');
          await interaction.editReply({
            embeds: [
              settings.voteSkip
                ? note(
                    lang,
                    'People without the DJ role can skip when half of the listeners agree',
                    'DJ 역할이 없어도 듣는 사람 절반이 찬성하면 건너뜀',
                  )
                : note(lang, 'Skip needs the DJ role', '건너뛰기에 DJ 역할이 필요함'),
            ],
          });
          return;
        }
        case 'turns': {
          if (options.getSubcommand() === 'now') {
            const moved = await actions.turnsNow(context);
            await interaction.editReply({
              embeds: [
                moved === 0
                  ? note(lang, 'The queue already takes turns', '대기열이 이미 번갈아 놓여 있음')
                  : note(
                      lang,
                      `Moved ${counted(moved, 'track', 'tracks')} so people take turns`,
                      `사람마다 번갈아 오도록 ${moved}곡 옮김`,
                    ),
              ],
            });
            return;
          }
          const settings = await actions.takeTurns(context, options.getString('mode', true) === 'on');
          await interaction.editReply({
            embeds: [
              settings.takeTurns
                ? note(
                    lang,
                    'The queue plays one track from each person in turn',
                    '추가하는 곡이 사람마다 번갈아 들어감',
                  )
                : note(lang, 'Tracks added go at the end', '추가하는 곡이 맨 뒤로 들어감'),
            ],
          });
          return;
        }
        case 'limit': {
          const settings = await actions.personLimit(context, options.getInteger('tracks', true));
          await interaction.editReply({
            embeds: [
              settings.personLimit === 0
                ? note(lang, 'No limit of tracks per person', '한 사람당 곡 수 제한 없음')
                : note(
                    lang,
                    `Each person may have ${counted(settings.personLimit, 'track', 'tracks')} in the queue`,
                    `한 사람이 대기열에 ${settings.personLimit}곡까지 추가할 수 있음`,
                  ),
            ],
          });
          return;
        }
        case 'volume':
        case 'sound': {
          const sound =
            interaction.commandName === 'volume'
              ? await actions.volume(context, options.getInteger('percent', true))
              : await actions.sound(context, options.getString('preset', true));
          await interaction.editReply({ embeds: [soundCard(sound, lang)] });
          return;
        }
        case 'like': {
          const track = actions.nowPlaying(context).track;
          if (!track) throw new ActionError('conflict', 'nothing is playing');
          const liked = await actions.like(context, track.id);
          const title = liked.track.title;
          await interaction.editReply({
            embeds: [note(lang, `Liked "${plain(title)}"`, `좋아요 목록에 추가: "${plain(title)}"`)],
          });
          return;
        }
        case 'likes':
          await this.onLikes(interaction, context, lang);
          return;
        case 'autoplay':
          await this.replyCard(interaction, await actions.autoplay(context, options.getString('mode', true)), lang);
          return;
        default:
          // A command from an older registration that this version no longer has.
          await interaction.editReply({
            embeds: [problem(lang === 'ko' ? '더는 없는 명령' : 'This command no longer exists')],
          });
      }
    } catch (error) {
      await this.fail(interaction, error);
    }
  }

  private async onPlaylist(
    interaction: ChatInputCommandInteraction,
    context: ActionContext,
    lang: Lang,
  ): Promise<void> {
    const actions = this.options.actions;
    const options = interaction.options;
    switch (options.getSubcommand()) {
      case 'list':
        await interaction.editReply({ embeds: [playlistsCard(await actions.playlists(context), lang)] });
        return;
      case 'save': {
        const saved = await actions.playlistSave(context, options.getString('name', true));
        // Saving over a playlist of that name replaces it, which is said: "Saved" read as if nothing was lost. Whether
        // it did is the store's answer, so the word and what was done agree.
        await interaction.editReply({
          embeds: [
            saved.replaced
              ? note(
                  lang,
                  `Replaced "${plain(saved.name)}" (${saved.size})`,
                  `"${plain(saved.name)}" 덮어씀(${saved.size}곡)`,
                )
              : note(
                  lang,
                  `Saved "${plain(saved.name)}" (${saved.size})`,
                  `"${plain(saved.name)}" 저장(${saved.size}곡)`,
                ),
          ],
        });
        return;
      }
      case 'load': {
        // At the end unless next is chosen, as /add and /likes add take it.
        const at = options.getString('where') === 'next' ? 'next' : 'end';
        const result = await actions.playlistLoad(context, options.getString('name', true), at);
        await interaction.editReply({ embeds: [addedCard(result, lang)] });
        await this.autoJoin(interaction, context, lang);
        return;
      }
      case 'rename': {
        const renamed = await actions.playlistRename(
          context,
          options.getString('name', true),
          options.getString('new_name', true),
        );
        await interaction.editReply({
          embeds: [note(lang, `Renamed to "${plain(renamed.name)}"`, `새 이름: "${plain(renamed.name)}"`)],
        });
        return;
      }
      case 'delete': {
        const name = options.getString('name', true);
        await actions.playlistDelete(context, name);
        await interaction.editReply({ embeds: [note(lang, `Deleted "${plain(name)}"`, `"${plain(name)}" 지움`)] });
        return;
      }
      case 'export': {
        // The file itself, attached to the answer (to the person who asked).
        const file = await actions.playlistExport(
          context,
          options.getString('name', true),
          options.getString('format') ?? 'text',
        );
        await interaction.editReply({
          embeds: [note(lang, `"${plain(file.name)}" as a file`, `"${plain(file.name)}" 파일`)],
          files: [new AttachmentBuilder(Buffer.from(file.content, 'utf8'), { name: file.filename })],
        });
        return;
      }
      case 'import': {
        const attachment = options.getAttachment('file', true);
        if (attachment.size > 1024 * 1024) throw new ActionError('invalid', 'the file is larger than 1 MiB');
        if (!this.options.fetch) throw new ActionError('unavailable', 'importing a file is not set up here');
        // Discord keeps the file at a public address; jukecord fetches it as it fetches anything (public addresses).
        const fetched = await this.options.fetch(attachment.url, { maxBytes: 1024 * 1024, timeoutMs: 15_000 });
        if (fetched.status !== 200) throw new ActionError('unavailable', 'Discord did not hand over the file');
        const result = await actions.playlistImport(context, options.getString('name', true), fetched.text);
        const name = result.playlist.name;
        const left = result.leftOut;
        // A file cut at the most a playlist holds says so, with how many it had and the limit.
        const all = result.tracks + left;
        await interaction.editReply({
          embeds: [
            result.cut > 0
              ? note(
                  lang,
                  `Imported "${plain(name)}": ${result.tracks} of ${all} tracks; a playlist holds at most ${result.most}`,
                  `"${plain(name)}" 가져옴: ${all}곡 가운데 ${result.tracks}곡(플레이리스트에는 ${result.most}곡까지 담을 수 있음)`,
                )
              : note(
                  lang,
                  `Imported "${plain(name)}": ${counted(result.tracks, 'track', 'tracks')}${left > 0 ? `, ${left} left out` : ''}`,
                  `"${plain(name)}" 가져옴: ${result.tracks}곡${left > 0 ? `, ${left}곡 빠짐` : ''}`,
                ),
          ],
        });
        return;
      }
    }
  }

  // A person's likes: the list, all of them into the queue, one taken back.
  private async onLikes(interaction: ChatInputCommandInteraction, context: ActionContext, lang: Lang): Promise<void> {
    const actions = this.options.actions;
    const options = interaction.options;
    switch (options.getSubcommand()) {
      case 'show':
        await interaction.editReply({
          embeds: [likesCard(await actions.likes(context), options.getInteger('page') ?? 1, lang)],
        });
        return;
      case 'add': {
        const result = await actions.likesAdd(context, options.getString('where') === 'next' ? 'next' : 'end');
        await interaction.editReply({ embeds: [addedCard(result, lang)] });
        await this.autoJoin(interaction, context, lang);
        return;
      }
      case 'remove': {
        // The 1-based numbers of /likes show.
        const entry = (await actions.likes(context))[options.getInteger('position', true) - 1];
        if (!entry) throw new ActionError('not-found', 'that track is not in your likes');
        await actions.unlike(context, entry.track.id);
        const title = entry.track.title;
        await interaction.editReply({
          embeds: [note(lang, `Took back the like of "${plain(title)}"`, `좋아요 취소함: "${plain(title)}"`)],
        });
        return;
      }
    }
  }

  // Listening links, answered to the person alone (a link is for them to pass on): a new one, the ones that still
  // work, or one revoked by its number in the list.
  private async onShare(interaction: ChatInputCommandInteraction, context: ActionContext, lang: Lang): Promise<void> {
    const actions = this.options.actions;
    const options = interaction.options;
    switch (options.getSubcommand()) {
      case 'create': {
        // A link to a panel nobody can open would be no link at all.
        const panel = this.options.panelUrl;
        if (!panel) {
          await interaction.editReply({
            embeds: [note(lang, 'The panel has no address people can open', '아직 열 수 있는 패널 주소가 없음')],
          });
          return;
        }
        const { code, link } = await actions.listenLinkCreate(context, options.getInteger('days') ?? 7);
        await interaction.editReply({ embeds: [listenLinkCard(`${panel}/listen#${code}`, link, lang)] });
        return;
      }
      case 'list':
        await interaction.editReply({ embeds: [listenLinksCard(await actions.listenLinks(context), lang)] });
        return;
      case 'revoke': {
        const id = options.getInteger('number', true);
        await actions.listenLinkRevoke(context, id);
        await interaction.editReply({
          embeds: [note(lang, `Revoked listening link ${id}`, `듣기 링크 ${id}번 폐기함`)],
        });
        return;
      }
    }
  }

  // The pause, resume and skip buttons on a "now playing" card.
  private async onButton(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.inGuild() || !interaction.customId.startsWith('jukecord:')) return;
    const actions = this.options.actions;
    // "jukecord:pause:ko": the action, and the language the card was made in (older cards have none: the presser's);
    // Skip also carries the track the card showed ("jukecord:skip:ko:42"; older cards none).
    const [, action, made, shown] = interaction.customId.split(':');
    const track = shown && /^\d+$/.test(shown) ? Number(shown) : undefined;
    const cardLang: Lang = made === 'ko' || made === 'en' ? made : langOf(interaction.locale);
    // Who presses, kept for the card drawn again after a refusal (below), and read inside the try: a database that
    // does not answer is said to them (see onCommand), where it left them with "the application did not respond".
    let context: ActionContext | null = null;
    try {
      context = await this.context(interaction);
      if (!context) return;
      await this.remember(interaction);
      // Skip may be a vote the track does not go by: its answer says how the vote stands then.
      const answer =
        action === 'pause'
          ? { snapshot: await actions.pause(context), votes: null }
          : action === 'resume'
            ? { snapshot: await actions.resume(context), votes: null }
            : await actions.skip(context, track);
      // The card itself is updated in place, so the channel does not fill with copies; it is the card people use now,
      // so it is the one kept current. Its Skip says how a vote stands.
      await this.updateCard(interaction, answer.snapshot, cardLang);
      // The card is everyone's and cannot say whose the vote was: the presser alone is told theirs counted, in their
      // own language (a second press of theirs changes nothing, and without this said nothing either).
      if (answer.votes) {
        await interaction
          .followUp({
            embeds: [votedNote(answer.votes.votes, answer.votes.needed, langOf(interaction.locale))],
            flags: MessageFlags.Ephemeral,
          })
          .catch((failure: unknown) => this.options.log.debug('could not say a vote was cast', { error: failure }));
      }
    } catch (error) {
      // A card out of date (paused since, another track, nothing playing now): its key did nothing because the player
      // is that way already. The card is drawn again from what plays now; a refusal left it wrong, and told the person
      // "nothing is playing" about a paused track.
      if (context && error instanceof ActionError && error.code === 'conflict') {
        await this.updateCard(interaction, actions.nowPlaying(context), cardLang).catch((failure: unknown) =>
          this.options.log.debug('could not draw a card again', { error: failure }),
        );
        return;
      }
      await this.fail(interaction, error);
    }
  }

  // The now-playing card of a snapshot, as every card is drawn (a command's answer, a key's redraw, the card kept
  // current): with a vote to skip under way, its Skip button and the line under the bar say how the vote stands.
  private async card(snapshot: PlayerSnapshot, lang: Lang): Promise<ReturnType<typeof nowCard>> {
    return nowCard(snapshot, lang, this.options.panelUrl, await openVotes(this.options.actions, snapshot.guildId));
  }

  // Answers a command with the now-playing card, and keeps that card current from now on (see keeper.ts): the newest
  // card in a server is the one people look at.
  private async replyCard(
    interaction: ChatInputCommandInteraction,
    snapshot: PlayerSnapshot,
    lang: Lang,
  ): Promise<void> {
    const payload = await this.card(snapshot, lang);
    const message = await interaction.editReply(payload);
    this.keeper.keep(
      snapshot.guildId,
      keptCard((next) => interaction.editReply(next as never), message, lang),
      payload,
    );
  }

  // Draws a card whose key was pressed again, and keeps it current from now on.
  private async updateCard(interaction: ButtonInteraction, snapshot: PlayerSnapshot, lang: Lang): Promise<void> {
    const payload = await this.card(snapshot, lang);
    await interaction.update(payload);
    this.keeper.keep(
      snapshot.guildId,
      keptCard((next) => interaction.editReply(next as never), interaction.message, lang),
      payload,
    );
  }

  // The searches under way for Discord's suggestions, one per person: Discord asks again as the words change, and the
  // newer question stops the older search, which would only hold a lookup slot the newer one needs.
  private readonly suggesting = new Map<string, AbortController>();

  // Suggestions as people type (see suggest). Ones that cannot be made (the database not answering among the reasons)
  // are none, as for words that find nothing: Discord shows no failure of a suggestion, and an error left unhandled
  // was only "a promise was rejected" in the log. A bug is said there in full.
  private async onAutocomplete(interaction: AutocompleteInteraction): Promise<void> {
    try {
      await this.suggest(interaction);
    } catch (error) {
      if (!(error instanceof ConnectionError) && !(error instanceof ActionError))
        this.options.log.warn('could not make suggestions', { error });
      await interaction.respond([]).catch(() => {});
    }
  }

  // Suggestions as people type: what a search finds for /play's and /add's input, playlist names for the playlists.
  private async suggest(interaction: AutocompleteInteraction): Promise<void> {
    if (!interaction.inGuild()) return;
    const focused = interaction.options.getFocused(true);
    if (focused.name === 'input') {
      const context = await this.context(interaction);
      if (!context) return;
      const person = interaction.user.id;
      this.suggesting.get(person)?.abort();
      const mine = new AbortController();
      this.suggesting.set(person, mine);
      const choices = await suggestions(
        focused.value,
        (words, signal) => this.options.actions.search(context, words, 10, signal),
        mine.signal,
      );
      if (this.suggesting.get(person) === mine) this.suggesting.delete(person);
      // A newer question from the same person is answered instead; this one's time is over anyway.
      if (mine.signal.aborted) return;
      await interaction.respond(choices).catch(() => {});
      return;
    }
    const typed = String(focused.value).toLowerCase();
    const names = (
      await this.options.actions.playlists({
        guildId: interaction.guildId,
        userId: interaction.user.id,
        mayControl: false,
        mayManage: false,
      })
    )
      .map((playlist) => playlist.name)
      .filter((name) => name.toLowerCase().includes(typed))
      .slice(0, 25);
    await interaction.respond(names.map((name) => ({ name, value: name }))).catch(() => {});
  }

  // A failed command: the reason goes to the person who asked only (an ephemeral follow-up keeps the channel clean).
  private async fail(interaction: ChatInputCommandInteraction | ButtonInteraction, error: unknown): Promise<void> {
    const lang = langOf(interaction.locale);
    // The API's rule (src/web/server.ts): a refusal from the actions, and a request the data does not allow (a
    // StoreError), say what is wrong; the database not answering says so, and to try again in a moment (both were
    // "Something went wrong"); anything else is jukecord's own fault, logged in full and shown as one plain line.
    const said =
      error instanceof ActionError || error instanceof StoreError
        ? error.message
        : error instanceof ConnectionError
          ? DATABASE_DOWN
          : null;
    const message =
      said !== null
        ? sayError(said, lang)
        : lang === 'ko'
          ? '문제가 생김: 자세한 내용은 jukecord 로그에 있음'
          : 'Something went wrong: the reason is in the log';
    // The database's trouble is said by the pool and /readyz already, as the API leaves it out of its log.
    if (said === null)
      this.options.log.warn('a command failed', {
        command: interaction.isButton() ? interaction.customId : interaction.commandName,
        error,
      });
    try {
      if (interaction.deferred || interaction.replied) {
        if (interaction.isChatInputCommand()) await interaction.deleteReply().catch(() => {});
        await interaction.followUp({ embeds: [problem(message)], flags: MessageFlags.Ephemeral });
      } else {
        await interaction.reply({ embeds: [problem(message)], flags: MessageFlags.Ephemeral });
      }
    } catch {
      // The interaction expired (15 min) or the channel is gone; nothing left to tell.
    }
  }
}

// How a vote to skip a server's current track stands, for a card's Skip button, while one is under way (null
// otherwise). The same for everyone who sees the card: a card in the channel is everyone's.
async function openVotes(actions: Actions, guildId: string): Promise<{ votes: number; needed: number } | null> {
  const view = await actions.skipVotes({ guildId, userId: null, mayControl: false, mayManage: false });
  return view.on && view.votes > 0 ? { votes: view.votes, needed: view.needed } : null;
}

// Discord does not say a person's time zone. Korean users are almost all in Korea (UTC+9); everyone else gets the
// time zone of the machine jukecord runs on (TZ), which is the community's more often than UTC is.
function offsetOf(locale: string): number {
  return locale.toLowerCase().startsWith('ko') ? 540 : -new Date().getTimezoneOffset();
}

// A card answered to a command or a key, kept current. Discord lets an interaction's own answer be edited for fifteen
// minutes, whatever the channel allows the bot; after that the bot edits it as a message of its own, which needs it
// to see the channel (a card it cannot edit is let go, see keeper.ts).
function keptCard(
  answer: (payload: CardPayload) => Promise<unknown>,
  message: { edit?: (payload: never) => Promise<unknown> } | null | undefined,
  lang: Lang,
): KeptCard {
  const until = steadyNow() + 14 * 60_000;
  return {
    lang,
    edit: (payload) => {
      if (steadyNow() < until || !message?.edit) return answer(payload);
      return message.edit(payload as never);
    },
  };
}

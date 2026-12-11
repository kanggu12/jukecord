/**
 * Sound in a Discord voice channel: the player's output for one server, and joining and leaving channels.
 *
 * The cached file is Opus in Ogg, which is what Discord carries, so it is sent as it is (no encoder in the image).
 * Starting in the middle of a track (after a seek, or when the bot joins mid-song) goes through an ffmpeg process
 * that cuts from that place. Voice is end-to-end encrypted (DAVE); @discordjs/voice does that with the davey library.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import type { Readable } from 'node:stream';
import {
  type AudioPlayer,
  AudioPlayerStatus,
  type AudioResource,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  NoSubscriberBehavior,
  StreamType,
  type VoiceConnection,
  VoiceConnectionStatus,
} from '@discordjs/voice';
import {
  ChannelType,
  type Client,
  type GuildMember,
  PermissionFlagsBits,
  type PermissionsBitField,
  type Role,
} from 'discord.js';
import type { VoiceChannelInfo, VoiceControl } from '../app/actions.ts';
import { ActionError } from '../app/errors.ts';
import type { Bus } from '../core/bus.ts';
import { type Clock, systemClock, type TimerHandle } from '../core/clock.ts';
import { Countdowns } from '../core/countdowns.ts';
import { throwFromTimer, timerFailure } from '../core/lanes.ts';
import type { PlayerOutput, PreparedMedia } from '../core/player.ts';
import type { Players } from '../core/players.ts';
import { isPlain, PLAIN_SOUND, type Sound } from '../core/sound.ts';
import type { Logger } from '../log.ts';
import type { Ffmpeg } from '../media/ffmpeg.ts';
import { childEnv, meterChild } from '../media/process.ts';
import type { Outage } from '../store/outage.ts';

// Below this offset the file is played from its start: the 3 s fade-in at the top covers the difference.
const FROM_START_MS = 50;

// Changes of a voice channel's sound closer together than this are merged into the last one: each starts ffmpeg again
// (a volume dragged from the command line or the API sends a few), and the first is heard at once.
const SOUND_COOLDOWN_MS = 400;

/** The session a resource was started for, carried in its metadata so its end can be matched to the player's. */
interface Meta {
  readonly session: number;
}

/** What VoiceOutput needs from @discordjs/voice; tests pass fakes. */
export interface VoiceParts {
  createPlayer(): AudioPlayer;
  createResource(stream: Readable, session: number): AudioResource<Meta>;
}

const realParts: VoiceParts = {
  // Play on with no subscriber: during a reconnect the stream keeps time with the browsers instead of falling behind.
  createPlayer: () => createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } }),
  createResource: (stream, session) =>
    createAudioResource(stream, { inputType: StreamType.OggOpus, metadata: { session } }),
};

/** The player's output in one server's voice channel. */
export class VoiceOutput implements PlayerOutput {
  readonly name = 'voice';
  readonly audio: AudioPlayer;
  private readonly ffmpeg: Ffmpeg;
  private readonly parts: VoiceParts;
  // The session being played; -1 after stop, so the "idle" that stopping causes is not taken for the end of a track.
  private session = -1;
  // What feeds the current resource, closed when it is replaced.
  private stream: Readable | null = null;
  private process: ChildProcess | null = null;
  private readonly log: Logger;
  // Whether the player wants this output paused. @discordjs/voice ignores a pause while a new stream is still
  // buffering (its first tens of milliseconds); the wish is kept and applied once it plays.
  private wantPaused = false;
  // The server's sound (volume and preset), read from its settings at each start of a stream, and the sound of the
  // stream started last (null while none plays), so a change can tell whether the stream has it already.
  private readonly sound: () => Sound | Promise<Sound>;
  private streaming: Sound | null = null;
  // Whether the sound of the stream being started is still being read (see soundPending).
  private reading = false;

  constructor(options: {
    ffmpeg: Ffmpeg;
    onEnded: (session: number) => void;
    log: Logger;
    parts?: VoiceParts;
    sound?: () => Sound | Promise<Sound>;
  }) {
    this.ffmpeg = options.ffmpeg;
    this.log = options.log;
    this.parts = options.parts ?? realParts;
    // Without one (tests that do not care), the cached file as it is.
    this.sound = options.sound ?? (() => PLAIN_SOUND);
    this.audio = this.parts.createPlayer();
    this.audio.on('stateChange', (before, after) => {
      // A pause asked for while the stream was buffering takes effect now that it plays.
      if (after.status === AudioPlayerStatus.Playing && this.wantPaused) this.audio.pause(true);
      // The end of a track: a resource was playing and now nothing is.
      if (after.status !== AudioPlayerStatus.Idle || before.status === AudioPlayerStatus.Idle) return;
      const resource = before.resource as AudioResource<Meta>;
      const ended = resource.metadata.session;
      // How much sound actually went out, which is the one way to see voice working with nobody in the channel.
      options.log.debug('voice stream ended', { session: ended, sentMs: resource.playbackDuration });
      if (ended !== this.session) return;
      this.session = -1;
      options.onEnded(ended);
    });
    // A broken stream ends the resource (the player goes idle, which counts as the end); say why in the log.
    this.audio.on('error', (error) => options.log.warn('voice playback failed', { error }));
  }

  start(media: PreparedMedia, offsetMs: number, session: number): void {
    this.release();
    this.session = session;
    // A start plays; a pause that follows sets the wish again (and is applied once the stream plays, see the player's
    // state changes above).
    this.wantPaused = false;
    const sound = this.sound();
    // Known at once: the stream starts now.
    if (!(sound instanceof Promise)) {
      this.reading = false;
      this.play(media, offsetMs, session, sound);
      return;
    }
    // Read from the server's settings, which answers a moment later: the stream starts then, unless a stop or another
    // start came meanwhile (the session says which start is the current one). A sound that cannot be read is the plain
    // one: the music goes on, said in the log.
    this.reading = true;
    void sound
      .catch((error: unknown) => {
        this.log.warn('could not read the voice sound; playing the track as it is', { error });
        return PLAIN_SOUND;
      })
      .then((read) => {
        if (this.session !== session) return;
        this.reading = false;
        this.play(media, offsetMs, session, read);
      });
  }

  /**
   * Whether a stream is starting and its sound is still being read: it may have been read before a change of the
   * sound, so a change now starts the stream again (see VoiceManager.soundChanged).
   */
  soundPending(): boolean {
    return this.reading;
  }

  // Starts the stream of a start (see start) with the server's sound.
  private play(media: PreparedMedia, offsetMs: number, session: number, sound: Sound): void {
    this.streaming = sound;
    const fromStart = offsetMs < FROM_START_MS;
    if (fromStart && isPlain(sound)) {
      // The plain sound from the top: the cached file as it is, which is what Discord carries.
      this.stream = fs.createReadStream(media.file);
    } else {
      // ffmpeg writes Ogg Opus to its stdout: cut from the offset (a seek), or with the server's sound applied, which it
      // decodes, filters and encodes again (see DECISIONS.md, the voice's sound).
      const args = isPlain(sound)
        ? this.ffmpeg.seekArgs(media.file, offsetMs)
        : this.ffmpeg.soundArgs(media.file, fromStart ? 0 : offsetMs, sound, !fromStart);
      const child = spawn(this.ffmpeg.program, args, {
        stdio: ['ignore', 'pipe', 'ignore'],
        // Not the bot's environment: its token stays in this process.
        env: childEnv(),
      });
      // Counted with ffmpeg's other runs: it ends well with the track, or is stopped by a skip or a seek.
      meterChild(child, this.ffmpeg.meter('voice'));
      this.process = child;
      this.stream = child.stdout;
      // ffmpeg that cannot start at all (missing, or no memory or processes left) must not take the process down:
      // the stream ends, which the player sees as an output that stopped early.
      child.on('error', (error) => {
        this.log.warn('the voice stream could not start ffmpeg', { error });
        child.stdout?.destroy();
      });
    }
    // A file that vanished or an ffmpeg that failed must not take the process down: an unhandled stream error
    // would. The resource then ends early and the player moves on.
    this.stream.on('error', (error) => this.log.warn('the voice stream failed', { error }));
    this.audio.play(this.parts.createResource(this.stream, session));
  }

  pause(): void {
    this.wantPaused = true;
    // Silence frames while paused keep Discord's jitter buffer from glitching when the sound comes back.
    this.audio.pause(true);
  }

  resume(): void {
    this.wantPaused = false;
    this.audio.unpause();
  }

  stop(): void {
    this.session = -1;
    this.streaming = null;
    // A start whose sound is being read will not start now (its session is over).
    this.reading = false;
    this.audio.stop(true);
    this.release();
  }

  /** The sound of the stream started last, or null when none was started since the last stop. */
  streamSound(): Sound | null {
    return this.streaming;
  }

  // Closes what fed the previous resource: the file handle or the ffmpeg process.
  private release(): void {
    // Only a process that started has an ID to kill. One that could not start (no such program, no processes left)
    // still has a handle until its error is told, a moment later, and killing that handle ended jukecord's own process
    // (Node 24, a stream replaced at once: tests/unit/voice.test.ts).
    if (this.process?.pid !== undefined) this.process.kill('SIGKILL');
    this.process = null;
    this.stream?.destroy();
    this.stream = null;
  }
}

// One server's voice connection with its output.
interface Joined {
  readonly connection: VoiceConnection;
  readonly output: VoiceOutput;
  readonly channelId: string;
  readonly name: string;
}

/** Joining and leaving voice channels, one connection per server. */
export class VoiceManager implements VoiceControl {
  // The Discord client the bot logs in with now, asked each time: the bot makes a new one after a login that failed
  // (bot.ts). A test gives a fixed one.
  private readonly clientOf: () => Client;
  private readonly players: Players;
  private readonly ffmpeg: Ffmpeg;
  private readonly log: Logger;
  private readonly joined = new Map<string, Joined>();
  // Joins in progress, per server (see join).
  private readonly joining = new Map<string, Promise<{ channelId: string; name: string }>>();
  // How long the bot stays alone in a channel (changed while it runs by JUKECORD_VOICE_IDLE), and the countdowns
  // running per server.
  private idleMs: number;
  private readonly idle: Countdowns;
  // Where joining and leaving are announced (the panel shows the channel); absent in tests that do not care.
  private readonly bus: Bus | null;
  // Whether a server asked the bot to stay in voice when everyone has left (its stay setting, read from its settings).
  private readonly stays: (guildId: string) => boolean | Promise<boolean>;
  // A server's voice sound (volume and preset), and the clock its changes are spaced on, with when each server's last
  // change was applied and the one waiting for its turn (see soundChanged).
  private readonly sound: (guildId: string) => Sound | Promise<Sound>;
  private readonly clock: Clock;
  private readonly soundAt = new Map<string, number>();
  private readonly soundTimers = new Map<string, TimerHandle>();
  // The database not answering while a change of sound reads it: waited out (store/outage.ts).
  private readonly outage: Outage | undefined;

  constructor(options: {
    client: Client | (() => Client);
    players: Players;
    ffmpeg: Ffmpeg;
    log: Logger;
    idleMs: number;
    clock?: Clock;
    bus?: Bus;
    stays?: (guildId: string) => boolean | Promise<boolean>;
    sound?: (guildId: string) => Sound | Promise<Sound>;
    outage?: Outage;
  }) {
    this.bus = options.bus ?? null;
    this.outage = options.outage;
    // Without the setting (tests that do not care), the host's time alone decides for every server.
    this.stays = options.stays ?? (() => false);
    // Without it, every server's voice gets the cached file as it is.
    this.sound = options.sound ?? (() => PLAIN_SOUND);
    this.clock = options.clock ?? systemClock;
    const given = options.client;
    this.clientOf = typeof given === 'function' ? given : () => given;
    this.players = options.players;
    this.ffmpeg = options.ffmpeg;
    this.log = options.log;
    this.idleMs = options.idleMs;
    this.idle = new Countdowns(options.clock ?? systemClock, options.idleMs, (guildId) => {
      this.log.info('left voice: nobody was in the channel', {
        guild: guildId,
        channel: this.joined.get(guildId)?.name,
      });
      // A failure of leaving is the countdown's, as it was when this ran in its timer.
      this.drop(guildId).catch(throwFromTimer);
    });
  }

  // The client of the login under way (see clientOf).
  private get client(): Client {
    return this.clientOf();
  }

  /**
   * How long the bot stays alone in a channel from now on: a countdown running starts again with the new time; 0 stops
   * every countdown (the bot stays), and the next voice change starts them again once it is not 0.
   */
  setIdleMs(ms: number): void {
    this.idleMs = ms;
    this.idle.setMs(ms);
    if (ms === 0) this.idle.disarmAll();
    else this.idle.rearm();
  }

  /**
   * Called on every voice change in a server. When nobody but bots is left in the bot's channel, the bot leaves after
   * the idle time (JUKECORD_VOICE_IDLE); someone coming back cancels that. The music goes on for the browsers either
   * way: leaving voice only stops sending sound nobody is there to hear. Settles once the countdown is decided (the
   * server's stay setting is read for it).
   */
  async voiceStateChanged(guildId: string): Promise<void> {
    let joined = this.joined.get(guildId);
    if (!joined) return;
    // Who is in the bot's channel may have changed: an open vote to skip counts again (a moment later, see votes.ts).
    this.bus?.emit('people', { guildId });
    // A moderator moved the bot to another channel: follow it, so the panel and the countdown use the right one. Moved
    // onto a stage, it would sit there silent: it leaves instead.
    const now = this.client.guilds.cache.get(guildId)?.members.me?.voice.channel;
    if (now && now.id !== joined.channelId && now.type !== ChannelType.GuildVoice) {
      this.log.info('left a stage the bot was moved to', { guild: guildId });
      await this.drop(guildId);
      return;
    }
    if (now && now.id !== joined.channelId) {
      joined = { ...joined, channelId: now.id, name: now.name };
      this.joined.set(guildId, joined);
      this.bus?.emit('voice', { guildId, channel: { channelId: now.id, name: now.name } });
    }
    if (this.idleMs === 0) return;
    // A server that asked the bot to stay keeps it in its channel, whoever is there: no countdown runs.
    const stays = await this.stays(guildId);
    // Left (or moved) while the setting was read: the countdown is for the channel it is in now, if any.
    const still = this.joined.get(guildId);
    if (!still) return;
    if (stays) {
      this.idle.disarm(guildId);
      return;
    }
    const channel = this.client.guilds.cache.get(guildId)?.channels.cache.get(still.channelId);
    const people = channel?.isVoiceBased() ? channel.members.filter((member) => !member.user.bot).size : 0;
    if (people > 0) this.idle.disarm(guildId);
    else this.idle.arm(guildId);
  }

  /** The stay setting of a server changed: whether the bot counts down to leaving is decided again, at once. */
  stayChanged(guildId: string): Promise<void> {
    return this.voiceStateChanged(guildId);
  }

  /**
   * A server's voice volume or preset changed: its voice stream starts again where the track is, with the new sound
   * (the player keeps the place, see Player.restartOutputs). The first change is heard at once; changes that follow
   * within SOUND_COOLDOWN_MS are merged into the last one, heard when the cooldown ends.
   */
  async soundChanged(guildId: string): Promise<void> {
    // Not in voice, or the stream has this sound already: the next stream starts with it by itself.
    if (!(await this.stale(guildId))) return;
    const wait = (this.soundAt.get(guildId) ?? Number.NEGATIVE_INFINITY) + SOUND_COOLDOWN_MS - this.clock.now();
    // A wait longer than the cooldown is a clock set back meanwhile: not a reason to keep the old sound.
    if (wait <= 0 || wait > SOUND_COOLDOWN_MS) {
      this.soundAt.set(guildId, this.clock.now());
      await this.players.get(guildId).restartOutputs();
      return;
    }
    // A change waits already: it reads the sound when it runs, which is this newest one.
    if (this.soundTimers.has(guildId)) return;
    this.soundTimers.set(
      guildId,
      this.clock.setTimeout(() => {
        this.soundTimers.delete(guildId);
        this.soundLater(guildId);
      }, wait),
    );
  }

  // The change of sound that waited for the cooldown (see soundChanged): read and started again now. A database that
  // does not answer while the sound is read is waited out, and this runs again once it answers; any other failure is
  // the timer's, as it was when this ran in it.
  private soundLater(guildId: string): void {
    void (async () => {
      // A stream started meanwhile (the next track, a resume) has the newest sound already: nothing to start again.
      if (!(await this.stale(guildId))) return;
      this.soundAt.set(guildId, this.clock.now());
      await this.players.get(guildId).restartOutputs();
    })().catch(timerFailure(this.outage, `voice ${guildId}`, () => this.soundLater(guildId)));
  }

  // Whether the bot is in a server's voice with a stream whose sound is not the server's sound now (or may not be: one
  // starting with its sound still being read, which may have been read before the change).
  private async stale(guildId: string): Promise<boolean> {
    const output = this.joined.get(guildId)?.output;
    if (output?.soundPending()) return true;
    const streaming = output?.streamSound() ?? null;
    if (streaming === null) return false;
    const now = await this.sound(guildId);
    return streaming.volume !== now.volume || streaming.preset !== now.preset;
  }

  channel(guildId: string): { channelId: string; name: string } | null {
    const joined = this.joined.get(guildId);
    return joined ? { channelId: joined.channelId, name: joined.name } : null;
  }

  /** How many voice connections are in each state (for the metrics). */
  states(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const { connection } of this.joined.values()) {
      const state = connection.state.status;
      counts.set(state, (counts.get(state) ?? 0) + 1);
    }
    return counts;
  }

  /** The people (not bots) in the bot's voice channel of a server, by their Discord IDs; none when it is in none. */
  people(guildId: string): string[] {
    const joined = this.joined.get(guildId);
    if (!joined) return [];
    const channel = this.client.guilds.cache.get(guildId)?.channels.cache.get(joined.channelId);
    if (!channel?.isVoiceBased()) return [];
    return [...channel.members.filter((member) => !member.user.bot).keys()];
  }

  channels(guildId: string, viewer: { userId: string | null; all: boolean }): VoiceChannelInfo[] {
    const guild = this.client.guilds.cache.get(guildId);
    const me = guild?.members.me;
    if (!guild || !me) return [];
    // Whose eyes the list is for: a member (from the cache Access fills), else everybody in the server.
    const member = viewer.userId ? guild.members.cache.get(viewer.userId) : undefined;
    const sees = (channel: { permissionsFor(target: GuildMember | Role): Readonly<PermissionsBitField> | null }) =>
      viewer.all ||
      Boolean(channel.permissionsFor(member ?? guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel));
    return (
      [...guild.channels.cache.values()]
        // Voice channels the bot may enter and speak in; the others would only fail on join. Stage channels are left
        // out: the bot would join them as a listener, silent.
        .filter((channel) => channel.type === ChannelType.GuildVoice)
        .filter((channel) => channel.permissionsFor(me)?.has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak]))
        // A private channel is not shown to people who cannot see it in Discord.
        .filter((channel) => sees(channel))
        // Discord's own order: by position, then by ID for channels at the same position.
        .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
        .map((channel) => ({
          id: channel.id,
          name: channel.name,
          people: channel.members.filter((member) => !member.user.bot).size,
        }))
    );
  }

  async join(
    guildId: string,
    channelId: string | null,
    userId: string | null,
  ): Promise<{ channelId: string; name: string }> {
    // One join at a time per server: two quick /play commands would otherwise both connect and leave an extra
    // output attached to the player. A second join waits for the first and then sees where the bot already is.
    const before = this.joining.get(guildId) ?? Promise.resolve();
    const run = before.catch(() => {}).then(() => this.joinNow(guildId, channelId, userId));
    this.joining.set(guildId, run);
    try {
      return await run;
    } finally {
      if (this.joining.get(guildId) === run) this.joining.delete(guildId);
    }
  }

  // The join itself (see join for the one-at-a-time rule).
  private async joinNow(
    guildId: string,
    channelId: string | null,
    userId: string | null,
  ): Promise<{ channelId: string; name: string }> {
    const guild = this.client.guilds.cache.get(guildId);
    if (!guild) throw new ActionError('not-found', 'the bot is not in that server');
    // No channel named: the one the person is in.
    const target = channelId ?? (userId ? (guild.voiceStates.cache.get(userId)?.channelId ?? null) : null);
    if (!target) throw new ActionError('invalid', 'join a voice channel first, or name one');
    const channel = guild.channels.cache.get(target);
    if (!channel?.isVoiceBased()) throw new ActionError('invalid', 'that is not a voice channel');
    // A stage would take the bot as a listener: it would be there and play nothing.
    if (channel.type !== ChannelType.GuildVoice) throw new ActionError('invalid', 'the bot does not play on stages');
    // A named channel: the person must be able to go there themselves, or the bot would carry music into a channel
    // they cannot see. (Their own channel needs no check: they are in it.)
    if (channelId && userId) {
      const member = guild.members.cache.get(userId) ?? (await guild.members.fetch(userId).catch(() => null));
      if (
        !member ||
        !channel.permissionsFor(member)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])
      ) {
        throw new ActionError('forbidden', 'you cannot join that channel yourself');
      }
    }
    // Missing permissions fail silently in Discord (the bot appears and says nothing); say it plainly instead.
    const me = guild.members.me;
    const allowed = me ? channel.permissionsFor(me) : null;
    if (!me || !allowed?.has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
      throw new ActionError('forbidden', `the bot may not connect or speak in ${channel.name}`);
    }
    // In that channel already: nothing to do (before the limit, which would count the bot as one more).
    const current = this.joined.get(guildId);
    if (current?.channelId === target) return { channelId: target, name: channel.name };
    // A channel at its member limit takes nobody more (the bot only with Move Members): said at once, where trying
    // ended after twenty seconds in "could not connect in time".
    if (this.isFull(channel, me.id, allowed)) {
      throw new ActionError('conflict', `the voice channel ${channel.name} is full`);
    }
    if (current) await this.drop(guildId);
    const connection = joinVoiceChannel({
      channelId: target,
      guildId,
      adapterCreator: guild.voiceAdapterCreator,
      // Deafened: the bot never listens, and showing that is honest to the people in the channel.
      selfDeaf: true,
    });
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    } catch {
      connection.destroy();
      throw new ActionError('unavailable', 'could not connect to the voice channel in time');
    }
    const output: VoiceOutput = new VoiceOutput({
      ffmpeg: this.ffmpeg,
      log: this.log,
      // The output says which one it is: an early end restarts only that output (see Player.outputEnded), in a turn
      // of the server's own.
      onEnded: (session) => void this.players.get(guildId).outputEnded(session, output),
      // The server's sound as it is at each start of a stream.
      sound: () => this.sound(guildId),
    });
    connection.subscribe(output.audio);
    // The connection's own account of its states (signalling, the DAVE handshake, reconnects), for debugging.
    connection.on('stateChange', (before, after) =>
      this.log.debug('voice connection state', { guild: guildId, from: before.status, to: after.status }),
    );
    // Discord moves voice servers now and then: a disconnect that turns into a reconnect within 5 s is kept.
    connection.on(VoiceConnectionStatus.Disconnected, () => {
      Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
      ]).catch(() => {
        // Only if this connection is still the one in use: a join elsewhere meanwhile replaced it.
        if (this.joined.get(guildId)?.connection !== connection) return;
        this.log.info('left voice after a disconnect that did not recover', { guild: guildId });
        return this.drop(guildId);
      });
    });
    connection.on(VoiceConnectionStatus.Destroyed, () => {
      // Destroyed from outside (kicked, channel deleted): the player carries on for the browsers. A failure of
      // letting the output go is an event's, as it was when this ran in the event.
      if (this.joined.get(guildId)?.connection === connection) this.forget(guildId).catch(throwFromTimer);
    });
    this.joined.set(guildId, { connection, output, channelId: target, name: channel.name });
    await this.players.get(guildId).attach(output);
    this.log.info('joined voice', { guild: guildId, channel: channel.name });
    this.bus?.emit('voice', { guildId, channel: { channelId: target, name: channel.name } });
    // Joined a channel that is already empty (the person left meanwhile): the countdown starts now.
    await this.voiceStateChanged(guildId);
    return { channelId: target, name: channel.name };
  }

  // Whether a channel is at its member limit for the bot: as many others in it as the limit allows, and the bot
  // without Move Members, which Discord lets past the limit. The bot itself is not counted: discord.js's `full` does
  // count it, and refused the channel the bot was in (a /join there, or coming back while Discord still listed the
  // crashed session in it).
  private isFull(
    channel: {
      readonly userLimit?: number;
      readonly members: { filter(test: (member: { readonly id: string }) => boolean): { readonly size: number } };
    },
    botId: string,
    allowed: Readonly<PermissionsBitField>,
  ): boolean {
    // No limit (0), or a bot Discord lets past it.
    const limit = channel.userLimit ?? 0;
    if (limit === 0 || allowed.has(PermissionFlagsBits.MoveMembers)) return false;
    return channel.members.filter((member) => member.id !== botId).size >= limit;
  }

  async leave(guildId: string): Promise<boolean> {
    if (!this.joined.has(guildId)) return false;
    await this.drop(guildId);
    return true;
  }

  /**
   * Leaves every channel (shutting down). Handing over (`handOver`: a core that lost its lease, another jukecord acting
   * now) closes every connection without telling Discord the bot left: the jukecord that acts now shares the bot, and
   * may be in those channels with it already, which a word of leaving would pull it out of.
   */
  async leaveAll(options: { readonly handOver?: boolean } = {}): Promise<void> {
    for (const guildId of [...this.joined.keys()]) await this.drop(guildId, options.handOver === true);
  }

  // Detaches the output and closes the connection: telling Discord the bot left, unless it hands over (see leaveAll).
  private async drop(guildId: string, handOver = false): Promise<void> {
    const joined = await this.forget(guildId);
    if (joined && joined.connection.state.status !== VoiceConnectionStatus.Destroyed)
      joined.connection.destroy(!handOver);
  }

  // Detaches the output and forgets the connection, without closing it. The connection is forgotten at once (a join
  // asked meanwhile finds the bot out of voice); the output leaves the player in the server's turn.
  private async forget(guildId: string): Promise<Joined | undefined> {
    const joined = this.joined.get(guildId);
    if (!joined) return undefined;
    this.joined.delete(guildId);
    this.idle.disarm(guildId);
    // A change of sound waiting for its turn has no stream left to change.
    const waiting = this.soundTimers.get(guildId);
    if (waiting !== undefined) this.clock.clearTimeout(waiting);
    this.soundTimers.delete(guildId);
    this.soundAt.delete(guildId);
    await this.players.get(guildId).detach(joined.output);
    this.bus?.emit('voice', { guildId, channel: null });
    // Nobody listens in voice any more: an open vote to skip counts the browsers alone.
    this.bus?.emit('people', { guildId });
    return joined;
  }
}

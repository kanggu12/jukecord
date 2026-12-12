/**
 * Keeping a Mac awake while music plays.
 *
 * A Mac left alone goes to sleep after a few minutes, jukecord with it: the bot fell silent in the middle of a track
 * and left the voice channel, and the browsers lost their music. An app that plays through the Mac's own speakers
 * keeps it awake by playing; jukecord's sound goes to Discord and to browsers, which macOS does not count. So while any
 * server plays, jukecord says it the way macOS has for a program, its `caffeinate`: the Mac does not sleep for being
 * left alone (the display still does, and closing a laptop's lid or choosing Sleep still puts it to sleep). With
 * nothing playing the Mac sleeps as it always did.
 *
 * Only on macOS itself: in a container, and on Linux and Windows, nothing here runs.
 */
import { spawn } from 'node:child_process';
import type { Bus } from '../core/bus.ts';
import type { PlayerSnapshot } from '../core/player.ts';
import type { Logger } from '../log.ts';
import { childEnv } from '../media/process.ts';

// Where macOS keeps it: named whole, so nothing else of that name on the PATH is run.
const CAFFEINATE = '/usr/bin/caffeinate';

/** Ends what keeps the machine awake. */
export type LetSleep = () => void;

export interface AwakeOptions {
  readonly bus: Bus;
  readonly log: Logger;
  /** The system this runs on (tests name another). */
  readonly platform?: NodeJS.Platform;
  /** Starts keeping the machine awake (tests count instead). */
  readonly hold?: (log: Logger) => LetSleep;
}

export class Awake {
  private readonly options: AwakeOptions;
  private readonly hold: (log: Logger) => LetSleep;
  // The servers that play now, or are getting a track ready: between two tracks the Mac stays awake too.
  private readonly playing = new Set<string>();
  // What ends the hold while there is one.
  private release: LetSleep | null = null;

  constructor(options: AwakeOptions) {
    this.options = options;
    this.hold = options.hold ?? caffeinate;
  }

  /** Starts following the players (nothing at all anywhere but on macOS). */
  start(): void {
    if ((this.options.platform ?? process.platform) !== 'darwin') return;
    this.options.bus.on('player', this.heard);
  }

  /** Stops following them, and lets the Mac sleep. */
  stop(): void {
    this.options.bus.off('player', this.heard);
    this.playing.clear();
    this.settle();
  }

  // A player changed: its server plays, or no longer does.
  private readonly heard = (snapshot: PlayerSnapshot): void => {
    if (snapshot.status === 'playing' || snapshot.status === 'loading') this.playing.add(snapshot.guildId);
    else this.playing.delete(snapshot.guildId);
    this.settle();
  };

  // One hold for every server that plays, started with the first and ended with the last.
  private settle(): void {
    if (this.playing.size > 0) {
      this.release ??= this.hold(this.options.log);
      return;
    }
    this.release?.();
    this.release = null;
  }
}

// macOS's own program for it. -i: no sleep for being left alone; -w: until this process ends, so a jukecord that was
// killed leaves nothing behind that keeps the Mac awake.
function caffeinate(log: Logger): LetSleep {
  // Without jukecord's settings in its environment, as every program it starts.
  const child = spawn(CAFFEINATE, ['-i', '-w', String(process.pid)], { stdio: 'ignore', env: childEnv() });
  // Not there, or not allowed to run: the music plays all the same, until the Mac sleeps.
  child.on('error', (error) => log.debug('the Mac may sleep while music plays', { error: error.message }));
  // It never keeps a stopping jukecord waiting.
  child.unref();
  return () => void child.kill();
}

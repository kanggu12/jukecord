/**
 * jukecord started by the programs' launcher (src/launcher.ts), which gives it a channel of its own: the channel
 * closes when the launcher ends, and a launcher that ends without handing a signal on (killed with SIGKILL, or by the
 * out-of-memory killer) would leave jukecord running alone, holding its port and its data folder, where `./jukecord
 * down` and the next start found it in their way. jukecord then stops as on SIGTERM. Without a channel (jukecord run by
 * hand, in a container, by a service manager, by the Windows launcher) nothing changes.
 *
 * Watched from the start, before jukecord can stop: a launcher killed while jukecord starts is remembered, and
 * jukecord stops once it can (gone() is called as soon as onGone() gives it).
 */
export interface LauncherWatch {
  /** What to do when the launcher is gone; called at once when it is gone already. */
  onGone(gone: () => void): void;
}

/** The part of a process this needs: its channel to the process that started it, and that channel's events. */
interface Channelled {
  readonly channel?: { unref?: () => void } | undefined;
  once(event: 'disconnect', listener: () => void): unknown;
}

export function watchLauncher(proc: Channelled = process): LauncherWatch {
  // Whether the channel has closed, and what to do then (null until jukecord can stop).
  let gone = false;
  let then: (() => void) | null = null;
  if (proc.channel) {
    // The channel alone must not keep jukecord running: it ends when its work does, as without one.
    proc.channel.unref?.();
    proc.once('disconnect', () => {
      gone = true;
      then?.();
    });
  }
  return {
    onGone(stop) {
      then = stop;
      if (gone) stop();
    },
  };
}

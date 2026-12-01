/**
 * Whether this process may still act: write what only the jukecord that plays writes (each player's state, the queues,
 * the history) and run what changes them (the players' turns, the core's commands).
 *
 * One process acts for as long as it runs. A split's core acts while it is sure of its lease on the bus (bus/beat.ts):
 * once it has gone without renewing it for longer than it may, another core may have taken the lease and restored the
 * players from the database, and this one must write nothing more. A process frozen past its lease (a machine paused,
 * a long stop of the whole process) wakes up with its timers due and the answers it was waiting for arriving, in an
 * order nobody chose; whichever of them asks first finds the fence closed, before the heartbeat's own tick notices,
 * and nothing is written. A core that steps down closes it for good: it never acts again in this process.
 *
 * What finds the fence closed stops where it is: a turn of a player does nothing, and a write throws Halted, which the
 * work it was part of lets through as the stop it is (never as a failure to log or to answer).
 */

/** Thrown where a write would be made once this process may no longer act: the write is not made. */
export class Halted extends Error {
  override name = 'Halted';
  constructor() {
    super('this jukecord no longer acts on its database: another may have taken over');
  }
}

export class Fence {
  // What says whether this process may act now (a core's lease); always yes for one process.
  private readonly sure: () => boolean;
  // Closed once (a lease that went unrenewed, a stop that hands over): never open again.
  private closed = false;

  constructor(sure: () => boolean = () => true) {
    this.sure = sure;
  }

  /** Whether this process may act now; once it may not, it never may again. */
  get open(): boolean {
    if (!this.closed && !this.sure()) this.closed = true;
    return !this.closed;
  }

  /** Throws Halted unless this process may act: what was about to be written is not. */
  check(): void {
    if (!this.open) throw new Halted();
  }

  /** This process acts no more (another takes over): every write after this is refused. */
  close(): void {
    this.closed = true;
  }
}

/** Lets a Halted pass as the stop it is; any other failure goes on as it was (thrown again). */
export function unlessHalted(error: unknown): void {
  if (!(error instanceof Halted)) throw error;
}

/**
 * Whether this process may still act: write what only the jukecord that plays writes (each player's state, the queues,
 * the history) and run what changes them (the players' turns, the core's commands).
 *
 * One fence for every role. Whoever acts holds the database's acting hold (store/hold.ts), and may write only while it
 * is sure of it: its lock found on its own session of the server's within the last few seconds, by the steady clock.
 * A hold lost with its connection (the database restarting, the network cut), being taken again, or not found lately
 * (a process frozen past it, a connection gone silent) lets nothing be written until it is found again; meanwhile
 * another jukecord waiting to act may have taken the database, and one process went on writing beside it, each over the
 * other's state. What meets the fence then is told the database does not answer for now (Unsure, a ConnectionError):
 * a person is asked to try again in a moment, and the players' own work waits for it, as for a database that does not
 * answer (store/outage.ts), and goes on once the hold is sure again. Found taken by another, the hold stops the process.
 *
 * A split's core acts while it is sure of its lease on the bus too (bus/beat.ts): once it has gone without renewing it
 * for longer than it may, another core may have taken the lease and restored the players from the database, and this
 * one must write nothing more, ever. A process frozen past its lease (a machine paused, a long stop of the whole
 * process) wakes up with its timers due and the answers it was waiting for arriving, in an order nobody chose;
 * whichever of them asks first finds the fence closed, before the heartbeat's own tick notices, and nothing is written.
 * A core that steps down, and any process that stops handing over to another, closes it for good.
 *
 * What finds the fence closed for good stops where it is: a turn of a player does nothing, and a write throws Halted,
 * which the work it was part of lets through as the stop it is (never as a failure to log or to answer).
 */
import { ConnectionError } from '../store/network.ts';

/** Thrown where a write would be made once this process may no longer act: the write is not made. */
export class Halted extends Error {
  override name = 'Halted';
  constructor() {
    super('this jukecord no longer acts on its database: another may have taken over');
  }
}

/**
 * Thrown where a write would be made while this process is not sure of its hold on the database (see the module
 * comment): the write is not made, and is asked for again once the hold is sure, as once a database answers again.
 */
export class Unsure extends ConnectionError {
  override name = 'Unsure';
  constructor() {
    super(
      'this jukecord is not sure it still acts alone on its database (its hold there is being taken again); nothing is written until it is',
      true,
    );
  }
}

export class Fence {
  // Whether this process may act at all (a core's lease); always yes for one process. Once no, no for good.
  private readonly sure: () => boolean;
  // Whether its hold on the database is sure now (store/hold.ts): no for a moment, then yes again once it is found.
  private readonly held: () => boolean;
  // Closed once (a lease that went unrenewed, a stop that hands over): never open again.
  private closed = false;

  constructor(sure: () => boolean = () => true, held: () => boolean = () => true) {
    this.sure = sure;
    this.held = held;
  }

  /** Whether this process may act still; once it may not, it never may again (its players halt, see core/player.ts). */
  get open(): boolean {
    if (!this.closed && !this.sure()) this.closed = true;
    return !this.closed;
  }

  /** Whether this process may write now: it may act still, and its hold on the database is sure this moment. */
  get acting(): boolean {
    return this.open && this.held();
  }

  /**
   * Throws unless this process may write now: Halted once it may never again, Unsure while its hold is not sure. What
   * was about to be written is not.
   */
  check(): void {
    if (!this.open) throw new Halted();
    if (!this.held()) throw new Unsure();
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

/**
 * The database not answering, as the work a timer, an output's end or a fetch starts meets it: the move on at the end
 * of a track, a now-playing card drawn again, a vote counted again, a queue sent to the panels. Nobody waits for that
 * work to answer them, so its ConnectionError used to go out of the event loop (core/lanes.ts, throwFromTimer), and
 * jukecord stopped on "an error it did not expect", every server's music with it.
 *
 * Here the outage is said in the log once, however much work meets it; each piece of work says what it does again
 * once the database answers, and holds meanwhile in a state that is true (a player waits at the end of its track and
 * says why). Whether the database answers again is asked with one statement every few seconds (DATABASE_RETRY_MS, the
 * time a request is told to wait), from the first piece of work that met the outage to the first answer: then the
 * answer is said in the log, and every piece of work waiting goes on. Any other failure stays what it was, a bug,
 * thrown out of the event loop.
 */
import type { Clock, TimerHandle } from '../core/clock.ts';
import { Unsure } from '../core/fence.ts';
import { throwFromTimer } from '../core/lanes.ts';
import type { Logger } from '../log.ts';
import { ConnectionError, DATABASE_RETRY_MS } from './network.ts';

/** What the work started by a timer asks when it fails: whether that was the database, and what to do once it answers. */
export interface Outage {
  /**
   * Whether `error` is the database not answering (a ConnectionError). When it is, the outage is said (once until the
   * database answers again), and `again` runs once it does. One `who` waits once: a newer `again` of the same `who`
   * replaces the older, so work that fails several times meanwhile goes on once.
   */
  met(error: unknown, who: string, again: () => void): boolean;
}

export interface DatabaseOutageOptions {
  readonly log: Logger;
  /** Asks the database one statement: whether it answered (it must not throw, but a throw is a no). */
  readonly probe: () => Promise<boolean>;
  readonly clock: Clock;
  /** How long it waits after a probe before the next, while the database does not answer (DATABASE_RETRY_MS). */
  readonly everyMs?: number;
}

export class DatabaseOutage implements Outage {
  private readonly options: DatabaseOutageOptions;
  private readonly everyMs: number;
  // Since when (the steady clock) the database has not answered the work that met it, or null while it answers.
  private since: number | null = null;
  // The work waiting for it, by who waits.
  private readonly waiting = new Map<string, () => void>();
  // The next probe, or the probe under way: never two at once.
  private timer: TimerHandle | null = null;
  private probing = false;
  // Set by stop(): jukecord is stopping, and nothing waits for the database any more.
  private stopped = false;

  constructor(options: DatabaseOutageOptions) {
    this.options = options;
    this.everyMs = options.everyMs ?? DATABASE_RETRY_MS;
  }

  /** Whether the work that met the database lately found it not answering (until it answers a probe). */
  get down(): boolean {
    return this.since !== null;
  }

  met(error: unknown, who: string, again: () => void): boolean {
    if (!(error instanceof ConnectionError)) return false;
    if (this.since === null) {
      this.since = this.options.clock.steady();
      // Once for the whole outage: the reason (never the password), and what met it first. A hold on the database not
      // sure for the moment (core/fence.ts) is waited out the same way, said as what it is: the database may answer.
      this.options.log.warn(
        error instanceof Unsure
          ? 'this jukecord is not sure it still acts alone on the database; what writes to it waits, and goes on once it is'
          : 'the database does not answer; what needs it waits, and goes on once it answers',
        { reason: error.message, first: who },
      );
    }
    // Stopping: what failed is not done again (the stop saves what it can; the line above said why it could not).
    if (this.stopped) return true;
    this.waiting.set(who, again);
    this.schedule();
    return true;
  }

  /** jukecord is stopping: no more probes, and the work waiting is let go. */
  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.options.clock.clearTimeout(this.timer);
    this.timer = null;
    this.waiting.clear();
  }

  // The next probe, a while from now, unless one is set or under way.
  private schedule(): void {
    if (this.timer !== null || this.probing || this.stopped) return;
    this.timer = this.options.clock.setTimeout(() => {
      this.timer = null;
      void this.probe();
    }, this.everyMs);
  }

  // Asks the database; a probe that does not answer sets the next one, an answer lets every piece of work go on.
  private async probe(): Promise<void> {
    this.probing = true;
    let answered = false;
    try {
      answered = await this.options.probe();
    } catch {
      answered = false;
    } finally {
      this.probing = false;
    }
    if (this.stopped) return;
    if (!answered) {
      this.schedule();
      return;
    }
    const since = this.since;
    this.since = null;
    if (since !== null) {
      this.options.log.info('the database answers again; what waited for it goes on', {
        afterSeconds: Math.round((this.options.clock.steady() - since) / 1000),
      });
    }
    // Taken out first: work that meets the database again at once waits again, for the next answer.
    const waiting = [...this.waiting.values()];
    this.waiting.clear();
    // Each starts its own work (a turn of its server's, a card's timer), none waits for another; one that throws at
    // once is a bug, thrown out of the event loop, and the others still go on.
    for (const again of waiting) {
      try {
        again();
      } catch (error) {
        throwFromTimer(error);
      }
    }
  }
}

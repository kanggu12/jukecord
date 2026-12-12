/**
 * The audio element's place in the track beside the server's: whether the two have come apart, and how the element is
 * brought back. The listening bar (views/listen.ts) asks every two seconds and after every change. Kept apart from the
 * bar so that tests/unit/panel-playhead.test.ts can run it with an element of its own.
 *
 * Mostly that is the element's own clock and a seek. Not in Safari once WebAudio has the element (a sound preset is on,
 * sound.ts): what WebAudio is given there is not flushed by a seek or a pause, so what is heard after one is up to
 * three seconds behind, and the element's clock reads a third of a second behind what is heard (a whole second ahead in
 * the WebKit of Linux). Compared with the server's and sought again, it never came in line: the sound jumped back every
 * two seconds for as long as the preset was on. Measured there, what is heard is in time when the file is loaded
 * again, put at its place before it plays, and played from there. So in Safari with WebAudio:
 *
 * - the element is moved only like that, after a pause too;
 * - its clock is compared with its own a second into playing, never with the server's;
 * - the server's clock is compared with its own when the playing began, which a seek, a pause or a resume there breaks.
 */

/** How far this browser may drift from the server before it jumps back in line. */
export const DRIFT_MS = 300;

// How long after the sound starts the element's clock has taken its place beside it (Safari's takes half a second).
const SETTLE_MS = 1200;

// How long a move may take before it is made again (a load or a seek the browser never finished).
const MOVE_MS = 10_000;

// The longest a start is taken to need, and allowed for.
const SLOWEST_MS = 3000;

// How many times in a row a start that came late is made again, each time with that delay allowed for.
const TRIES = 3;

/** What of an audio element this needs (a test has its own). */
export interface AudioLike {
  /** Seconds into the track. */
  currentTime: number;
  readonly paused: boolean;
  pause(): void;
  load(): void;
  addEventListener(event: string, listener: () => void): void;
}

export interface PlayheadOptions {
  /** Where the server's player is now (milliseconds into the track) and whether it plays; null with no track. */
  readonly place: () => { readonly at: number; readonly playing: boolean } | null;
  /** Whether the element has to be loaded again to be moved: in Safari, once WebAudio has it. */
  readonly reload: () => boolean;
  /** Told when the bar should look again: the element is at its place, or turned out to have lost it. */
  readonly changed: () => void;
  /** The time, in milliseconds, for the tests. */
  readonly now?: () => number;
}

export class Playhead {
  private readonly audio: AudioLike;
  private readonly options: PlayheadOptions;
  private readonly now: () => number;
  // Being loaded again: 'file' until its length is known, then 'place' until it stands at its place.
  private step: 'file' | 'place' | null = null;
  private movedAt = 0;
  // Whether what is heard can no longer be trusted to be what the element says (played on from before a pause, handed
  // to WebAudio while it played, WebAudio held back and let go, a start that came late).
  private lost = false;
  // Whether it has sounded since it was put at its place: from then on a pause loses it.
  private sounded = false;
  // Where it was put (milliseconds into the track; false: a new file stands at its start, put nowhere yet), and how long
  // a start has been found to take.
  private at = 0;
  private put = false;
  private delay = 0;
  private tries = 0;
  // When the sound began, and the two lines to keep to from then on: each a place less the time it was read at, which
  // stays the same while both run at the same speed. The element's is read once its clock has settled.
  private began = 0;
  private serverLine = 0;
  private ownLine: number | null = null;

  constructor(audio: AudioLike, options: PlayheadOptions) {
    this.audio = audio;
    this.options = options;
    this.now = options.now ?? (() => performance.now());
    audio.addEventListener('loadedmetadata', () => this.loaded());
    audio.addEventListener('seeked', () => this.placed());
    audio.addEventListener('playing', () => this.playing());
    audio.addEventListener('waiting', () => this.waiting());
  }

  /** Another file was given to the element: it stands at the file's start, and nothing of the old one counts. */
  fresh(): void {
    this.step = null;
    this.lost = false;
    this.sounded = false;
    this.at = 0;
    this.put = false;
    this.tries = 0;
    this.ownLine = null;
  }

  /** What is heard may no longer be what the element says: it is moved at the next look (on its way, it is already). */
  lose(): void {
    if (this.step === null && this.options.reload()) this.lost = true;
  }

  /** Whether it is on its way to its place: nothing is to be asked of it until it is there. */
  moving(): boolean {
    // Never arrived: it is moved again at the next look.
    if (this.step !== null && this.now() - this.movedAt > MOVE_MS) {
      this.step = null;
      this.lost = true;
    }
    return this.step !== null;
  }

  /** Whether it is too far from `target` (milliseconds into the track), where the server is. */
  away(target: number): boolean {
    const own = this.audio.currentTime * 1000;
    if (!this.options.reload()) return Math.abs(own - target) > DRIFT_MS;
    if (this.lost) return true;
    // Not playing: where it was put is where it starts, unless it has sounded since.
    if (this.audio.paused) return this.sounded || Math.abs(own - target - this.ahead()) > DRIFT_MS;
    // Started, and not heard yet: the start is looked at when it comes (see playing).
    if (!this.sounded) return false;
    const now = this.now();
    if (Math.abs(target - now - this.serverLine) > DRIFT_MS) return true;
    if (this.ownLine !== null) return Math.abs(own - now - this.ownLine) > DRIFT_MS;
    if (now - this.began < SETTLE_MS) return false;
    this.ownLine = own - now;
    this.tries = 0;
    return false;
  }

  /** Brings it to `target` (milliseconds into the track): a seek, or the file loaded again at that place. */
  move(target: number): void {
    if (!this.options.reload()) {
      this.audio.currentTime = target / 1000;
      return;
    }
    this.movedAt = this.now();
    // Loaded just now and never played: there is nothing of it in WebAudio yet, and a seek is enough.
    const untouched = this.audio.paused && !this.sounded && !this.lost;
    this.lost = false;
    this.step = 'file';
    if (untouched) this.loaded();
    else {
      this.audio.pause();
      this.audio.load();
    }
  }

  // How far ahead of the server it is put, for the time its start takes: none while the server is paused.
  private ahead(): number {
    return this.options.place()?.playing ? this.delay : 0;
  }

  // The file is known: the element is put where the server will be by the time it sounds (where it is, while paused).
  private loaded(): void {
    if (this.step !== 'file') return;
    this.step = 'place';
    this.at = Math.max(0, (this.options.place()?.at ?? 0) + this.ahead());
    this.audio.currentTime = this.at / 1000;
  }

  // At its place: the bar plays it, if the server plays.
  private placed(): void {
    if (this.step !== 'place') return;
    this.step = null;
    this.put = true;
    this.sounded = false;
    this.ownLine = null;
    this.options.changed();
  }

  // It sounds. A start that came late (a slow network, a busy machine) is heard late for as long as it plays: made
  // again, with that delay allowed for, a few times at most.
  private playing(): void {
    if (this.step !== null || this.sounded || !this.options.reload()) return;
    this.sounded = true;
    const server = this.options.place();
    // Played for a moment by the press of Listen, over a paused server: moved once it is paused again (see away).
    if (!server?.playing) return;
    this.began = this.now();
    this.serverLine = server.at - this.began;
    this.ownLine = null;
    const late = server.at - this.at;
    if (Math.abs(late) <= DRIFT_MS || this.tries >= TRIES) return;
    this.tries += 1;
    // Not learned from a new file the press of Listen played from its start, nor from seconds away: that is a server
    // that moved meanwhile, not a slow start.
    if (this.put && Math.abs(late) <= SLOWEST_MS) this.delay = Math.min(Math.max(this.delay + late, 0), SLOWEST_MS);
    this.lost = true;
    this.options.changed();
  }

  // It ran dry before its clock had settled: where it goes on from is not known, so it is moved. Later, its own clock
  // shows it.
  private waiting(): void {
    if (this.step === null && this.sounded && this.ownLine === null && !this.audio.paused && this.tries < TRIES) {
      this.tries += 1;
      this.lose();
    }
  }
}

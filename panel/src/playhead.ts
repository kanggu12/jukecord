/**
 * The audio element's place in the track beside the server's: whether the two have come apart, and how the element is
 * brought back. The listening bar (views/listen.ts) asks every two seconds and after every change. Kept apart from the
 * bar so that tests/unit/panel-playhead.test.ts can run it with an element of its own.
 *
 * The element is moved by a seek, and a seek takes time: in Safari on a Mac the sound is back some 0.4 s later, that much
 * behind the server, which is more than it may be. It was sought again at every look, and never came in line: a gap in
 * the sound every two seconds. So what a start takes there is measured, and the next one is put that far ahead. The
 * others start at once, and are late only by what the network takes, which the next start, its bytes there, does not.
 *
 * Safari once WebAudio has the element (a sound preset is on, sound.ts) is another matter: what WebAudio is given there is
 * not flushed by a seek or a pause, so what is heard after one is up to three seconds behind, and the element's clock
 * reads a quarter of a second behind what is heard (a whole second ahead in the WebKit of Linux). Measured there, what is
 * heard is in time when the file is loaded again, put at its place before it plays, and played from there. So there:
 *
 * - the element is moved only like that, after a pause too;
 * - its clock is compared with its own a second into playing, never with the server's;
 * - WebAudio's clock is watched too: on a busy machine its sound breaks off for moments, what is heard falls behind by
 *   each, and that clock with it, while the element's runs on (0.7 s in half a minute, on a Mac with no graphics card).
 */

/** How far this browser may drift from the server before it jumps back in line. */
export const DRIFT_MS = 300;

// How long after the sound starts the element's clock has taken its place beside it (Safari's takes half a second).
const SETTLE_MS = 1200;

// How long a move may take before it is made again (a seek the browser never finished), and a file's beginning before it
// is loaded again: a connection slower than that could not carry the sound either.
const MOVE_MS = 10_000;
const FILE_MS = 60_000;

// What a seek takes in Safari, as measured on a Mac: allowed for until one has been timed here.
const SAFARI_SEEK_MS = 400;

// The longest a seek is taken to need, and allowed for (a file loaded again may take as long as a move).
const SLOWEST_MS = 3000;

// How many times in a row a start that came late is made again.
const TRIES = 3;

/** What of an audio element this needs (a test has its own). */
export interface AudioLike {
  /** Seconds into the track. */
  currentTime: number;
  readonly paused: boolean;
  readonly seeking: boolean;
  pause(): void;
  load(): void;
  addEventListener(event: string, listener: () => void): void;
}

export interface PlayheadOptions {
  /** Where the server's player is now (milliseconds into the track) and whether it plays; null with no track. */
  readonly place: () => { readonly at: number; readonly playing: boolean } | null;
  /** Whether this is Safari's engine, whose starts take long, and whose WebAudio keeps what it was given. */
  readonly safari: boolean;
  /** Whether WebAudio has the element. */
  readonly routed: () => boolean;
  /** WebAudio's own clock, in milliseconds (null without it). */
  readonly clock?: () => number | null;
  /** Told when the bar should look again: the element is at its place, sounds, or turned out to have lost its place. */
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
  // Whether what is heard can no longer be trusted to be what the element says (played on from before a pause, handed
  // to WebAudio while it played, WebAudio held back and let go, a start that came late).
  private lost = false;
  // Where it was put last, or found standing in its place (milliseconds into the track), when, and how far ahead of the
  // server that was; null while a new file stands at its start, not looked at yet.
  private put: { readonly at: number; readonly when: number; readonly ahead: number } | null = null;
  // Whether it has sounded since it was put there: with WebAudio in Safari, a pause loses it from then on.
  private sounded = false;
  // When it stood at its place, not playing yet, and whether how late it sounds says how long a start takes: not where
  // it waited there for a press of Listen.
  private stood: number | null = null;
  private telling = false;
  // How long the last starts took, after a seek and after loading the file again (Safari is quicker with that), and the
  // late ones made again in a row.
  private readonly starts: { readonly seek: number[]; readonly load: number[] };
  private tries = 0;
  // When the sound began, and the two lines to keep to from then on: each a place less the time it was read at, which
  // stays the same while both run at the same speed. The server's is broken by a seek, a pause or a resume there; the
  // element's own is read once its clock has settled.
  private began = 0;
  private serverLine = 0;
  private ownLine: number | null = null;
  // WebAudio's clock when the sound began.
  private clockBegan: number | null = null;

  constructor(audio: AudioLike, options: PlayheadOptions) {
    this.audio = audio;
    this.options = options;
    this.now = options.now ?? (() => performance.now());
    this.starts = { seek: options.safari ? [SAFARI_SEEK_MS] : [], load: [] };
    audio.addEventListener('loadedmetadata', () => {
      if (this.step === 'file') this.place();
    });
    audio.addEventListener('seeked', () => this.placed());
    audio.addEventListener('play', () => {
      if (this.stood !== null && this.now() - this.stood > DRIFT_MS) this.telling = false;
    });
    audio.addEventListener('playing', () => this.begin());
    audio.addEventListener('waiting', () => this.waiting());
  }

  /** Another file was given to the element: it stands at the file's start, and nothing of the old one counts. */
  fresh(): void {
    this.step = null;
    this.lost = false;
    this.put = null;
    this.sounded = false;
    this.ownLine = null;
    this.tries = 0;
  }

  /** What is heard may no longer be what the element says: it is moved at the next look (on its way, it is already). */
  lose(): void {
    if (this.step === null && this.reload()) this.lost = true;
  }

  /** Whether it is heard, from the place it was put at last. */
  sounding(): boolean {
    return this.step === null && this.sounded && !this.audio.paused;
  }

  /** Whether it is being loaded again for its place: nothing is to be asked of it until it is there. */
  moving(): boolean {
    // Never arrived: it is moved again at the next look.
    if (this.step !== null && this.now() - (this.put?.when ?? 0) > (this.step === 'file' ? FILE_MS : MOVE_MS)) {
      this.step = null;
      this.lost = true;
    }
    return this.step !== null;
  }

  /** Whether it is too far from `target` (milliseconds into the track), where the server is. */
  away(target: number): boolean {
    if (this.lost) return true;
    const now = this.now();
    const own = this.audio.currentTime * 1000;
    const reload = this.reload();
    if (this.audio.paused) {
      // There just now, the server gone on by what the way took: played as it is, and heard late it is put that much
      // further ahead. Put there again instead, over a slow network it never arrived, and nothing was heard.
      const arrived = !this.sounded && this.stood !== null && now - this.stood <= DRIFT_MS;
      if (arrived && Math.abs(target - now - this.serverLine) <= DRIFT_MS) return false;
      // Not playing: where it stands is where it starts, unless WebAudio still has what came before a pause.
      if ((reload && this.sounded) || Math.abs(own - target - this.ahead()) > DRIFT_MS) return true;
      this.stand(own, this.sounded ? 0 : (this.put?.ahead ?? 0));
      this.stood = now;
      return false;
    }
    // A file played from its start by the press of Listen was put nowhere yet.
    if (!this.sounded && !this.put) return Math.abs(own - target - this.ahead()) > DRIFT_MS;
    // Sought, paused or resumed there since: whether it is heard yet or still on its way.
    if (Math.abs(target - now - this.serverLine) > DRIFT_MS) return true;
    // Asked to play, and not heard yet: it is looked at when it is (a slow network may take its time).
    if (!this.sounded) {
      // WebKit does not always say that it plays on after it waited: its clock running does.
      if (own - (this.put?.at ?? own) <= DRIFT_MS) return now - (this.put?.when ?? now) > MOVE_MS;
      this.sounded = true;
      this.began = now;
      this.clockBegan = this.options.clock?.() ?? null;
    }
    if (reload && this.fellBehind(now)) return true;
    if (this.ownLine === null) {
      // The others' clock is right from the start: looked at the next time (a start late by the network is sought again
      // then, its bytes there).
      if (now - this.began < (this.options.safari ? SETTLE_MS : DRIFT_MS)) return false;
      this.ownLine = own - now;
      this.tries = 0;
      // Where the element's clock can be believed, it says now how late the start really was.
      if (!reload) this.learn(target - own);
    }
    return Math.abs(reload ? own - now - this.ownLine : own - target) > DRIFT_MS;
  }

  /** Brings it to where the server is: a seek, or the file loaded again at that place. */
  move(): void {
    // Loaded just now and never played: there is nothing of it in WebAudio yet, and a seek is enough.
    const untouched = this.audio.paused && !this.sounded && !this.lost;
    this.lost = false;
    if (!this.reload()) {
      this.place();
      return;
    }
    this.step = 'file';
    // The time it is given to arrive starts here; its place is known once the file is.
    this.put = { at: 0, when: this.now(), ahead: 0 };
    if (untouched) this.place();
    else {
      this.audio.pause();
      this.audio.load();
    }
  }

  // Whether WebAudio's sound broke off for too long in all since it began. A clock that stands still says nothing.
  private fellBehind(now: number): boolean {
    const clock = this.options.clock?.() ?? null;
    if (clock === null || this.clockBegan === null) return false;
    const ran = clock - this.clockBegan;
    return ran > 0 && now - this.began - ran > DRIFT_MS;
  }

  // Whether the element has to be loaded again to be moved.
  private reload(): boolean {
    return this.options.safari && this.options.routed();
  }

  // How far ahead of the server it is put, for the time its start takes: none while the server is paused. The middle of
  // the last three (the lower of two), so that one start over a slow network is not allowed for in the next.
  private ahead(): number {
    if (!this.options.place()?.playing) return 0;
    const last = [...this.starts[this.reload() ? 'load' : 'seek']].sort((a, b) => a - b);
    return last[(last.length - 1) >> 1] ?? 0;
  }

  // Where it stands now, put there or found there, and the server beside it.
  private stand(at: number, ahead: number): void {
    const now = this.now();
    this.put = { at, when: now, ahead };
    this.serverLine = (this.options.place()?.at ?? 0) - now;
    this.sounded = false;
    this.ownLine = null;
    this.stood = null;
    this.telling = this.options.safari;
  }

  // Puts the element where the server will be by the time it sounds (where the server is, while it is paused).
  private place(): void {
    if (this.step !== null) this.step = 'place';
    const ahead = this.ahead();
    const at = (this.options.place()?.at ?? 0) + ahead;
    this.stand(at, ahead);
    this.audio.currentTime = at / 1000;
  }

  // At its place: loaded again, the bar plays it if the server plays; sought while it played, it sounds from here.
  private placed(): void {
    if (this.audio.paused) this.stood = this.now();
    if (this.step === 'place') {
      this.step = null;
      this.options.changed();
    } else if (this.step === null && !this.audio.paused) this.begin();
  }

  // It sounds. Where the element's clock can be believed, it says a second later how late that was (see away). Where it
  // cannot, the moment itself does: a start that came late (a slow network, a busy machine) is heard late for as long as
  // it plays, and is made again with that delay allowed for, a few times at most.
  private begin(): void {
    // Firefox says that it plays while the seek before it is still on its way.
    if (this.step !== null || this.sounded || this.audio.seeking) return;
    this.sounded = true;
    const server = this.options.place();
    // Played for a moment by the press of Listen, over a paused server.
    if (!server?.playing) return;
    this.began = this.now();
    this.clockBegan = this.options.clock?.() ?? null;
    const line = server.at - this.began;
    // Sought there again while this start was on its way: no late start, and moved as often as that happens.
    if (this.put && Math.abs(line - this.serverLine) > DRIFT_MS) {
      this.lost = true;
      this.tries = 0;
      this.options.changed();
      return;
    }
    this.serverLine = line;
    this.ownLine = null;
    const reload = this.reload();
    const late = server.at - (this.put?.at ?? 0);
    // A new file played from its start says nothing of how long a start takes, and is in no place yet.
    if (this.put && reload) this.learn(late);
    if ((reload || !this.put) && Math.abs(late) > DRIFT_MS && this.tries < TRIES) {
      this.tries += 1;
      this.lost = true;
    }
    this.options.changed();
  }

  // How late the last start was, for the next ones (longer than any start is something else's doing).
  private learn(late: number): void {
    const slowest = this.reload() ? MOVE_MS : SLOWEST_MS;
    if (!this.telling || Math.abs(late) > slowest) return;
    const took = Math.min(Math.max((this.put?.ahead ?? 0) + late, 0), slowest);
    const starts = this.starts[this.reload() ? 'load' : 'seek'];
    starts.push(took);
    if (starts.length > 3) starts.shift();
  }

  // It ran dry before its clock had settled: where it goes on from is not known to WebAudio's side, so it is moved.
  // Later, its own clock shows it.
  private waiting(): void {
    if (this.step !== null || !this.sounded || this.ownLine !== null || this.audio.paused) return;
    if (this.tries >= TRIES) return;
    this.tries += 1;
    this.lose();
  }
}

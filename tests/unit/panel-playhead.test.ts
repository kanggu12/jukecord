/**
 * Keeping this browser's audio at the server's place (panel/src/playhead.ts), with an element that behaves as Safari's
 * does once WebAudio has it: a seek or a pause leaves what is heard behind, and the element's clock reads a third of a
 * second behind what is heard. The bar sought it again every two seconds, for as long as a sound preset was on.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DRIFT_MS, Playhead } from '../../panel/src/playhead.ts';

// An element, the server's player and the time, moved on by hand. `reads` is how far the element's clock stands from
// what is heard (Safari's: -340; the WebKit of Linux: 1000), `slow` how long a start takes, `gap` how long the sound
// stands still after a seek while it plays (Safari's on a Mac: 400).
function stage({ reload = true, reads = -340, slow = 80, gap = 0 } = {}) {
  let now = 0;
  // The server's player: the place it was at, and since when it plays (null: paused).
  const server = { at: 40_000, since: 0 as number | null };
  const place = () => server.at + (server.since === null ? 0 : now - server.since);
  const listeners = new Map<string, (() => void)[]>();
  const tell = (event: string) => {
    for (const listener of listeners.get(event) ?? []) listener();
  };
  // What was asked of the element, in order.
  const asked: string[] = [];
  // Where it was put, and since when it sounds.
  const own = { at: 0, since: null as number | null, stalled: 0 };
  // Whether the file's bytes come: without them a seek never ends.
  let online = true;
  const audio = {
    paused: true,
    get currentTime() {
      if (own.since === null) return own.at / 1000;
      return (own.at + Math.max(0, now - own.since) - own.stalled + (reload ? reads : 0)) / 1000;
    },
    set currentTime(value: number) {
      asked.push(`seek ${Math.round(value * 1000)}`);
      own.at = value * 1000;
      own.stalled = 0;
      if (own.since !== null) own.since = online ? now + gap : Number.POSITIVE_INFINITY;
      if (online) tell('seeked');
    },
    pause() {
      if (!this.paused) asked.push('pause');
      own.at = this.currentTime * 1000;
      own.since = null;
      this.paused = true;
    },
    load() {
      asked.push('load');
      own.at = 0;
      own.since = null;
      own.stalled = 0;
      this.paused = true;
      tell('loadedmetadata');
    },
    addEventListener(event: string, listener: () => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
  };
  const play = () => {
    asked.push('play');
    audio.paused = false;
    now += slow;
    own.since = now;
    tell('playing');
  };
  // What the bar does every two seconds and after every change (views/listen.ts, align).
  const look = () => {
    if (head.moving()) return;
    if (head.away(place())) head.move();
    if (server.since === null) audio.pause();
    else if (!head.moving() && audio.paused) play();
  };
  const head = new Playhead(audio as unknown as ConstructorParameters<typeof Playhead>[0], {
    place: () => ({ at: place(), playing: server.since !== null }),
    reload: () => reload,
    changed: look,
    now: () => now,
  });
  return {
    head,
    server,
    audio,
    asked,
    tell,
    look,
    place,
    // How far what is heard is from the server's place.
    heard: () => (own.since === null ? null : own.at + Math.max(0, now - own.since) - own.stalled - place()),
    wait: (ms: number) => {
      now += ms;
    },
    // Some minutes of the bar looking every two seconds.
    minutes: (count: number) => {
      for (let i = 0; i < count * 30; i += 1) {
        now += 2000;
        look();
      }
    },
    unplug: () => {
      online = false;
    },
    stall: (ms: number) => {
      tell('waiting');
      now += ms;
      own.stalled += ms;
      tell('playing');
    },
    pauseServer: () => {
      server.at = place();
      server.since = null;
    },
    playServer: (at?: number) => {
      server.at = at ?? place();
      server.since = now;
    },
    asksSince: (from: number) => asked.slice(from),
  };
}

describe('the audio’s place beside the server’s', () => {
  it('is a seek wherever the element’s own clock can be believed', () => {
    const at = stage({ reload: false });
    at.look();
    // Joined in the middle: put there and played, with no file loaded again.
    assert.deepEqual(at.asked, ['seek 40000', 'play']);
    at.minutes(3);
    assert.equal(at.asked.length, 2);
    // Someone skips ahead: a seek while it plays.
    at.playServer(90_000);
    at.look();
    // As far ahead as the first start was late (80 ms).
    assert.deepEqual(at.asksSince(2), ['seek 90080']);
  });

  it('is not sought for a pause and a resume it followed', () => {
    const at = stage({ reload: false });
    at.look();
    at.minutes(1);
    const before = at.asked.length;
    at.pauseServer();
    at.look();
    // Looked at all the while, as the bar does.
    at.minutes(3);
    at.playServer();
    at.look();
    at.minutes(3);
    assert.deepEqual(at.asksSince(before), ['pause', 'play']);
    assert.ok(Math.abs(at.heard() ?? 9999) <= DRIFT_MS, `${at.heard()} ms`);
  });

  it('is sought once more where a seek takes long, and then ahead by that long: not at every look', () => {
    // Safari on a Mac: 0.4 s behind after every seek, and sought again every two seconds for as long as it played.
    const at = stage({ reload: false, gap: 400 });
    at.look();
    at.minutes(2);
    at.playServer(90_000);
    at.look();
    const before = at.asked.length;
    at.minutes(5);
    assert.equal(at.asksSince(before).length, 1);
    assert.ok(Math.abs(at.heard() ?? 9999) <= 100, `${at.heard()} ms`);
    // The next one is in time at once.
    const then = at.asked.length;
    at.playServer(20_000);
    at.look();
    at.minutes(5);
    assert.deepEqual(at.asksSince(then), ['seek 20400']);
    assert.ok(Math.abs(at.heard() ?? 9999) <= 100, `${at.heard()} ms`);
    // A pause and a resume: put ahead for the start before it plays.
    at.pauseServer();
    at.look();
    at.wait(5000);
    at.look();
    at.playServer();
    at.look();
    at.minutes(5);
    assert.ok(Math.abs(at.heard() ?? 9999) <= DRIFT_MS, `${at.heard()} ms`);
  });

  it('waits for a start on a slow network, and asks again once that has taken too long', () => {
    const at = stage({ reload: false });
    at.look();
    at.minutes(1);
    const before = at.asked.length;
    // The server is sought, and nothing is heard of it here yet: sought again every two seconds, the network would
    // start over each time.
    at.unplug();
    at.playServer(90_000);
    for (let i = 0; i < 5; i += 1) {
      at.look();
      at.wait(2000);
    }
    assert.equal(at.asksSince(before).length, 1);
    at.wait(1000);
    at.look();
    assert.equal(at.asksSince(before).length, 2);
  });

  for (const [engine, reads] of [
    ['Safari', -340],
    ['the WebKit of Linux', 1000],
  ] as const) {
    it(`plays on in ${engine} with a preset on, however far off its clock reads`, () => {
      const at = stage({ reads });
      at.look();
      assert.deepEqual(at.asked, ['seek 40000', 'play']);
      // Ten minutes: it was sought again every two seconds.
      at.minutes(10);
      assert.equal(at.asked.length, 2);
      assert.ok(Math.abs(at.heard() ?? 9999) <= DRIFT_MS);
    });
  }

  it('is loaded again to be moved, in Safari with a preset on', () => {
    const at = stage();
    at.look();
    at.minutes(1);
    const before = at.asked.length;
    at.playServer(120_000);
    at.look();
    assert.deepEqual(at.asksSince(before), ['pause', 'load', 'seek 120080', 'play']);
    assert.ok(Math.abs(at.heard() ?? 9999) <= DRIFT_MS);
    // A step shorter than the half second its clock is off by is still seen: the server's own line says it.
    at.minutes(1);
    const then = at.asked.length;
    at.playServer(at.place() + 400);
    at.look();
    assert.equal(at.asksSince(then)[1], 'load');
  });

  it('sees a seek on the server in its first second, before its clock has settled', () => {
    const at = stage();
    at.look();
    at.wait(300);
    const before = at.asked.length;
    at.playServer(at.place() + 800);
    at.look();
    assert.equal(at.asksSince(before)[1], 'load');
    at.minutes(1);
    assert.ok(Math.abs(at.heard() ?? 9999) <= DRIFT_MS);
  });

  it('is made ready while the server is paused, and only played when it resumes', () => {
    const at = stage();
    at.look();
    at.minutes(1);
    at.pauseServer();
    at.look();
    const before = at.asked.length;
    // The next look finds what WebAudio has of it stale, and puts it at the paused place.
    at.wait(2000);
    at.look();
    assert.deepEqual(at.asksSince(before), ['load', `seek ${at.place()}`]);
    at.minutes(5);
    assert.equal(at.asksSince(before).length, 2);
    at.playServer();
    at.look();
    assert.deepEqual(at.asksSince(before).slice(2), ['play']);
    assert.ok(Math.abs(at.heard() ?? 9999) <= DRIFT_MS);
    at.minutes(1);
    assert.equal(at.asksSince(before).length, 3);
  });

  it('is moved when WebAudio takes it over, or lets go of it after holding it', () => {
    const at = stage();
    at.look();
    at.minutes(1);
    const before = at.asked.length;
    at.head.lose();
    at.look();
    assert.deepEqual(at.asksSince(before).slice(0, 2), ['pause', 'load']);
    // Elsewhere nothing is lost by that.
    const plain = stage({ reload: false });
    plain.look();
    plain.head.lose();
    plain.look();
    assert.deepEqual(plain.asked, ['seek 40000', 'play']);
  });

  it('starts again with the delay allowed for where a start comes late, a few times at most', () => {
    const at = stage({ slow: 700 });
    at.look();
    assert.deepEqual(at.asked, ['seek 40000', 'play', 'pause', 'load', 'seek 41400', 'play']);
    assert.equal(at.heard(), 0);
    at.minutes(2);
    assert.equal(at.asked.length, 6);
    // Paused, it is put at the paused place itself, not ahead of it.
    at.pauseServer();
    at.look();
    at.wait(2000);
    at.look();
    assert.equal(at.asked.at(-1), `seek ${at.place()}`);
  });

  it('takes the press of Listen playing a new file from its start for no slow start', () => {
    const at = stage();
    // The press plays the element as it stands, before the bar has put it anywhere (Safari plays it later only so).
    at.audio.paused = false;
    at.tell('playing');
    at.look();
    assert.deepEqual(at.asked, ['pause', 'load', 'seek 40000', 'play']);
    at.minutes(1);
    assert.equal(at.asked.length, 4);
  });

  it('is moved once for two reasons to move it that come together', () => {
    const at = stage();
    at.look();
    at.minutes(1);
    const before = at.asked.length;
    // WebAudio takes the element over and says that it runs, one after the other, while the file loads.
    const load = at.audio.load.bind(at.audio);
    at.audio.load = () => {
      at.head.lose();
      load();
    };
    at.head.lose();
    at.look();
    assert.equal(at.asksSince(before).filter((what) => what === 'load').length, 1);
  });

  it('is moved after it ran dry, in its first second or later', () => {
    const early = stage();
    early.look();
    early.wait(400);
    early.stall(900);
    early.look();
    assert.equal(early.asked.filter((what) => what === 'load').length, 1);
    early.minutes(1);
    assert.ok(Math.abs(early.heard() ?? 9999) <= DRIFT_MS);
    const late = stage();
    late.look();
    late.minutes(1);
    late.stall(900);
    late.look();
    assert.equal(late.asked.filter((what) => what === 'load').length, 1);
    assert.ok(Math.abs(late.heard() ?? 9999) <= DRIFT_MS);
  });

  it('counts nothing of the last track for the next one', () => {
    const at = stage();
    at.look();
    at.minutes(1);
    at.head.fresh();
    at.audio.paused = true;
    assert.equal(at.head.moving(), false);
    // The next track begins: the element stands at its start, and so does the server.
    at.playServer(100);
    assert.equal(at.head.away(100), at.audio.currentTime * 1000 > 100 + DRIFT_MS);
  });
});

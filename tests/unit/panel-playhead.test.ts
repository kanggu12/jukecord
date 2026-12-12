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
function stage({ safari = true, preset = true, reads = -340, slow = 80, gap = 0 } = {}) {
  let now = 0;
  // The server's player: the place it was at, and since when it plays (null: paused).
  const server = { at: 40_000, since: 0 as number | null };
  const place = () => server.at + (server.since === null ? 0 : now - server.since);
  const listeners = new Map<string, (() => void)[]>();
  let muted = '';
  const tell = (event: string) => {
    if (event === muted) return;
    for (const listener of listeners.get(event) ?? []) listener();
  };
  // What was asked of the element, in order.
  const asked: string[] = [];
  // Where it was put, and since when it sounds.
  const own = { at: 0, since: null as number | null, stalled: 0 };
  // Whether the file's bytes come: without them a seek never ends.
  let online = true;
  // How long the file's beginning and a place in it take to arrive while it stands paused (0: at once).
  const net = { file: 0, seek: 0 };
  // What is still to happen, as the time goes on.
  const later: { at: number; run: () => void }[] = [];
  const after = (ms: number, run: () => void) => (ms > 0 ? later.push({ at: now + ms, run }) : run());
  // WebAudio's clock: what its sound broke off in all, or standing still.
  const clock = { lost: 0, still: false };
  // Whether the browser lets it sound without a press.
  let allowed = true;
  const audio = {
    paused: true,
    seeking: false,
    get currentTime() {
      if (own.since === null) return own.at / 1000;
      return (own.at + Math.max(0, now - own.since) - own.stalled + (preset ? reads : 0)) / 1000;
    },
    set currentTime(value: number) {
      asked.push(`seek ${Math.round(value * 1000)}`);
      own.at = value * 1000;
      own.stalled = 0;
      if (own.since !== null) own.since = online ? now + gap : Number.POSITIVE_INFINITY;
      this.seeking = true;
      if (online)
        after(this.paused ? net.seek : 0, () => {
          this.seeking = false;
          tell('seeked');
        });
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
      after(net.file, () => tell('loadedmetadata'));
    },
    addEventListener(event: string, listener: () => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
  };
  const play = () => {
    asked.push('play');
    if (!allowed) return;
    audio.paused = false;
    tell('play');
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
    safari,
    routed: () => preset,
    clock: () => (clock.still ? 5 : now - clock.lost),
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
      const end = now + ms;
      for (;;) {
        later.sort((a, b) => a.at - b.at);
        const next = later[0];
        if (!next || next.at > end) break;
        later.shift();
        now = Math.max(now, next.at);
        next.run();
      }
      now = Math.max(now, end);
    },
    net,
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
    clock,
    // An event the browser leaves out.
    mute: (event: string) => {
      muted = event;
    },
    hush: () => {
      allowed = false;
    },
    press: () => {
      allowed = true;
      play();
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
    const at = stage({ safari: false, preset: false });
    at.look();
    // Joined in the middle: put there and played, with no file loaded again.
    assert.deepEqual(at.asked, ['seek 40000', 'play']);
    at.minutes(3);
    assert.equal(at.asked.length, 2);
    // Someone skips ahead: a seek while it plays.
    at.playServer(90_000);
    at.look();
    assert.deepEqual(at.asksSince(2), ['seek 90000']);
  });

  it('takes nothing of a start over a slow network for the next one, whose bytes are there', () => {
    const at = stage({ safari: false, preset: false, gap: 900 });
    at.look();
    at.minutes(1);
    at.playServer(90_000);
    at.look();
    at.wait(2000);
    const before = at.asked.length;
    // Late by what the network took: sought again at the server's place, not as far ahead of it as that was late.
    at.look();
    assert.deepEqual(at.asksSince(before), ['seek 92000']);
  });

  it('follows the server where it is sought again before the last seek was heard', () => {
    const at = stage({ safari: false, preset: false });
    at.look();
    at.minutes(1);
    at.unplug();
    at.playServer(90_000);
    at.look();
    at.wait(500);
    const before = at.asked.length;
    at.playServer(20_000);
    at.look();
    assert.deepEqual(at.asksSince(before), ['seek 20000']);
    // Said to be heard only once it is.
    assert.equal(at.head.sounding(), false);
  });

  it('is not sought for a pause and a resume it followed', () => {
    const at = stage({ safari: false, preset: false });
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

  it('is put ahead by as long as a seek takes, and not sought again at every look', () => {
    // Safari on a Mac: 0.4 s behind after every seek, and sought again every two seconds for as long as it played.
    const at = stage({ preset: false, slow: 400, gap: 400 });
    at.look();
    at.minutes(5);
    // In time from the first, by what was measured on a Mac.
    assert.deepEqual(at.asked, ['seek 40400', 'play']);
    assert.ok(Math.abs(at.heard() ?? 9999) <= 100, `${at.heard()} ms`);
    // The next one too.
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
    // Another device may take longer: timed, and allowed for from then on.
    const slower = stage({ preset: false, slow: 900, gap: 900 });
    slower.look();
    slower.minutes(5);
    const few = slower.asked.length;
    assert.ok(few <= 5, slower.asked.join(', '));
    assert.ok(Math.abs(slower.heard() ?? 9999) <= DRIFT_MS, `${slower.heard()} ms`);
    slower.playServer(20_000);
    slower.look();
    slower.minutes(5);
    assert.deepEqual(slower.asksSince(few), ['seek 20900']);
  });

  it('waits for a start on a slow network, and asks again once that has taken too long', () => {
    const at = stage({ safari: false, preset: false });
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
    const plain = stage({ safari: false, preset: false });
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

  it('learns nothing of how long a start takes from one that waited for a press of Listen', () => {
    const at = stage({ slow: 0 });
    // Put at its place, and held back by the browser until someone presses, two seconds later.
    at.hush();
    at.look();
    at.wait(2000);
    const before = at.asked.length;
    at.press();
    // Put at the server's place, not two seconds ahead of it.
    assert.deepEqual(at.asksSince(before), ['play', 'pause', 'load', `seek ${at.place()}`, 'play']);
    assert.equal(at.heard(), 0);
  });

  it('is heard once its clock runs, where the browser does not say that it plays', () => {
    const at = stage({ safari: false, preset: false });
    at.look();
    at.minutes(1);
    at.pauseServer();
    at.look();
    at.playServer();
    // WebKit on a resume: "waiting", and no "playing" after it.
    at.mute('playing');
    at.look();
    assert.equal(at.head.sounding(), false);
    at.wait(2000);
    at.look();
    assert.equal(at.head.sounding(), true);
    const before = at.asked.length;
    at.minutes(1);
    assert.equal(at.asksSince(before).length, 0);
  });

  it('is in line in the end however often the server is sought while it starts', () => {
    // An arrow held on the progress bar: each start found the server ten seconds on, and after three of them the
    // element was left where it was.
    const at = stage({ slow: 300 });
    at.look();
    at.minutes(1);
    let left = 8;
    at.audio.addEventListener('play', () => {
      // Sought again in the middle of the start.
      if (left > 0) {
        left -= 1;
        at.server.at += 10_000;
      }
    });
    at.playServer(60_000);
    at.look();
    at.minutes(1);
    assert.equal(left, 0);
    assert.ok(Math.abs(at.heard() ?? 9999) <= DRIFT_MS, `${at.heard()} ms`);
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

  it('is heard in the end where a place in the file takes long to arrive, in Safari with a preset on', () => {
    // Found more than 300 ms behind when it got there, it was put there again, for ever, and nothing was heard.
    const at = stage();
    at.look();
    at.minutes(1);
    at.net.seek = 900;
    const before = at.asked.length;
    at.playServer(90_000);
    for (let i = 0; i < 10; i += 1) {
      at.look();
      at.wait(2000);
    }
    assert.ok(Math.abs(at.heard() ?? 9999) <= DRIFT_MS, `${at.heard()} ms`);
    assert.ok(at.asksSince(before).filter((what) => what === 'load').length <= 3);
    // A file whose beginning takes half a minute is waited for, not asked for again and again.
    at.net.file = 30_000;
    const then = at.asked.length;
    at.playServer(120_000);
    for (let i = 0; i < 60; i += 1) {
      at.look();
      at.wait(2000);
    }
    assert.ok(at.asksSince(then).filter((what) => what === 'load').length <= 4);
    assert.ok(Math.abs(at.heard() ?? 9999) <= DRIFT_MS, `${at.heard()} ms`);
  });

  it('is not taken for heard while its seek is on its way, though the browser says that it plays', () => {
    // Firefox, joining over a slow network: "In sync" over more than a second of silence.
    const at = stage({ safari: false, preset: false });
    at.net.seek = 1400;
    at.audio.currentTime = 40;
    at.head.move();
    at.audio.paused = false;
    at.tell('playing');
    assert.equal(at.head.sounding(), false);
    at.wait(1500);
    assert.equal(at.head.sounding(), true);
  });

  it('is moved once WebAudio’s sound broke off for too long in all, and not for a clock that stands still', () => {
    const at = stage();
    at.look();
    at.minutes(1);
    const before = at.asked.length;
    // A few moments of a busy machine: less than may be heard.
    at.clock.lost += 200;
    at.minutes(1);
    assert.equal(at.asksSince(before).length, 0);
    at.clock.lost += 150;
    at.look();
    assert.equal(at.asksSince(before)[1], 'load');
    at.minutes(5);
    assert.equal(at.asksSince(before).length, 4);
    // A machine with nothing to play through: the clock says nothing there.
    const still = stage();
    still.clock.still = true;
    still.look();
    still.minutes(5);
    assert.equal(still.asked.length, 2);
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

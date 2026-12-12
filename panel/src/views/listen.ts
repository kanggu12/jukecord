/**
 * Listening in this browser: the bar at the bottom of the window and the audio behind it.
 *
 * The server's player is the clock. This browser loads the playing track's file and keeps its own playback within
 * 300 ms of where the server says the track is (the voice channel follows the same clock), checking every two
 * seconds and after every change (playhead.ts). It plays Ogg Opus, in Apple's container in Safari, and the MP3 copy
 * where there is no Opus (or when it fails to play). The system's media keys and lock screen controls drive the same actions as the panel.
 *
 * Safari plays an element later only if play() ran during a press, so the Listen key calls it right there (muted for
 * a moment when the music is paused); the position is set once the file is known.
 */
import { ANSWER_MS, api, coverUrl, type Player } from '../api.ts';
import { fill, h, icon, refill, setOff } from '../dom.ts';
import { type AudioFormat, formatFor, onListenPress, restingSync, type Sync, syncText } from '../listening.ts';
import type { Live } from '../live.ts';
import { DRIFT_MS, Playhead } from '../playhead.ts';
import { liveAway, playerReady, safariEngine } from '../ready.ts';
import { SoundGraph } from '../sound.ts';
import { keep, mayControl, maySkip, positionNow, skipTitle, state, t, update, watch } from '../state.ts';
import { followMusic } from './light.ts';
import { act, cardOffersListen, disc, listenerFace, pageMain, setShown, skipOrVote } from './player.ts';
import { sleepKey } from './sleep.ts';

/** The listening bar; also starts the audio engine. */
export function listenBar(live: Live): HTMLElement {
  const audio = new Audio();
  audio.preload = 'auto';
  // In the page (hidden), where the browser's media controls and tests can find it.
  audio.hidden = true;
  audio.id = 'listen-audio';
  document.body.append(audio);
  // The voice channel's preset, applied to this element with WebAudio (see sound.ts), and this browser's volume. When
  // the browser holds WebAudio back or lets it go again, the bar looks again (see align).
  const sound = new SoundGraph(audio, () => {
    // Let go again after being held: what WebAudio still has of the track is from before.
    if (!sound.held()) playhead.lose();
    align();
  });
  sound.setVolume(state.volume);
  // The light follows this audio's low end while it plays here (light.ts), from the sound graph once that has it.
  followMusic(audio, sound);
  // The element's place beside the server's, and how it is moved (see playhead.ts for Safari's way).
  const playhead = new Playhead(audio, {
    place: () => {
      const player = state.player;
      return player?.track ? { at: positionNow(player, live.now()), playing: player.status === 'playing' } : null;
    },
    safari: safariEngine(navigator.vendor),
    routed: () => sound.routed(),
    clock: () => sound.clock(),
    changed: () => align(),
  });
  // WebAudio has the element from here on, which played on its own until now.
  sound.whenRouted(() => {
    playhead.lose();
    align();
  });
  let format: AudioFormat = formatFor((type) => audio.canPlayType(type));
  let loaded: string | null = null;
  let sync: Sync = 'off';
  // How loud the sound is as a share of the volume chosen: below 1 only while the sleep timer fades it out.
  let fade = 1;

  const toggle = h('button', { class: 'key', type: 'button', 'data-act': 'listen' });
  // Three bars that dance on the Listen key while the sound plays here, each a box of its own so that only its scale
  // moves (the browser does that without drawing anything again).
  const eq = h('span', { class: 'eq', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
  // Pause and skip, made once and kept: keys rebuilt on every snapshot would lose a click and the keyboard focus.
  // Bare icons on the bar, as a player's own keys are: no box round each (a row of boxed icons read as a toolbar).
  const pauseKey = h('button', { class: 'key square bare', type: 'button' });
  const skipKey = h('button', { class: 'key square bare', type: 'button' }, icon('skip-forward'));
  const mini = h('div', { class: 'mini' }, pauseKey, skipKey);
  // The small disc, in a box of its own: a phone's bar gives its room to the words while listening (style.css).
  const art = h('div', { class: 'disc-box' });
  const what = h('div', { class: 'what' });
  const status = h('div', { class: 'state' }, art, what);
  const faces = h('div', { class: 'faces' });
  const count = h('span', { class: 'faint num' });
  const slider = h('input', { type: 'range', min: '0', max: '100', step: '1' });
  const level = h('span', { class: 'num' });
  const volume = h('label', { class: 'volume' }, icon('volume-2'), slider, level);
  // The sleep timer: this browser stops listening when it runs out, as the Listen key would stop it (set below, once
  // that is made).
  let stopListening = () => {};
  // And starting it, for a guest's media keys (set with it below).
  let listenOn = () => {};
  const sleep = sleepKey({
    stop: () => stopListening(),
    fade: (level) => {
      fade = level;
      sound.setVolume(state.volume * fade);
    },
  });
  const bar = h(
    'footer',
    { class: 'listen' },
    toggle,
    sleep,
    status,
    mini,
    h('div', { class: 'faces-box' }, faces, count),
    volume,
  );

  // What the bar says about this browser's playback.
  const setSync = (next: Sync) => {
    if (sync === next) return;
    sync = next;
    draw();
  };

  // The address of a track's audio in the format this browser plays.
  const source = (player: Player) =>
    `/api/v1/guilds/${encodeURIComponent(player.guildId)}/tracks/${player.track?.id}/audio?format=${format}`;

  // Brings the audio in line with the server's player.
  const align = () => {
    const player = state.player;
    // Not listening, or nothing to play yet (no track, or one getting ready): nothing sounds here.
    const resting = restingSync(state.listening, player);
    if (resting === 'off' || resting === 'waiting' || !player) {
      audio.pause();
      setSync(resting ?? 'waiting');
      return;
    }
    // The sound goes through WebAudio, which the browser holds back now (a locked phone, a call): nothing is heard
    // until a press of the key, which wakes it.
    if (sound.held()) {
      setSync('blocked');
      return;
    }
    const url = source(player);
    if (loaded !== url) {
      loaded = url;
      audio.src = url;
      playhead.fresh();
      setSync('catching');
      // The position can be set once the browser knows the file; this runs again then.
      audio.onloadedmetadata = () => align();
      return;
    }
    // On its way to its place: it says when it is there.
    if (playhead.moving()) {
      setSync(resting ?? 'catching');
      return;
    }
    if (audio.readyState < HTMLMediaElement.HAVE_METADATA) return;
    const target = positionNow(player, live.now());
    // At the very end, a moment before the server moves on, or loaded just then: wait for the next track (play() on
    // it would start this one again from the top). A seek back on the server still brings it in line below.
    const atEnd = Number.isFinite(audio.duration) && target >= audio.duration * 1000 - DRIFT_MS;
    if (atEnd && (audio.ended || audio.paused) && player.status === 'playing') {
      setSync('waiting');
      return;
    }
    if (playhead.away(target)) {
      playhead.move();
      setSync('catching');
    } else if (playhead.sounding()) {
      setSync('in-sync');
    } else if (resting !== 'paused' && sync !== 'blocked' && sync !== 'failed') {
      // At its place, and not heard yet (its bytes are on their way): said until it is, over the silence.
      setSync('catching');
    }
    // Paused on the server: paused here too, and the bar says so (it said "In sync" over no sound); the file stays
    // loaded at the paused place, so a resume plays at once.
    if (resting === 'paused') {
      audio.pause();
      setSync('paused');
      return;
    }
    sound.setVolume(state.volume * fade);
    // Played once it is at its place.
    if (playhead.moving()) return;
    if (audio.paused) {
      audio.play().then(
        () => align(),
        (error: unknown) => {
          const name = (error as DOMException)?.name;
          // A play cut short by the next track's file (AbortError) is not a failure: the next check plays that one. A
          // file that could not be loaded (NotSupportedError) is the error handler's to count and ask for again.
          if (name === 'AbortError' || name === 'NotSupportedError') return;
          // Browsers hold back sound a person has not asked for; a press of the key is that asking.
          setSync(name === 'NotAllowedError' ? 'blocked' : 'failed');
        },
      );
    }
  };

  // Failures of the playing track: the file is asked for again on the next check (the server may be busy making an
  // MP3 copy, or restarting), a second failure of Opus switches this page to MP3 (some Safari versions claim Opus and
  // cannot play it), and the fourth says so in the bar. A new track starts the count again. An answer that only says
  // "not now" (503: jukecord is busy; 409: the track is not ready yet) is not counted: the audio element cannot tell
  // it from a format it cannot play, so the server is asked (one byte) before the failure counts.
  let failures = 0;
  let failedTrack: number | null = null;
  audio.onerror = () => {
    const track = state.player?.track?.id ?? null;
    const source = audio.currentSrc || audio.src;
    void notNow(source).then((later) => {
      // A newer track or source meanwhile: this failure is about one no longer played.
      if ((state.player?.track?.id ?? null) !== track || (audio.currentSrc || audio.src) !== source) return;
      if (later) {
        loaded = null;
        setSync('catching');
        return;
      }
      if (track !== failedTrack) {
        failedTrack = track;
        failures = 0;
      }
      failures += 1;
      if (format !== 'mp3' && failures >= 2) format = 'mp3';
      if (failures >= 4) {
        setSync('failed');
        return;
      }
      loaded = null;
      setSync('catching');
    });
  };
  // Buffering counts as catching up only while a track plays; play() on an empty element fires it too.
  audio.onwaiting = () => {
    if (state.listening && state.player?.status === 'playing') setSync('catching');
  };
  // Playing counts as in time only while the server plays too (the press plays a paused element for a moment).
  audio.onplaying = () => {
    if (state.player?.status === 'playing') align();
  };

  // The media keys and the lock screen: the same actions as the panel's keys.
  const session = 'mediaSession' in navigator ? navigator.mediaSession : null;
  const guild = () => state.guild?.id ?? '';
  if (session) {
    // A guest changes nothing for the others: its keys start and stop listening here.
    const guest = () => state.me?.kind === 'guest';
    // A media key counts as a press: it also wakes WebAudio, where the voice channel's sound goes through it.
    session.setActionHandler('play', () => {
      sound.wake();
      if (guest()) listenOn();
      else void act(null, () => api.resume(guild()));
    });
    session.setActionHandler('pause', () => (guest() ? stopListening() : void act(null, () => api.pause(guild()))));
    // Skip, or a vote to skip where it is one (see skipOrVote); a guest has neither.
    session.setActionHandler('nexttrack', () => {
      if (!guest()) void skipOrVote(null);
    });
  }
  const describe = () => {
    const track = state.player?.track;
    if (!session) return;
    // Nothing playing (or another server shown): the lock screen shows nothing rather than the last track.
    if (!track) {
      session.metadata = null;
      return;
    }
    // The lock screen's picture from jukecord's own address too (see coverUrl).
    const cover = coverUrl(state.player?.guildId ?? state.guild?.id ?? '', track);
    session.metadata = new MediaMetadata({
      title: track.title,
      artist: track.uploader ?? '',
      album: state.guild?.name ?? 'jukecord',
      ...(cover ? { artwork: [{ src: cover }] } : {}),
    });
  };

  // Calls play() inside the press, which is what lets Safari play this element from now on. With the music paused it
  // plays muted for a moment and pauses again; align() sets the position and the sound once the file is known.
  const playFromPress = () => {
    // The press also lets WebAudio make sound, for the voice channel's preset.
    sound.unlock();
    const playing = state.player?.status === 'playing';
    if (!playing) audio.muted = true;
    audio.play().then(
      () => {
        if (!playing) audio.pause();
        audio.muted = false;
      },
      () => {
        // Refused, or nothing to play yet (no track): align() puts the bar right at once.
        audio.muted = false;
        align();
      },
    );
  };

  // A key's icon and words, changed only when they differ: replacing the inside of a key while it is being pressed
  // can lose the click. `short`, when given, is what a narrow bar shows of the words (style.css picks one); the whole
  // words stay the key's title. `spin` turns the icon (the loader while the track gets ready). `title`, when given, is
  // what a press does where the words say a state (the Listen key while listening: "Listening here", and a press stops
  // it); the key's name for screen readers is then the words it shows, its state said by aria-pressed.
  const label = (
    key: HTMLButtonElement,
    name: Parameters<typeof icon>[0] | null,
    words: string,
    text: boolean,
    { short = '', spin = false, title = '' } = {},
  ) => {
    const sign = `${name}|${words}|${text}|${short}|${spin}|${title}`;
    if (key.dataset.sign === sign) return;
    key.dataset.sign = sign;
    // The Listen key says what it does in words, its dancing bars before them while it is pressed (style.css).
    fill(
      key,
      key === toggle ? eq : null,
      name ? icon(name, spin ? 'spin' : '') : null,
      text ? h('span', { class: short ? 'label long' : 'label' }, words) : null,
      text && short ? h('span', { class: 'label short' }, short) : null,
    );
    key.title = title || words;
    if (title) key.removeAttribute('aria-label');
    else key.setAttribute('aria-label', words);
  };

  const draw = () => {
    const words = t();
    const player = state.player;
    // Whether the player's state has come and the connection is up: the keys that act on the player wait for both.
    const ready = playerReady(player, state.live);
    // The small disc stops turning while the connection is away, as the playing card's does (style.css, .away).
    bar.classList.toggle('away', liveAway(player, state.live));
    // Blocked: the key asks for the sound again (listening stays on).
    const retry = state.listening && sync === 'blocked';
    toggle.setAttribute('aria-pressed', String(state.listening && !retry));
    // The key's bars dance only while sound plays here (in time), and rest while paused or catching up.
    toggle.classList.toggle('sounding', state.listening && sync === 'in-sync' && player?.status === 'playing');
    // Listening, the key is on and says so, as the timer's key beside it shows the time it is set to: "Listening here",
    // in short words on a narrow bar ("Listening"), where the whole words, the timer's key and the title did not fit.
    // A press stops it, which its title says. ("Stop" said what the player's Stop says, and that one stops the music
    // for everyone; Korean "끄기" did not say what it turned off.)
    if (state.listening && !retry)
      label(toggle, null, words.listeningOn, true, { short: words.listeningOnShort, title: words.stopListening });
    else label(toggle, null, words.listenHere, true);
    // While the playing card offers its own Listen here (to whoever has no keys there, a track playing, this browser
    // not listening yet), this one stands back: two blue "Listen here" keys a screen apart said one thing twice. Back
    // once this browser listens, saying so; left with the keyboard on it, the card's key takes the focus.
    setShown(toggle, !cardOffersListen(), document.querySelector<HTMLElement>('.now [data-act="listen-card"]'));
    // The main keys' blue while listening here is what there is to do next (listening.ts, mainKey); a plain key
    // otherwise. Listening, it has the face of a key that is on either way.
    toggle.classList.toggle('plain', pageMain(state.listening && !retry) !== 'listen');
    // Off until the player's state has come, and while the connection is away for a browser not listening yet (the
    // sound would be asked of a jukecord that does not answer); listening, it stays on, to stop the sound here.
    setOff(toggle, !ready && !state.listening);
    // The volume waits for the state too, as every part of the bar (it stood live beside a card that said it was
    // connecting).
    slider.disabled = player === null;
    // The sleep timer stops this browser's listening: there only while it listens.
    sleep.hidden = !state.listening;
    // Listening here: a phone's bar gives the small disc's room to the keys' words and the title (style.css).
    bar.classList.toggle('here', state.listening);
    // While the playing card offers Listen here, the bar holds nothing of the track: the card shows the same disc and
    // title, with the key (a guest's bar before listening was the card's title again, with nothing to press). Where the
    // volume and the faces have no room either (a phone's bar), nothing is left, and the bar steps aside (style.css).
    const bare = cardOffersListen();
    status.hidden = bare;
    bar.classList.toggle('bare', bare);
    // Told to the whole page too, whose height for the bar it takes back (style.css: a class on the page's root, not a
    // :has() rule there, which every change inside the bar would make the page look at again).
    document.documentElement.classList.toggle('listen-bare', bare);
    // What plays, with this browser's state under it.
    // Not listening here, the line says nothing: the Listen key beside it says what it does (a line telling people to
    // press it was a hint nobody needed).
    const message = syncText(sync, words);
    // The small disc is built again only when the track or its mode changes: built on every drawing (a volume step,
    // someone joining), it started its turn over each time.
    const mode = player?.status === 'playing' ? 'playing' : player?.status === 'paused' ? 'paused' : 'idle';
    refill(
      art,
      player?.track ? `${player.track.id}|${player.track.thumbnail}|${mode}` : '',
      player?.track ? disc('sm', player.track, mode) : null,
    );
    // Drawn again only when what it says changes (the bar is drawn at every change of the queue, several a second).
    refill(
      what,
      `${player?.track?.title ?? ''}|${message}|${sync}`,
      // One line, cut short with an ellipsis on a narrow bar; the whole title on hover and for screen readers.
      player?.track ? h('b', { title: player.track.title, 'data-clip': 'ok' }, player.track.title) : null,
      // How this browser plays along, while it does (a problem in the colour of one). Cut short on a narrow bar, with
      // its whole words in its title, as the track's title is; with no track over it, it may take two lines.
      message
        ? h(
            'span',
            {
              ...(sync === 'blocked' || sync === 'failed' ? { class: 'text-bad' } : {}),
              title: message,
              'data-clip': 'ok',
            },
            message,
          )
        : null,
    );
    // On a phone the now-playing card is far up the page: pause and skip are here too, with the main key's rule:
    // playing or loading shows pause; paused or idle shows play, which also starts a waiting queue.
    const moving = player?.status === 'playing' || player?.status === 'loading';
    const queued = (state.queue?.items.length ?? 0) > 0;
    // While the track gets ready there is nothing to press, as on the playing card: the key's place says the state, the
    // loader turning in the quiet ink, not dimmed as a key turned off is (style.css), and its name says it in words
    // ("Getting ready"); presses are let go (pause then only marked the track to start paused, which nothing showed).
    const getting = player?.status === 'loading';
    const pauseWords = getting
      ? words.loading
      : moving
        ? words.pause
        : player?.status === 'paused'
          ? words.resume
          : words.play;
    label(pauseKey, getting ? 'loader-circle' : moving ? 'pause' : 'play', pauseWords, false, { spin: getting });
    pauseKey.classList.toggle('getting', getting);
    if (!pauseKey.classList.contains('busy')) {
      if (getting) pauseKey.setAttribute('aria-disabled', 'true');
      else pauseKey.removeAttribute('aria-disabled');
    }
    // Skip, or a vote to skip without the DJ role where Skip is one, named with the count of a vote under way and,
    // once the person's vote is in, that they voted (as the playing card's Skip is).
    skipKey.title = skipTitle();
    skipKey.setAttribute('aria-label', skipKey.title);
    // Each only for a login that can press it, as on the playing card: a login without the DJ role had a dim Pause beside
    // the Skip that is its vote. And neither with nothing to play (no track, an empty queue), as the playing card has no
    // keys then: a dim Play and Skip did nothing. A key left out or turned off with the focus on it (Skip on the last
    // track) hands it to the other key, or to Listen here.
    const playable = Boolean(player?.track) || queued;
    setShown(pauseKey, mayControl() && playable, skipKey, toggle);
    // A guest has no vote either (its Skip has nobody's name to count): as on the playing card, no keys at all.
    setShown(skipKey, maySkip() && state.me?.kind !== 'guest' && playable, pauseKey, toggle);
    // Off until the state has come and while the connection is away, as the playing card's keys are.
    setOff(pauseKey, !ready, toggle);
    setOff(skipKey, !ready || !player?.track, pauseKey, toggle);
    // With neither (a guest, a login that may only look, nothing to play), the pair is not there at all.
    mini.hidden = pauseKey.hidden && skipKey.hidden;
    // Who else listens: the faces built again only when the people change (their pictures would load again).
    const people = state.listeners.people.slice(0, 5);
    refill(
      faces,
      JSON.stringify(people.map((person) => [person.id, person.name, person.avatar])),
      ...people.map((person) => listenerFace(person)),
    );
    count.textContent = state.listeners.count > 0 ? words.listeners(state.listeners.count) : '';
    slider.value = String(Math.round(state.volume * 100));
    slider.setAttribute('aria-label', words.volume);
    level.textContent = `${Math.round(state.volume * 100)}%`;
  };

  pauseKey.onclick = () => {
    const status = state.player?.status ?? 'idle';
    // The track getting ready: nothing to pause yet, the key at work (see draw).
    if (status === 'loading') return;
    // Paused or idle: play on (or start the queue). Playing: pause. Drawn again once answered: the press's busy look
    // gone, the key shows whether the track is getting ready by then.
    void act(pauseKey, () =>
      status === 'paused' || status === 'idle' ? api.resume(guild()) : api.pause(guild()),
    ).finally(draw);
  };
  skipKey.onclick = () => void skipOrVote(skipKey);

  // Listening here on or off, said to the others and kept for this browser.
  const listen = (on: boolean) => {
    update({ listening: on });
    live.listening(on);
    keep('listening', on ? 'on' : 'off');
    if (on) loaded = null;
    // On: loads the playing track. Off: the sound stops now, not at the next snapshot.
    align();
    if (on) playFromPress();
  };
  stopListening = () => {
    if (state.listening) listen(false);
  };
  listenOn = () => {
    if (!state.listening) listen(true);
  };
  const press = () => {
    // Blocked: this press is the asking the browser waited for.
    if (state.listening && sync === 'blocked') {
      playFromPress();
      return;
    }
    listen(!state.listening);
  };
  toggle.onclick = press;
  // The playing card's Listen key (for whoever has no keys of the transport) is this key's press: it only ever starts
  // listening, as it is there only while this browser does not listen (a second tap on it never stops the sound).
  onListenPress(() => {
    if (!state.listening) press();
  });
  slider.oninput = () => {
    const value = Number(slider.value) / 100;
    sound.setVolume(value * fade);
    update({ volume: value });
    keep('volume', String(value));
  };

  watch(['player'], () => {
    describe();
    align();
  });
  // The voice channel's preset, in this browser too.
  watch(['sound'], () => sound.setPreset(state.sound.preset));
  // The page shown again (a phone unlocked): WebAudio is woken where the browser allows it without a press.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sound.wake();
  });
  watch(
    [
      'player',
      'listeners',
      'lang',
      'listening',
      'volume',
      'me',
      'guild',
      'status',
      'queue',
      'voice',
      'votes',
      'live',
      'typed',
      'onPlayer',
    ],
    draw,
  );
  // Drift is checked every two seconds while listening.
  window.setInterval(() => {
    if (state.listening) align();
  }, 2000);
  draw();
  return bar;
}

// Whether jukecord answers a track's address with "not now" (busy, or not ready yet) rather than with the audio.
async function notNow(source: string): Promise<boolean> {
  if (!source) return false;
  try {
    // Within the panel's time for an answer, as every request of its own: a jukecord gone away does not answer at all.
    const answer = await fetch(source, {
      headers: { range: 'bytes=0-0' },
      credentials: 'same-origin',
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    // Only the status is wanted; the one byte (or the refusal) is left unread.
    void answer.body?.cancel();
    return answer.status === 503 || answer.status === 409;
  } catch {
    // jukecord not answering at all is a lost connection, which the live connection already says.
    return true;
  }
}

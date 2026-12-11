/**
 * The player screen's card of what plays now: the disc, the title, the progress bar and its place, the keys, and the
 * menu of the track playing (another source, autoplay).
 */

import { sayFailure, sayNotice } from '../../../src/core/say.ts';
import { api, coverUrl, type Player } from '../api.ts';
import { cssUrl, fill, h, icon, refill, setOff } from '../dom.ts';
import { pressListen, resumesForGuest } from '../listening.ts';
import type { Live } from '../live.ts';
import { headOf, liveAway, playerReady } from '../ready.ts';
import {
  isLiked,
  liveWhy,
  mayControl,
  maySkip,
  positionNow,
  skipIsVote,
  skipTitle,
  state,
  t,
  watch,
} from '../state.ts';
import { clock } from '../time.ts';
import { menuDialog } from '../ui/layers.ts';
import { lightGlow } from './light.ts';
import { lyricsOpen, toggleLyrics, whenLyricsChange } from './lyrics.ts';
import {
  act,
  addedBy,
  cardOffersListen,
  disc,
  discMode,
  drawPlaceWith,
  flash,
  guild,
  mayLike,
  moving,
  pageMain,
  placeNow,
  seekTo,
  setShown,
  skipOrVote,
  sourceChoice,
  titleOf,
  toggleLike,
  touchScreen,
  transportKeys,
} from './player.ts';

/** What plays now. */
export function nowCard(live: Live): HTMLElement {
  const pill = h('span', { class: 'pill tone-idle' });
  const art = h('div', { class: 'art' });
  // The glow that follows the music's low end while this browser listens, and its wider layer for the loudest beats
  // (light.ts sets how strong each is; at rest neither is seen).
  const beat = h('div', { class: 'beat', 'aria-hidden': 'true' });
  const beatWide = h('div', { class: 'beat wide', 'aria-hidden': 'true' });
  lightGlow(beat, beatWide);
  const title = h('h3', { class: 'title' });
  const meta = h('div', { class: 'meta' });
  const error = h('div', { class: 'error', role: 'status' });
  // What the player did by itself (paused with nobody listening, a track taken out of the loop), until a person acts.
  const notice = h('div', { class: 'player-note', role: 'status' });
  // A guest of a paused player, who has no key to resume it: that it plays here again when the music resumes (the
  // guest was told only "Paused · Nobody was listening", over a bar that said "In sync").
  const resumes = h('div', { class: 'player-note', role: 'status', hidden: true }, icon('play'), h('span'));
  // While the player is to stop when this track ends: said under the track, with the key that undoes it beside the
  // words (in the card's head beside the state, the words pushed the head's keys onto a second line on a phone, and
  // undoing it meant finding More).
  const stopWords = h('span');
  const keepPlaying = h('button', { class: 'key sm', type: 'button', 'data-act': 'keep-playing' });
  const stopNote = h(
    'div',
    { class: 'stop-note', role: 'status', hidden: true },
    icon('circle-stop'),
    stopWords,
    keepPlaying,
  );
  // Why there are no live updates, while there are none for a reason: in whole, where a touch screen shows it too.
  const liveNote = h('div', { class: 'live-note', role: 'status' });
  // Before the first state, while the live connection is being made: said where the track would be (a blank disc
  // over an empty card said nothing, beside an add card that looked ready).
  const connecting = h('div', { class: 'connecting', role: 'status' }, icon('loader-circle', 'spin'), h('span'));
  const fillBar = h('div', { class: 'fill' });
  const knob = h('div', { class: 'knob' });
  const tip = h('div', { class: 'tip', hidden: true });
  const bar = h('div', { class: 'track', role: 'slider', tabindex: '0', 'aria-valuemin': '0' }, fillBar, knob, tip);
  const now = h('span', { class: 'num' }, '0:00');
  const end = h('span', { class: 'num' }, '');
  const progress = h('div', { class: 'progress' }, bar, h('div', { class: 'times' }, now, end));
  // The main key holds its faces in one place (see draw), each shown in turn: Pause, Resume, Play, and while the track
  // gets ready no key at all but the state in quiet words.
  const pause = h('button', { class: 'key play-key faces', type: 'button', 'data-act': 'pause' });
  // In the main keys' blue while playing on is what there is to do next (listening.ts, mainKey). Pause is a plain key.
  const drawMain = () => pause.classList.toggle('primary', pageMain() === 'play');
  const skip = h('button', { class: 'key', type: 'button', 'data-act': 'skip' });
  const stop = h('button', { class: 'key', type: 'button', 'data-act': 'stop' });
  // Repeat says its mode in words where the row's other keys say theirs, its three faces in one place as the main
  // key's are: the key is as wide as its widest face, so it never sends itself onto a second row as the mode changes
  // (as a bare icon, off, the queue and one track differed by a small "1" and a tooltip).
  const repeat = h('button', { class: 'key faces', type: 'button', 'data-act': 'repeat' });
  // Listen here, for someone with no keys of the transport (a guest, a login that may only look) while a track plays
  // and this browser does not listen: the bar's own key's press (listening.ts), in the card's otherwise empty row.
  const listenKey = h(
    'button',
    { class: 'key primary', type: 'button', 'data-act': 'listen-card' },
    icon('headphones'),
    h('span', { class: 'label' }),
  );
  listenKey.onclick = () => pressListen();
  // The transport alone: removing the track without a play in the history waits in More, with words that say how it
  // differs from Skip (on a phone's row of icons it was a bare minus beside Stop, which nobody could read).
  const keys = h('div', { class: 'keys' }, pause, skip, stop, repeat, listenKey);
  // The heart beside the title: liking is about the track, not the player, so it is not among the keys.
  const like = h(
    'button',
    { class: 'key sm square quiet like-key', type: 'button', 'data-act': 'like' },
    icon('heart'),
  );
  const titleRow = h('div', { class: 'title-row' }, title, like);
  const info = h(
    'div',
    { class: 'info' },
    connecting,
    titleRow,
    meta,
    error,
    notice,
    resumes,
    stopNote,
    liveNote,
    progress,
    keys,
  );
  const body = h('div', { class: 'now' }, art, info);
  // The keys in the card's head: the lyrics (they open beside the player, or as a sheet on a phone). Quiet, as every
  // key in a card's head is.
  const lyricsKey = h(
    'button',
    {
      class: 'key sm quiet',
      type: 'button',
      'data-act': 'lyrics',
      'aria-expanded': 'false',
      'aria-controls': 'lyrics-view',
    },
    icon('mic-vocal'),
    h('span', { class: 'label' }),
  );
  // Opening looks the lyrics up first (LRCLIB may take a moment): the key is busy meanwhile, its icon turning; a lookup
  // that fails says why in a toast, as any key's refusal does.
  lyricsKey.onclick = () =>
    void act(lyricsKey, async () => {
      const mic = lyricsKey.firstElementChild;
      const turning = icon('loader-circle', 'spin');
      mic?.replaceWith(turning);
      try {
        await toggleLyrics();
      } finally {
        turning.replaceWith(mic ?? icon('mic-vocal'));
      }
    });
  whenLyricsChange(() => lyricsKey.setAttribute('aria-expanded', String(lyricsOpen())));
  // More for the playing track, as a list titled with it (stop after it, remove it).
  const moreKey = h(
    'button',
    { class: 'key sm square quiet', type: 'button', 'data-act': 'now-more', 'aria-haspopup': 'dialog' },
    icon('ellipsis'),
  );
  moreKey.onclick = () => nowMenu();
  const headKeys = h('div', { class: 'head-keys' }, lyricsKey, moreKey);
  const card = h(
    'section',
    { class: 'card', 'aria-labelledby': 'now-h' },
    h('div', { class: 'card-head' }, h('h2', { id: 'now-h' }, ''), pill, headKeys),
    body,
  );

  // Where a drag on the bar would seek to, shown in the tip while dragging.
  let dragging: number | null = null;
  // The server's time when the live connection went away while a state was shown: the clock stands there until the
  // connection is back (it counted on from a state that may be old, 0:40 to 0:55 over a server that had stopped).
  let frozenAt: number | null = null;
  // Brings the card back after Skip if no answer has done it by then.
  let skipTimer = 0;
  let drawnTrack: number | null | undefined;
  let drawnMode = '';

  const draw = () => {
    const player = state.player;
    const words = t();
    const playingTrack = player?.track ?? null;
    // Whether the live connection is away while the state shown may be old, and whether the keys may act (a state has
    // come, and the connection is up): away, the card says it reconnects, stands still and has its keys off.
    const away = liveAway(player, state.live);
    const ready = playerReady(player, state.live);
    // The clock stops where it is when the connection goes, and counts from the state that comes once it is back.
    if (away && frozenAt === null) frozenAt = live.now();
    if (!away) frozenAt = null;
    // The rainbow round the disc stops turning where it is meanwhile (style.css, .away).
    card.classList.toggle('away', away);
    // The keys in the head are about the track playing: with none, neither is there (Lyrics for no track, and More
    // offering to stop after it, were keys that did nothing).
    // The Lyrics key says its name, and is there only where lyrics are looked up (JUKECORD_LYRICS).
    (lyricsKey.querySelector('.label') as HTMLElement).textContent = words.lyrics;
    lyricsKey.hidden = !state.status?.lyrics || !playingTrack;
    // Off while the connection is away, as every key of the card: the lookup would go nowhere.
    setOff(lyricsKey, !ready);
    // The More key holds what changes the music: there for whoever may.
    moreKey.title = words.nowMore;
    moreKey.setAttribute('aria-label', words.nowMore);
    moreKey.hidden = !mayControl() || !playingTrack;
    setOff(moreKey, !ready);
    // To stop after this track: said under it while it is so, with the key that plays on after it for whoever may.
    stopNote.hidden = !player?.stopAfter || !playingTrack;
    stopWords.textContent = words.stopsAfter;
    keepPlaying.textContent = words.keepPlaying;
    keepPlaying.title = words.keepPlayingHint;
    keepPlaying.setAttribute('aria-label', words.keepPlayingHint);
    keepPlaying.hidden = !mayControl();
    setOff(keepPlaying, !ready);
    const mode = discMode(player);
    card.classList.toggle('playing', mode === 'playing');
    card.classList.toggle('paused', mode === 'paused');
    // The disc is rebuilt only when the track or the mode changes, so its spin is not restarted by every snapshot.
    const trackId = player?.track?.id ?? null;
    if (trackId !== drawnTrack || mode !== drawnMode) {
      fill(art, disc('lg', player?.track ?? null, mode), beat, beatWide);
      // The glow behind the disc takes the cover's colours.
      const cover = player?.track ? coverUrl(guild(), player.track) : null;
      art.style.setProperty('--cover', cover ? cssUrl(cover) : 'none');
      // And the card itself, whose light behind its glass is the cover's (style.css).
      card.style.setProperty('--cover', cover ? cssUrl(cover) : 'none');
      // Another track (not the first drawing): it comes in from below.
      if (drawnTrack !== undefined && trackId !== drawnTrack && trackId !== null) {
        body.classList.remove('leaving');
        flash(body, 'enter');
      }
      drawnTrack = trackId;
      drawnMode = mode;
    }
    // The state, as a coloured label with a dot.
    const status = player?.status ?? 'idle';
    const tone = { playing: 'play', paused: 'pause', loading: 'load', idle: 'idle' }[status];
    pill.className = `pill tone-${tone}`;
    // The card's title is the state itself, its lamp before it ("Now playing" beside "Playing" said it twice, and beside
    // "Paused" said two things): the separate label stays hidden.
    pill.hidden = true;
    // A fetch waiting for its turn among every server's fetches says so: "Getting ready" with no progress said nothing.
    const label =
      status === 'loading' && player?.waiting
        ? words.waitingTurn
        : status === 'loading' && player?.progress !== null && player?.progress !== undefined
          ? `${words.loading} ${Math.round(player.progress * 100)}%`
          : status === 'idle'
            ? words.idle
            : { playing: words.playing, paused: words.paused, loading: words.loading }[status];
    refill(pill, label, h('span', { class: 'dot' }), label);
    // Stopped, the head says so (its lamp unlit): "Now playing" over "Nothing is playing" said the opposite of the title
    // under it. Without a state, or with one that may be old (the connection away), the head says the connection's,
    // as the bar's label does and in its colours (ready.ts, headOf): connecting, or reconnecting (the colour of a
    // wait), or no live updates (refused for good, the colour of a problem). It said "Now playing" over a body saying
    // "Connecting", and "Playing" with its clock running while the bar said "Reconnecting".
    const head = headOf(player, state.live);
    const headWords = {
      refused: words.refused,
      connecting: words.connectingLive,
      reconnecting: words.reconnecting,
      stopped: words.stopped,
      player: label,
    }[head.says];
    const headTone = head.tone;
    refill(
      card.querySelector('#now-h') as HTMLElement,
      `${headTone}|${headWords}`,
      h('span', { class: `dot tone-${headTone}` }),
      headWords,
    );
    // The track. Everything below is redrawn only when what it shows changes (refill): the title link and the keys
    // must stay the same elements while snapshots arrive, or a click on them is lost.
    const track = player?.track ?? null;
    const by = addedBy(player?.addedBy ?? null, player?.addedByName ?? null);
    // No state yet: nothing to say of the player, whose state the head says is not known (connecting, or no live
    // updates); why, when there is a reason, under it (liveNote). The body said "Connecting" too, beside the head's
    // name and the bar's label. An empty heading is no heading: left out.
    title.hidden = !player;
    if (track) {
      // A link, but on a touch screen, where it is the card's words (titleOf).
      const linked = !touchScreen();
      refill(title, `${track.id}|${track.title}|${linked}`, titleOf(track));
      refill(
        meta,
        `${track.uploader}|${by}`,
        track.uploader ? h('span', null, icon('music-2'), track.uploader) : null,
        h('span', null, icon('users'), by),
      );
    } else if (!player) {
      refill(title, 'unknown');
      refill(meta, 'unknown');
    } else {
      // Nothing playing: with tracks waiting, the Play key starts them; with none, adding one plays it. Said to whoever
      // may change the music (a guest, and a login that may only look, were told to add a track they could not add);
      // the empty queue's own line under the add card leaves out the same advice (queueCard), so it is said once.
      const hint = !mayControl() ? '' : (state.queue?.items.length ?? 0) > 0 ? words.idleQueued : words.idleHint;
      refill(title, `idle|${words.idle}`, h('span', { class: 'muted' }, words.idle));
      refill(meta, `idle|${hint}`, hint ? h('span', null, hint) : null);
    }
    notice.hidden = !player?.notice;
    resumes.hidden = !resumesForGuest(state.me, player);
    (resumes.lastElementChild as HTMLElement).textContent = words.resumesHere;
    // Signed with the language too: switched, the line is said again in the new one.
    refill(
      notice,
      `${state.lang}|${player?.notice ?? ''}`,
      player?.notice ? icon('info') : null,
      player?.notice ? h('span', null, sayNotice(player.notice, state.lang)) : null,
    );
    error.hidden = !player?.error;
    refill(
      error,
      `${state.lang}|${player?.error ?? ''}`,
      player?.error ? icon('circle-alert') : null,
      // One sentence that names the track and says why ("Could not play Neon Rain because the site does not have it").
      player?.error ? sayFailure(player.error, state.lang) : null,
    );
    // Refused for good, or turned away for now (jukecord full): the reason, which the bar keeps in its title only.
    const why = liveWhy();
    liveNote.hidden = !why;
    // Connecting, with no reason to give: said where the track will be, its loader turning.
    connecting.hidden = Boolean(player) || state.live === 'refused' || Boolean(why);
    (connecting.lastElementChild as HTMLElement).textContent = words.connectingTo;
    liveNote.classList.toggle('refused', state.live === 'refused');
    refill(liveNote, why ?? '', why ? icon('wifi-off') : null, why ? h('span', null, why) : null);
    progress.hidden = !track;
    // The keys: play, pause or resume, skip, stop, repeat. Only those this person can press are drawn, as a guest has
    // none: whoever may change the music has them all; someone without the DJ role whose Skip is a vote has Skip
    // alone; someone who may only look has none. With nothing to play (no track, an empty queue) there are none either:
    // a disabled Play, the width of a phone's card, was the brightest thing on it and could not be pressed.
    const control = mayControl();
    const moving = status === 'playing' || status === 'loading';
    const queued = (state.queue?.items.length ?? 0) > 0;
    const keySet = transportKeys();
    // The key that has the keyboard focus now, to hand it on if it is not drawn any more (below); Listen here hands its
    // own on as it goes (to the bar's key).
    const focused =
      keys.contains(document.activeElement) && document.activeElement !== listenKey
        ? (document.activeElement as HTMLElement)
        : null;
    // With no keys of the transport, this browser's Listen key while a track plays and it does not listen yet (the bar's
    // own stands back meanwhile: cardOffersListen); once it listens the key goes, its focus handed to the bar's key,
    // which is back, saying it listens now.
    const offered = cardOffersListen();
    (listenKey.lastElementChild as HTMLElement).textContent = words.listenHere;
    // Going with the keyboard on it (its press made this browser listen), the focus goes to the bar's key, which the
    // bar's own drawing of the same change shows again just after this one.
    const handing = !offered && listenKey.contains(document.activeElement);
    setShown(listenKey, offered);
    // Off while the connection is away: the sound would be asked of a jukecord that does not answer.
    setOff(listenKey, !ready);
    if (handing)
      queueMicrotask(() =>
        document.querySelector<HTMLElement>('.listen [data-act="listen"]')?.focus({ preventScroll: true }),
      );
    keys.hidden = keySet === 'none' && !offered;
    // Skip alone (a vote), or Listen here alone, is a key with its words and its face at every width: the narrow cards'
    // row of bare icons is for the whole transport (style.css).
    keys.classList.toggle('alone', keySet === 'skip' || offered);
    for (const key of [pause, stop, repeat]) key.hidden = keySet !== 'all';
    skip.hidden = keySet === 'none';
    // While the track gets ready (waiting for its turn to download, or downloading) there is nothing to press: Pause
    // then only marked the track to start paused, which nothing showed (see pause.onclick). The card's head says the
    // state (waiting, or getting ready with how far); the main key is Play, turned off, its loader turning in place of
    // its icon: what comes once the track is ready, never the head's words again (it said "Getting ready" under a head
    // saying "Waiting to download", and under "Getting ready 42%" said it twice).
    const getting = status === 'loading';
    // The main key: Pause while the music plays, Resume while paused, Play with nothing playing, Play with its loader
    // while the track gets ready. Its four faces share one place, those not shown hidden in it, so the key is as wide as
    // its widest face whatever it says: Skip, Stop and Repeat after it stay put as the music pauses or gets ready
    // (Resume was 11 px wider than Pause, 14 in Korean, and moved them).
    const face = getting ? 'getting' : moving ? 'pause' : status === 'paused' ? 'resume' : 'play';
    drawMain();
    const faceWords = { pause: words.pause, resume: words.resume, play: words.play, getting: words.play };
    refill(
      pause,
      `${face}|${Object.values(faceWords).join('|')}`,
      ...(['pause', 'resume', 'play', 'getting'] as const).map((name) =>
        h(
          'span',
          // The faces not shown are hidden from screen readers too: the key's name is the one it shows.
          { class: 'face', 'aria-hidden': name === face ? null : 'true' },
          // The loader turns only while it is seen.
          name === 'getting'
            ? icon('loader-circle', name === face ? 'spin' : '')
            : icon(name === 'pause' ? 'pause' : 'play'),
          faceWords[name],
        ),
      ),
    );
    // The listening bar's key keeps its own look while the track gets ready (style.css); the main key is a key turned
    // off, as any (below).
    pause.classList.toggle('getting', getting);
    // Nothing to press, said to screen readers as a busy key's is (aria-disabled keeps the keyboard's focus on it, where
    // disabled would drop it, and it is a key again once the track plays); a press under way (act()) sets and clears it
    // itself.
    if (!pause.classList.contains('busy')) {
      if (getting) pause.setAttribute('aria-disabled', 'true');
      else pause.removeAttribute('aria-disabled');
    }
    // A key turned off with the focus on it hands it to the main key, or with that off too, to the add field.
    const addField = document.getElementById('add-input');
    // With nothing playing, the key starts the queue (when there is one); before the first state, and while the
    // connection is away, it waits.
    setOff(pause, !ready || !control || (!track && !queued), addField);
    // Skip, or a vote to skip for someone without the DJ role where Skip is one. Beside the word the key says the vote
    // and its count ("votes 1/2", "voted 1/2" once the person's vote is in): always to the people it is a vote for,
    // and to everyone while one is under way. The count stays when a narrow row of keys shows their icons alone.
    const votes = state.votes;
    const counting = votes.on && Boolean(track) && (votes.votes > 0 || votes.voted || skipIsVote());
    const count = counting ? words.votesCount(votes.votes, votes.needed, votes.voted) : '';
    refill(
      skip,
      `${words.skip}|${count}`,
      icon('skip-forward'),
      h('span', { class: 'label' }, words.skip),
      // "Skip · voted 1/2": the key's word and the vote's count apart by a dot (run on, "Skip vote cast 1/2" read as one
      // phrase); the dot goes with the word where a narrow row shows the icon and the count alone (style.css).
      counting ? h('span', { class: 'votes-dot', 'aria-hidden': 'true' }, '·') : null,
      counting ? h('span', { class: 'votes num', 'aria-hidden': 'true' }, count) : null,
    );
    // Its name says the same in words, the count too ("1/2" is read out as a half).
    skip.title = skipTitle();
    skip.setAttribute('aria-label', skip.title);
    // A vote cast shows as a key that is on, as Repeat on does (the count's words alone changed by a letter or two):
    // it stays cast until the track goes, a second press changing nothing. A Skip that is no vote has no such state.
    if (skipIsVote()) skip.setAttribute('aria-pressed', String(votes.voted));
    else skip.removeAttribute('aria-pressed');
    setOff(skip, !ready || !maySkip() || !track, pause, addField);
    refill(stop, words.stop, icon('square'), h('span', { class: 'label' }, words.stop));
    stop.title = words.stop;
    setOff(stop, !ready || !control || !track, pause, addField);
    const mode2 = player?.repeat ?? 'off';
    // Its three faces, the one in use shown: its icon (the "1" of one track) and its mode in short words, which a
    // narrow row of bare icons leaves out as it does the other keys' (style.css hides each .label).
    refill(
      repeat,
      `${mode2}|${Object.values(words.repeatShort).join('|')}`,
      ...(['off', 'queue', 'track'] as const).map((name) =>
        h(
          'span',
          { class: 'face', 'aria-hidden': name === mode2 ? null : 'true' },
          icon(name === 'track' ? 'repeat-1' : 'repeat'),
          h('span', { class: 'label' }, words.repeatShort[name]),
        ),
      ),
    );
    repeat.setAttribute('aria-pressed', String(mode2 !== 'off'));
    // Its name in whole words, to the pointer and to screen readers ("Repeat the queue").
    const repeatLabel = { off: words.repeatOff, track: words.repeatTrack, queue: words.repeatQueue }[mode2];
    repeat.title = repeatLabel;
    repeat.setAttribute('aria-label', repeatLabel);
    setOff(repeat, !ready || !control, pause, addField);
    // The key with the focus is not drawn any more (the queue ran out under Stop, say): the focus goes to the first key
    // still drawn and on, else to the add field, never to the page.
    if (focused && focused.getClientRects().length === 0) {
      const next = [pause, skip, stop, repeat].find((key) => !key.hidden && !key.disabled) ?? addField;
      next?.focus({ preventScroll: true });
    }
    bar.setAttribute('aria-disabled', String(!ready || !control || !track || status === 'loading'));
    bar.setAttribute('aria-label', words.seekLabel);
    // Only for a login that may like: a guest has no likes (as it has no keys), and a login that may only look (a View
    // link) had a dim heart it could not press.
    like.hidden = !track || state.me?.kind === 'guest' || !mayLike();
    like.title = words.like;
    like.setAttribute('aria-label', words.like);
    like.setAttribute('aria-pressed', String(track !== null && isLiked(track.id)));
    setOff(like, !ready);
    tick();
  };

  // Moves the bar and the time; called four times a second while playing.
  const tick = () => {
    const player = state.player;
    if (!player?.track) return;
    const duration = player.durationMs ?? player.track.durationMs ?? 0;
    // Standing still while the connection is away (frozenAt), counting on from the snapshot otherwise.
    const at = dragging ?? (frozenAt === null ? placeNow(player, live.now()) : positionNow(player, frozenAt));
    const ratio = duration > 0 ? Math.min(1, at / duration) : 0;
    fillBar.style.width = `${ratio * 100}%`;
    knob.style.left = `${ratio * 100}%`;
    now.textContent = clock(at);
    end.textContent = duration ? clock(duration) : '';
    bar.setAttribute('aria-valuemax', String(Math.round(duration / 1000)));
    bar.setAttribute('aria-valuenow', String(Math.round(at / 1000)));
    bar.setAttribute('aria-valuetext', `${clock(at)} / ${clock(duration)}`);
    bar.style.setProperty('--track-w', `${bar.clientWidth}px`);
  };

  // Seeking: a click or a drag on the bar, arrow keys on the focused bar.
  const ratioAt = (event: PointerEvent) => {
    const box = bar.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
  };
  const duration = () => state.player?.durationMs ?? state.player?.track?.durationMs ?? 0;
  drawPlaceWith(tick);
  bar.onpointerdown = (event) => {
    if (bar.getAttribute('aria-disabled') === 'true') return;
    bar.setPointerCapture(event.pointerId);
    dragging = ratioAt(event) * duration();
    tick();
  };
  bar.onpointermove = (event) => {
    const at = ratioAt(event) * duration();
    tip.hidden = false;
    tip.style.left = `${ratioAt(event) * 100}%`;
    tip.textContent = clock(at);
    if (dragging !== null) {
      dragging = at;
      tick();
    }
  };
  bar.onpointerleave = () => {
    tip.hidden = true;
  };
  // A touch drag the browser turned into a scroll: the bar lets go instead of staying stuck where it was.
  bar.onpointercancel = () => {
    dragging = null;
    tip.hidden = true;
    tick();
  };
  bar.onpointerup = () => {
    if (dragging === null) return;
    const target = dragging;
    dragging = null;
    tip.hidden = true;
    seekTo(target);
  };
  bar.onkeydown = (event) => {
    if (bar.getAttribute('aria-disabled') === 'true' || !state.player) return;
    const step = event.key === 'ArrowRight' ? 10_000 : event.key === 'ArrowLeft' ? -10_000 : 0;
    if (!step) return;
    event.preventDefault();
    seekTo(placeNow(state.player, live.now()) + step);
  };

  pause.onclick = () => {
    const status = state.player?.status ?? 'idle';
    // The track getting ready: nothing to pause yet, the key at work (see draw).
    if (status === 'loading') return;
    // Paused or idle: play on (or start the queue). Playing: pause. Drawn again once answered: the press's busy look
    // gone, the key shows whether the track is getting ready by then (starting the queue gets one ready).
    void act(pause, () =>
      status === 'paused' || status === 'idle' ? api.resume(guild()) : api.pause(guild()),
    ).finally(draw);
  };
  skip.onclick = () => {
    // A press while the last skip is under way asks nothing more (act() would refuse it): nor does the card move, or the
    // track sliding out would come back before the first skip's answer.
    if (skip.classList.contains('busy')) return;
    // The track slides out to the right while the next one is asked for. The card does not wait for the answer to come
    // back: a slow one (seconds, while jukecord is busy) would leave it empty all that time. A vote does not move it:
    // the track stays until the votes are enough.
    if (moving() && mayControl()) {
      body.classList.add('leaving');
      window.clearTimeout(skipTimer);
      skipTimer = window.setTimeout(() => body.classList.remove('leaving'), 900);
    }
    void skipOrVote(skip).finally(() => {
      // Nothing came to replace it (the end of the queue, a refusal): the card shows what it has again.
      window.setTimeout(() => body.classList.remove('leaving'), 400);
    });
  };
  stop.onclick = () => void act(stop, () => api.stop(guild()));
  like.onclick = () => {
    const track = state.player?.track;
    if (track) void toggleLike(track);
  };
  // Plays on after this track after all.
  keepPlaying.onclick = () => void act(keepPlaying, () => api['stop-after'](guild(), false));
  repeat.onclick = () => {
    // Off, then the queue, then this track, then off again: the order music players use.
    const next = { off: 'queue', queue: 'track', track: 'off' } as const;
    void act(repeat, () => api.repeat(guild(), next[state.player?.repeat ?? 'off']));
  };

  watch(
    ['player', 'lang', 'guild', 'me', 'queue', 'live', 'liveWaiting', 'status', 'votes', 'liked', 'listening'],
    draw,
  );
  // Words typed in the add field make Add the page's main key: nothing else of this card changes with them.
  watch(['typed', 'onPlayer'], drawMain);
  draw();
  // The moving parts move only while playing.
  window.setInterval(() => {
    if (state.player?.status === 'playing' && dragging === null) tick();
  }, 250);
  window.addEventListener('resize', () => tick());
  return card;
}

// The playing card's More menu, as a list titled with the track, as a queued track's is: what can be done to the track,
// for whoever may change the music (its key is there only for them): stop after it (pressed again, play on after it),
// and remove it without a play in the history. Inviting someone to listen is not about the track: it lives beside the
// people listening, and in the menu. A choice acts only on the track the list was opened for: another one may be
// playing by the time it is pressed.
function nowMenu(): void {
  const words = t();
  const track = state.player?.track;
  if (!track) return;
  const box = h('div', { class: 'menu-list' });
  const dialog = menuDialog(track.title, box);
  // Whether the list's track is still the one playing.
  const still = () => state.player?.track?.id === track.id;
  const stopAfter = h(
    'button',
    {
      class: 'choice',
      type: 'button',
      'aria-pressed': String(Boolean(state.player?.stopAfter)),
      dataset: { choice: 'stop-after' },
    },
    icon('circle-stop'),
    // With what tells it from Stop under its name, as Remove has what tells it from Skip: the list's rows alike, each
    // first line where the other's is (beside a row of one line the rows stood 46, then 42 px apart).
    h(
      'span',
      { class: 'grow' },
      h('span', { class: 'choice-name' }, words.stopAfter),
      h('span', { class: 'choice-hint' }, words.stopAfterHint),
    ),
    icon('check', 'check'),
  );
  stopAfter.onclick = () => {
    dialog.close();
    if (still()) void act(null, () => api['stop-after'](guild(), !state.player?.stopAfter));
  };
  // Gone for everyone like a skip, and kept out of the history (and out of a looping queue): what tells it from Skip
  // is said under its name. Last and in the colour of what cannot be undone, as a queued track's Remove is.
  const drop = h(
    'button',
    { class: 'choice text-bad', type: 'button', dataset: { choice: 'drop' } },
    icon('circle-minus'),
    h(
      'span',
      { class: 'grow' },
      h('span', { class: 'choice-name' }, words.drop),
      h('span', { class: 'choice-hint' }, words.dropHint),
    ),
  );
  drop.onclick = () => {
    dialog.close();
    if (still()) void act(null, () => api['remove-current'](guild()));
  };
  // Where it plays from, before Remove (which stays last, in its colour).
  fill(box, stopAfter, sourceChoice(track, dialog, true), drop);
}

/** Autoplay's three modes to choose from, each with what it does; the one in use marked. */
export function autoplayDialog(): void {
  const words = t();
  const mode = state.player?.autoplay ?? 'off';
  const box = h('div', { class: 'menu-list' });
  const dialog = menuDialog(words.autoplay, box);
  const option = (value: Player['autoplay'], label: string, hint: string) => {
    const button = h(
      'button',
      { class: 'choice', type: 'button', 'aria-current': String(value === mode), dataset: { mode: value } },
      h(
        'span',
        { class: 'grow' },
        h('span', { class: 'choice-name' }, label),
        h('span', { class: 'choice-hint' }, hint),
      ),
      icon('check', 'check'),
    );
    button.onclick = () => {
      dialog.close();
      if (value !== mode) void act(null, () => api.autoplay(guild(), value));
    };
    return button;
  };
  fill(
    box,
    option('off', words.autoplayOff, words.autoplayOffHint),
    option('history', words.autoplayHistory, words.autoplayHistoryHint),
    option('related', words.autoplayRelated, words.autoplayRelatedHint),
    // With a repeat on, the queue never runs out, so autoplay has nothing to do: said, not hidden.
    state.player && state.player.repeat !== 'off'
      ? h('p', { class: 'choice-note' }, icon('info', 'note-icon'), h('span', null, words.autoplayRepeat))
      : null,
  );
}

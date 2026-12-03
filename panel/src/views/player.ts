/**
 * The player screen's cards: what plays now (the disc, the progress bar, the keys), the queue, adding tracks, the
 * voice channel with who listens in browsers, and what played recently.
 *
 * Each card builds its elements once and redraws only the parts that change, when the state it watches changes.
 * The progress bar moves on a 4-per-second timer only while something plays; nothing moves while idle or paused.
 */

import { sayError, sayFailure, sayNotice, translate } from '../../../src/core/say.ts';
import { SOUND_PRESETS } from '../../../src/core/sound.ts';
import {
  ApiError,
  api,
  coverUrl,
  type HistoryEntry,
  type Listener,
  type Player,
  type PlaylistFile,
  type QueueItem,
  type SearchResult,
  searchCoverUrl,
  type Track,
} from '../api.ts';
import { ONE_COLUMN } from '../columns.ts';
import {
  avatarUrl,
  cssUrl,
  face,
  fill,
  h,
  icon,
  keepingFocus,
  refill,
  setAttr,
  setOff,
  setWords,
  subLine,
} from '../dom.ts';
import type { IconName } from '../icons.ts';
import { listenInCard, type MainKey, mainKey, pressListen, resumesForGuest } from '../listening.ts';
import type { Live } from '../live.ts';
import { browserPlatform, commandKey, headOf, liveAway, playerReady } from '../ready.ts';
import { placeRows } from '../rows.ts';
import {
  isLiked,
  keep,
  liveWhy,
  lookOnlyWhy,
  mayControl,
  maySkip,
  positionNow,
  skipIsVote,
  skipTitle,
  state,
  t,
  update,
  watch,
} from '../state.ts';
import { clock, lengthText, rounded } from '../time.ts';
import { fadeEdges, keepReachable } from '../ui/fade.ts';
import { askDialog, confirmDialog, menuDialog, messageOf, missing, problem, showDialog, toast } from '../ui/layers.ts';
import { inviteDialog, mayInvite } from './invite.ts';
import { lightGlow } from './light.ts';
import { lyricsOpen, toggleLyrics, whenLyricsChange } from './lyrics.ts';

/** A disc: the track's picture in the middle, the rainbow rim while playing, white when paused. */
export function disc(size: 'lg' | 'sm', track: Track | null, mode: 'playing' | 'paused' | 'idle'): HTMLElement {
  // The cover from jukecord's own address (see coverUrl).
  const cover = track ? coverUrl(guild(), track) : null;
  const picture = cover ? h('img', { src: cover, alt: '', loading: 'lazy', decoding: 'async' }) : null;
  if (picture) picture.onerror = () => picture.remove();
  return h(
    'div',
    { class: `disc ${size === 'sm' ? 'sm' : ''} ${mode}`.trim(), 'aria-hidden': 'true' },
    h('div', { class: 'spinner' }, h('div', { class: 'label' }, picture)),
    h('div', { class: 'hole' }),
  );
}

/** A row's album: the cover in its case, and the disc half out of it with the cover again on its label. */
export function album(track: Track): HTMLElement {
  // The cover from jukecord's own address (see coverUrl).
  const cover = coverUrl(guild(), track);
  const picture = cover ? h('img', { src: cover, alt: '', loading: 'lazy', decoding: 'async' }) : null;
  const vinyl = h('div', { class: 'vinyl' });
  const box = h('div', { class: 'case' }, picture ?? h('span', { class: 'note' }, icon('music-2')));
  if (picture) {
    // The label shows the same picture once it has loaded; a picture that fails leaves the case's note.
    picture.onload = () => vinyl.style.setProperty('--cover', cssUrl(picture.currentSrc || picture.src));
    picture.onerror = () => {
      picture.remove();
      box.append(h('span', { class: 'note' }, icon('music-2')));
    };
  }
  return h('div', { class: 'album', 'aria-hidden': 'true' }, box, vinyl);
}

/** Whether the panel moves: the menu's motion setting, and the system's own wish for less motion. */
export function moving(): boolean {
  return state.motion && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Plays a one-off animation on an element (a class its CSS animates), and takes the class away when it ends. */
export function flash(element: HTMLElement, name: string): void {
  if (!moving()) return;
  element.classList.remove(name);
  // Reading the layout restarts the animation when the class was there already.
  void element.offsetWidth;
  element.classList.add(name);
  const done = (event: Event) => {
    // Only the element's own animation ends it, not one of a row inside it.
    if (event.target !== element) return;
    element.classList.remove(name);
    element.removeEventListener('animationend', done);
  };
  element.addEventListener('animationend', done);
}

// The disc's mode from the player's status.
function discMode(player: Player | null): 'playing' | 'paused' | 'idle' {
  if (player?.status === 'playing') return 'playing';
  if (player?.status === 'paused') return 'paused';
  return 'idle';
}

/**
 * Runs an action from a key: the key is busy meanwhile, and a refusal shows as a toast. Busy is said (aria-disabled,
 * the busy look) and presses meanwhile do nothing, but the key is not disabled: a disabled key drops the keyboard
 * focus to the page, and Enter on Pause, Skip or a row's Play now left the keyboard nowhere.
 */
export async function act<T>(button: HTMLButtonElement | null, run: () => Promise<T>): Promise<T | undefined> {
  // A press while the key's last one is under way asks nothing more.
  if (button?.classList.contains('busy')) return undefined;
  // aria-disabled set by someone else (a key done with) stays as it was afterwards.
  const before = button?.getAttribute('aria-disabled') ?? null;
  if (button) {
    button.classList.add('busy');
    button.setAttribute('aria-disabled', 'true');
  }
  try {
    return await run();
  } catch (error) {
    problem(error);
    return undefined;
  } finally {
    if (button) {
      button.classList.remove('busy');
      // Held while the connection is away (dom.ts setOff), it says that it is off until it is on again.
      if (before === null && button.dataset.held === undefined) button.removeAttribute('aria-disabled');
      else button.setAttribute('aria-disabled', before ?? 'true');
    }
  }
}

// The server shown (the panel only draws cards once one is chosen).
function guild(): string {
  return state.guild?.id ?? '';
}

/**
 * Draws a key or leaves it out: what a login cannot press, or what does nothing here, is not drawn (a dim key promises
 * what it cannot do). Left out with the keyboard's focus on it (in it, for a field), it hands the focus to the first of
 * `instead` that can take it, as a key turned off does (dom.ts setOff), never to the page.
 */
export function setShown(key: HTMLElement, shown: boolean, ...instead: (HTMLElement | null | undefined)[]): void {
  // Whether this change takes the focus away (not one it had lost already).
  const losing = !shown && !key.hidden && key.contains(document.activeElement);
  key.hidden = !shown;
  if (!losing) return;
  const next = instead.find(
    (element): element is HTMLElement =>
      element instanceof HTMLElement && !(element as HTMLButtonElement).disabled && element.getClientRects().length > 0,
  );
  next?.focus({ preventScroll: true });
}

/**
 * Presses Skip: the track goes, or (without the DJ role, where Skip is a vote) the vote is cast and a toast says how it
 * stands. Returns whether the track went, as far as this answer says (undefined when refused).
 */
export async function skipOrVote(button: HTMLButtonElement | null): Promise<boolean | undefined> {
  // The track shown now: pressed together with others, the press does not go on to the next one.
  const track = state.player?.track?.id;
  const id = guild();
  const answer = await act(button, () => api.skip(id, track));
  if (!answer) return undefined;
  if (answer.votes) {
    // The vote is in: Skip says "voted" at once, before the live update that says the same to every page of theirs.
    if (state.guild?.id === id) update({ votes: { on: true, ...answer.votes, voted: true } });
    // A vote cast is something done (no colour): the pause amber read as the music paused.
    toast(t().votedToSkip(answer.votes.votes, answer.votes.needed), 'done', 'skip-forward');
  }
  return answer.votes === null;
}

// ---- going to another place in the track ----
// The place last asked for, by the bar or the arrow keys, and when: what is shown, and what the next step counts from,
// until jukecord's own answer has come. jukecord runs seeks close together as one, 400 ms apart, so four presses of an
// arrow in a row each counted from where the track had been, and went 10 seconds in all.
let asked: { track: number; ms: number; at: number } | null = null;
// How long the place asked for is shown: past the wait of jukecord's own and the way there and back.
const ASKED_MS = 1200;
// The seeks of a held arrow go out at most this often (the browser repeats the key some thirty times a second).
const SEEK_EVERY_MS = 250;
let sentAt = Number.NEGATIVE_INFINITY;
let sending = 0;
// Draws the bar at the place asked for, playing or paused (the playing card, once it is made).
let drawPlace: () => void = () => {};

// How long the track is, as far as is known (0: not known).
const lengthOf = (player: Player): number => player.durationMs ?? player.track?.durationMs ?? 0;

/** Where the player is: the place just asked for while it is new, else what jukecord last said, counted on. */
export function placeNow(player: Player, serverNow: number): number {
  const since = performance.now() - (asked?.at ?? 0);
  if (!asked || asked.track !== player.track?.id || since > ASKED_MS) return positionNow(player, serverNow);
  // It moves on from there as the music does, to the track's end at most.
  const at = asked.ms + (player.status === 'playing' ? since : 0);
  return Math.min(at, lengthOf(player) || at);
}

/** Goes to a place in the track: shown at once, and asked of jukecord, the newest place alone where many come together. */
export function seekTo(ms: number): void {
  const player = state.player;
  const id = guild();
  if (!player?.track) return;
  const track = player.track.id;
  const most = lengthOf(player);
  asked = { track, ms: Math.max(0, Math.round(most > 0 ? Math.min(ms, most) : ms)), at: performance.now() };
  drawPlace();
  // One waits to go already: it takes the newest place with it.
  if (sending) return;
  sending = window.setTimeout(
    () => {
      sending = 0;
      // Another track, or another server, by now: the place was not for it.
      if (!asked || asked.track !== state.player?.track?.id || id !== guild()) return;
      sentAt = performance.now();
      const { ms: target } = asked;
      void act(null, () => api.seek(id, target)).then((answer) => {
        // Refused: the track is where it was, and is shown there.
        if (answer !== undefined) return;
        asked = null;
        drawPlace();
      });
    },
    Math.max(0, sentAt + SEEK_EVERY_MS - performance.now()),
  );
}

/** The tracks this login liked, asked again (when the panel opens, after a reconnection, on another server). */
export async function refreshLikes(): Promise<void> {
  const id = guild();
  // A guest of a listening link has no likes: jukecord refuses it them, and the panel shows it none.
  if (!id || state.me?.kind === 'guest') return;
  try {
    const liked = await api.likes(id);
    if (state.guild?.id === id) update({ liked });
  } catch {
    // Kept as they were: the hearts say what was known, and the next refresh tries again.
  }
}

/**
 * Likes a track, or takes the like back: on the page at once (every heart of the track fills or empties), then asked
 * of jukecord; a refusal puts the hearts back and says why.
 */
export async function toggleLike(track: Track): Promise<void> {
  const before = state.liked ?? [];
  const liked = before.some((entry) => entry.track.id === track.id);
  update({
    liked: liked ? before.filter((entry) => entry.track.id !== track.id) : [{ track, likedAt: Date.now() }, ...before],
  });
  try {
    if (liked) await api.unlike(guild(), track.id);
    else await api.like(guild(), track.id);
  } catch (error) {
    update({ liked: before });
    problem(error);
  }
}

// Whether this login may like (a token that may only look may not).
function mayLike(): boolean {
  return Boolean(state.me) && state.me?.scope !== 'read';
}

// A heart that likes a track (pressed: liked), small for rows; none for a login that may not like (it had one, dim).
function heartKey(track: Track): HTMLButtonElement | null {
  if (!mayLike()) return null;
  const words = t();
  const heart = h(
    'button',
    {
      class: 'key sm square quiet like-key',
      type: 'button',
      title: words.like,
      'aria-label': words.like,
      'aria-pressed': String(isLiked(track.id)),
      dataset: { key: 'like' },
    },
    icon('heart'),
  );
  heart.onclick = () => void toggleLike(track);
  return heart;
}

// "added by Alice" / "added by the host" / "added by Autoplay" (autoplay's rows carry "autoplay" for who added them).
function addedBy(id: string | null, name: string | null): string {
  if (id === 'autoplay') return t().byAutoplay;
  return id ? t().addedBy(name ?? id) : t().byHost;
}

// Who added a track, in a row's line: "by Alice" (in Korean the name first already), first after a mark like "Next",
// so the room a phone's row lacks is taken from the time and the length, never from the person, who is the point of
// the line (at the line's end "added by the ..." lost the name on every phone and tablet).
function rowBy(id: string | null, name: string | null): HTMLElement {
  const words = t();
  const text = id === 'autoplay' ? words.rowByAutoplay : id ? words.rowBy(name ?? id) : words.rowByHost;
  return h('span', { class: 'by' }, text);
}

// Whether the pointer is a finger (a phone, a tablet): a row is pressed whole there, never a few words of it.
function touchScreen(): boolean {
  return window.matchMedia('(pointer: coarse)').matches;
}

/**
 * A track's title in a row or on the playing card: a link to where it plays from, but on a touch screen the row's words
 * (a finger aiming at the row met a link 15 px high that left jukecord), for every login: a row menu, where there is
 * one, has "Open the source" instead. A guest's rows and a View link's have none, and their titles were those links.
 */
function titleOf(track: Track): HTMLElement {
  if (touchScreen()) return h('span', null, track.title);
  return h('a', { href: track.url, target: '_blank', rel: 'noopener noreferrer' }, track.title);
}

// "Open the source" in a menu titled with a track: its page where it plays from, in a new tab, as its title's link
// opens it with a mouse. The menu closes once the link has been followed. `site`: the site's name under the words, in
// a list whose choices each have a line under their name (the playing card's More), so every row's first line stands
// where the others' do.
function sourceChoice(track: Track, dialog: { close: () => void }, site = false): HTMLElement {
  const words = t().openSource;
  const link = h(
    'a',
    { class: 'choice', href: track.url, target: '_blank', rel: 'noopener noreferrer', dataset: { choice: 'source' } },
    icon('external-link'),
    site
      ? h(
          'span',
          { class: 'grow' },
          h('span', { class: 'choice-name' }, words),
          h('span', { class: 'choice-hint' }, siteOf(track.url)),
        )
      : h('span', { class: 'grow' }, words),
  );
  // After the press (a link taken out of the page before its own default action is still followed, but the next turn
  // leaves no doubt).
  link.onclick = () => window.setTimeout(() => dialog.close(), 0);
  return link;
}

// The site an address is on, as people say it ("youtube.com", not "www.youtube.com"), or the address itself.
function siteOf(address: string): string {
  try {
    return new URL(address).hostname.replace(/^(www|m)\./, '');
  } catch {
    return address;
  }
}

/** "3 min ago", "yesterday". */
export function ago(at: number): string {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) return t().justNow;
  if (minutes < 60) return t().minutesAgo(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t().hoursAgo(hours);
  return t().daysAgo(Math.floor(hours / 24));
}

/**
 * The playing card's keys of the transport for this login: all of them for whoever may change the music, Skip alone for
 * someone without the DJ role whose Skip is a vote, none for a guest or a login that may only look, and none with
 * nothing to play (no track, an empty queue) or no state yet.
 */
function transportKeys(): 'all' | 'skip' | 'none' {
  const player = state.player;
  const track = player?.track ?? null;
  const queued = (state.queue?.items.length ?? 0) > 0;
  if (state.me?.kind === 'guest' || !player || (!track && !queued)) return 'none';
  if (mayControl()) return 'all';
  return maySkip() && track ? 'skip' : 'none';
}

/**
 * Whether the playing card offers this browser's Listen key (listening.ts listenInCard): to whoever has no keys of the
 * transport there, while a track plays and this browser does not listen yet. The listening bar's own key stands back
 * meanwhile (two blue "Listen here" keys a screen apart said one thing twice).
 */
export function cardOffersListen(): boolean {
  return listenInCard(transportKeys() !== 'none', state.listening, state.player);
}

/** Which of the player's page's keys is the main one now (listening.ts, mainKey), for this login and this browser. */
export function pageMain(listening = state.listening): MainKey | null {
  return mainKey({
    onPlayer: state.onPlayer,
    player: state.player,
    queued: state.queue?.items.length ?? 0,
    control: mayControl(),
    typed: state.typed,
    listening,
  });
}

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
  drawPlace = tick;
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

/** The queue, with its tools, search and the rows. */
export function queueCard(): HTMLElement {
  const count = h('span', { class: 'count' });
  const search = h('input', { type: 'search', autocomplete: 'off' });
  // A key that clears the search, shown while there is one (the browser's own is hidden: Firefox has none).
  const clearSearch = h(
    'button',
    { class: 'key sm square quiet field-clear', type: 'button', hidden: true },
    icon('x'),
  );
  const searchField = h('label', { class: 'field head-search' }, icon('search'), search, clearSearch);
  // The search's words in whole where they fit in the field, else short ("Search": on a phone's head, beside Shuffle
  // and the tools, "Search the queue" was cut to "Search the queu"); its name for screen readers is whole either way.
  // Measured in the field's own font, again whenever the field's width changes.
  let pen: CanvasRenderingContext2D | null = null;
  const fitSearchWords = () => {
    const words = t();
    const style = getComputedStyle(search);
    const room = search.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
    pen ??= document.createElement('canvas').getContext('2d');
    if (pen) pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    // Not laid out yet (a hidden card), or no way to measure: the whole words.
    const fits = !pen || room <= 0 || pen.measureText(words.searchQueue).width <= room;
    search.placeholder = fits ? words.searchQueue : words.searchQueueShort;
  };
  new ResizeObserver(fitSearchWords).observe(search);
  // A font coming in (the words measured in the one standing in for it) measures them again.
  document.fonts.addEventListener('loadingdone', fitSearchWords);
  const tool = (name: Parameters<typeof icon>[0], act: string) =>
    h('button', { class: 'key sm quiet', type: 'button', 'data-act': act }, icon(name), h('span', { class: 'label' }));
  const shuffle = tool('shuffle', 'shuffle');
  // Puts the queue in turns, by person, once (beside Shuffle, the other key that reorders the whole queue).
  const turns = tool('users', 'turns');
  const dedupe = tool('list-x', 'dedupe');
  const save = tool('save', 'save');
  const load = tool('folder-open', 'load');
  const clear = tool('trash-2', 'clear');
  clear.classList.add('bad');
  // Narrow cards (phones): Shuffle keeps its place and the other tools (and autoplay's key) open from this key as a
  // list.
  const toolsMore = h(
    'button',
    { class: 'key sm square quiet tools-more', type: 'button', 'data-act': 'queue-tools' },
    icon('ellipsis'),
  );
  const list = h('ol', { class: 'list scroll queue-list', 'aria-live': 'off' });
  // Its rows fade out at an edge with more beyond it (a sliver of a cover at its foot read as a mistake).
  fadeEdges(list);
  // Within the keyboard's reach while its rows' keys are off (the connection away) and their titles are words.
  keepReachable(list);
  // The queue's tools: none for a guest, who can change nothing.
  const tools = h('div', { class: 'tools' }, shuffle, turns, dedupe, save, load, clear, toolsMore);
  // What happens when the queue runs out, beside its title: the mode in words, and a list of the three to choose from.
  const autoKey = h(
    'button',
    // Small and quiet, as the head's other keys, the search field beside it of the same height.
    { class: 'key sm quiet autoplay-key', type: 'button', 'data-act': 'autoplay', 'aria-haspopup': 'dialog' },
    icon('infinity'),
    h('span', { class: 'label' }),
  );
  const card = h(
    'section',
    { class: 'card fill', 'aria-labelledby': 'queue-h' },
    // Its lines are chosen by the card's width alone, never by the length of its words (style.css, .queue-head).
    h(
      'div',
      { class: 'card-head queue-head' },
      h('h2', { id: 'queue-h' }, h('span', { class: 'name' }), count),
      autoKey,
      searchField,
      tools,
    ),
    list,
  );
  const drawAutoplay = () => {
    const words = t();
    // Off while there is no state or the connection is away, as every key that acts on the player.
    setOff(autoKey, !playerReady(state.player, state.live));
    const mode = state.player?.autoplay ?? 'off';
    const label = words.autoplayKey[mode] ?? words.autoplay;
    (autoKey.querySelector('.label') as HTMLElement).textContent = label;
    autoKey.title = label;
    autoKey.setAttribute('aria-label', label);
    autoKey.classList.toggle('on', mode !== 'off');
    // Only for whoever may change the music, as the queue's other tools (a login that may only look had it dim), and
    // once the player's state says which mode is on.
    autoKey.hidden = !mayControl() || !state.player;
  };
  autoKey.onclick = () => autoplayDialog();
  watch(['player', 'lang', 'guild', 'me', 'live'], drawAutoplay);
  drawAutoplay();

  // Long queues draw their first rows only, a hundred more at each press of the last row's key: a thousand rows
  // rebuilt on every change would hold a phone still for seconds.
  const PAGE = 100;
  let shownLimit = PAGE;

  // Dragging a row by its grip: which item, and where it would land.
  let dragged: QueueItem | null = null;
  // The place last asked for a row with Alt and an arrow, and when.
  let stepped: { id: number; index: number; at: number } | null = null;
  // The items drawn last time (null before the first state, and again after a server switch), so a row that is new
  // can slide in.
  let drawnIds: Set<number> | null = null;
  // The search the rows were last drawn for: rows glide only from one unfiltered drawing to the next (the rows of a
  // search that ends are not where they were drawn, and would glide over each other).
  let drawnQuery = '';
  // The rows drawn now, by item: each row, what it shows apart from its place (it is made again when that changes),
  // and the item it is for as last drawn (its drag and Alt+arrow read its place from here: a move changes the places of
  // rows that are not made again). Rows are kept and moved, never made again for a change that is not theirs.
  const drawnRows = new Map<number, { element: HTMLElement; sign: string; item: QueueItem }>();
  // What the list showed last, in a few words (its rows and their places, or its message): a queue message that changes
  // nothing of it (a row moved past the hundred drawn) draws nothing.
  let drawnList = '';
  // The key that draws the next hundred rows, kept while what it says stays the same.
  let moreRow: { element: HTMLElement; sign: string } | null = null;
  // Removals asked for and not refused, by item, with when: a redraw that comes before the queue message taking them
  // away (another change's, or one sent before the removal) draws them out of sight too, until the queue no longer
  // has them, or for a few seconds at most.
  const leavingIds = new Map<number, number>();
  const LEAVE_MS = 3000;
  // Removals asked for in a server left behind are not the next one's rows.
  watch(['guild'], () => leavingIds.clear());

  // Removes items: their rows go out to the right (at once with motion off), then `run` asks jukecord. Done, the rows
  // stay out of sight until the queue's redraw takes them away: it comes a moment after the answer (jukecord sends
  // queue changes at most four times a second), and until then they must not show again. Refused, the reason is said
  // and the rows come back. Returns false when one of them is being removed already (Enter twice, a double click):
  // the first press's request is under way, and a second would be refused.
  const removeItems = (ids: number[], run: () => Promise<unknown>): boolean => {
    if (ids.some((id) => leavingIds.has(id))) return false;
    const asked = Date.now();
    for (const id of ids) leavingIds.set(id, asked);
    // The rows as drawn now (a redraw may come at any moment, so they are looked up again when needed).
    const rowsOf = () =>
      [...list.querySelectorAll<HTMLElement>('li.row')].filter((element) => ids.includes(Number(element.dataset.id)));
    // Shown again: refused, or still in the queue after a few seconds (the message taking them away did not come).
    const back = () => {
      for (const id of ids) if (leavingIds.get(id) === asked) leavingIds.delete(id);
      for (const element of rowsOf()) {
        element.classList.remove('leaving', 'gone');
        element.querySelector('[data-key="remove"]')?.removeAttribute('aria-disabled');
      }
    };
    if (moving()) for (const element of rowsOf()) element.classList.add('leaving');
    window.setTimeout(
      () =>
        void run().then(
          () => window.setTimeout(back, LEAVE_MS),
          (error: unknown) => {
            problem(error);
            back();
          },
        ),
      // The animation's length first, so the request does not race it.
      moving() ? 200 : 0,
    );
    return true;
  };

  const row = (item: QueueItem, control: boolean): HTMLElement => {
    const words = t();
    // The item as drawn last: a move elsewhere in the queue changes its place without making this row again.
    const now = () => drawnRows.get(item.id)?.item ?? item;
    const jump = h(
      'button',
      {
        class: 'key sm square quiet',
        type: 'button',
        title: words.playNow,
        'aria-label': words.playNow,
        dataset: { key: 'jump' },
      },
      icon('play'),
    );
    const next = h(
      'button',
      {
        class: 'key sm square quiet next-key',
        type: 'button',
        title: words.playNext,
        'aria-label': words.playNext,
        dataset: { key: 'next' },
      },
      icon('arrow-up-to-line'),
    );
    const remove = h(
      'button',
      {
        class: 'key sm square quiet bad',
        type: 'button',
        title: words.remove,
        'aria-label': words.remove,
        dataset: { key: 'remove' },
      },
      icon('x'),
    );
    // A narrow card (a phone) has room for one key: it opens the row's keys as a list, with moves up and down in place
    // of the drag the phone does not have.
    const more = h(
      'button',
      {
        class: 'key sm square quiet more-key',
        type: 'button',
        title: words.trackMenu,
        'aria-label': words.trackMenu,
        dataset: { key: 'more' },
      },
      icon('ellipsis'),
    );
    jump.onclick = () => void act(jump, () => api.jump(guild(), item.id));
    next.onclick = () => void act(next, () => api.move(guild(), item.id, 0));
    remove.onclick = () => {
      // Pressed again while the first press is under way: nothing more to ask.
      if (!removeItems([item.id], () => api.remove(guild(), item.id))) return;
      // Done with, but not disabled: a disabled key drops the keyboard focus at once, and the focus must stay in the
      // row until the redraw passes it on to the row that takes its place.
      remove.setAttribute('aria-disabled', 'true');
    };
    more.onclick = () => trackMenu(item.id);
    // Off while the connection is away, as made: a redraw then (another language) keeps them so.
    for (const key of [jump, next, remove, more]) key.disabled = !playerReady(state.player, state.live);
    // The first row is next already: its Play next holds the column without being a key.
    if (item.position === 0) {
      next.classList.add('ghost');
      next.disabled = true;
      next.tabIndex = -1;
      next.setAttribute('aria-hidden', 'true');
    }
    // The grip only for whoever may move the rows: anyone else (a guest, a read-only login) gets an empty one, which
    // style.css gives no column, as a grip that does nothing would promise a move.
    const grip = control
      ? h('span', { class: 'grip', title: words.dragToMove }, icon('grip-vertical'))
      : h('span', { class: 'grip', 'aria-hidden': 'true' });
    const element = h(
      'li',
      { class: `row ${item.position === 0 ? 'next' : ''}`.trim(), dataset: { id: String(item.id) } },
      grip,
      h('span', { class: 'pos' }, item.position + 1),
      album(item.track),
      h(
        'div',
        { class: 'text' },
        // Two lines at most (style.css), the whole title its tooltip. The title's link, but on a touch screen, where
        // the row's menu (for whoever may change the music or like) opens the source (titleOf).
        h('div', { class: 'name', title: item.track.title, 'data-clip': 'ok' }, titleOf(item.track)),
        // Next, who added it, its length: the person before the length, so a narrow row leaves out the length.
        subLine(
          // A label, plain: the sky blue it wore is a track getting ready's.
          item.position === 0 ? h('span', { class: 'badge' }, words.next) : null,
          rowBy(item.addedBy, item.addedByName),
          item.track.durationMs !== null ? h('span', { class: 'num' }, clock(item.track.durationMs)) : null,
        ),
      ),
      // The keys that change the queue for those who may; the menu key (it holds Like) for anyone who may like too. A
      // guest or a login that may only look has neither: no key that does nothing. Play next before Play now, as the
      // add card has them (from the gentlest to the one that cuts off what everyone hears), then Remove.
      control
        ? h('div', { class: 'acts' }, next, jump, remove, more)
        : mayLike()
          ? h('div', { class: 'acts' }, more)
          : h('div'),
    );
    if (control) {
      // Only the grip starts a drag, so text in the row can still be selected and links clicked.
      grip.onpointerdown = () => element.setAttribute('draggable', 'true');
      // A press of the grip that did not become a drag leaves the row as it was (a drag would have ended in dragend).
      grip.onpointerup = () => {
        if (!dragged) element.removeAttribute('draggable');
      };
      element.ondragstart = (event) => {
        // A title link or a cover dragged out of the row is that link's or picture's own drag (it carries its address);
        // only the row itself, made draggable by its grip, is a move.
        if (event.target !== element) return;
        // No move while the connection is away: the row's keys are off then, and its grip with them.
        if (!playerReady(state.player, state.live)) {
          event.preventDefault();
          return;
        }
        dragged = now();
        element.classList.add('dragging');
        event.dataTransfer?.setData('text/plain', String(item.id));
      };
      element.ondragend = () => {
        dragged = null;
        element.removeAttribute('draggable');
        element.classList.remove('dragging');
        for (const other of list.querySelectorAll('.drop-before, .drop-after'))
          other.classList.remove('drop-before', 'drop-after');
      };
      element.ondragover = (event) => {
        if (!dragged || dragged.id === item.id) return;
        event.preventDefault();
        const box = element.getBoundingClientRect();
        const before = event.clientY < box.top + box.height / 2;
        element.classList.toggle('drop-before', before);
        element.classList.toggle('drop-after', !before);
      };
      element.ondragleave = () => element.classList.remove('drop-before', 'drop-after');
      element.ondrop = (event) => {
        event.preventDefault();
        if (!dragged || dragged.id === item.id) return;
        const before = element.classList.contains('drop-before');
        element.classList.remove('drop-before', 'drop-after');
        // The place it lands, counted without the dragged row itself.
        let index = now().position + (before ? 0 : 1);
        // Where the dragged row stands now: the queue may have changed while it was held (the next track started), and
        // counted from where it was taken up it landed one place off.
        const moving = drawnRows.get(dragged.id)?.item ?? dragged;
        if (moving.position < index) index -= 1;
        // Landing past the rows drawn: the next rows are drawn too, so it stays in sight.
        if (index >= shownLimit - 1) shownLimit += PAGE;
        void act(null, () => api.move(guild(), moving.id, index));
      };
      // Alt+arrow moves a row with the keyboard.
      element.onkeydown = (event) => {
        if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
        event.preventDefault();
        // No move while the connection is away (the row's keys are off then).
        if (!playerReady(state.player, state.live)) return;
        const up = event.key === 'ArrowUp';
        // Counted from the place last asked for while that is new: three quick presses each counted from where the row
        // had been, and moved it two places in all.
        const since = performance.now() - (stepped?.at ?? 0);
        const position = stepped?.id === item.id && since < 1000 ? stepped.index : now().position;
        // The first row has no place above it and the last none below: nothing to ask for (jukecord would refuse a
        // place past the end).
        if (up ? position === 0 : position >= (state.queue?.items.length ?? 0) - 1) return;
        const index = position + (up ? -1 : 1);
        // Moving past the rows drawn draws the next ones, so the row (and the focus on it) stays in sight.
        if (index >= shownLimit) shownLimit += PAGE;
        stepped = { id: item.id, index, at: performance.now() };
        void act(null, () => api.move(guild(), item.id, index));
      };
    }
    return element;
  };

  // The queue's tools. Only those this login can press, and that do something with the queue as it is, are drawn: a
  // login that may only look had five dim keys and Autoplay's, and an empty queue five dead keys under a live search.
  // Playlists stays for anyone (anyone may look at the saved playlists; the dialog keeps its keys for whoever may
  // change the music); a guest has no tools at all. Before the first state, none: nothing is known to act on.
  const drawTools = () => {
    const control = mayControl();
    const known = Boolean(state.queue);
    const items = state.queue?.items.length ?? 0;
    // Off, every one of them, while the connection is away (they would ask a jukecord that does not answer).
    const off = !playerReady(state.player, state.live);
    tools.hidden = state.me?.kind === 'guest' || !known;
    // A tool left out, or turned off, with the keyboard's focus on it (Clear, Remove duplicates with nothing left to
    // remove) hands it to the queue's search, Playlists, or the add field: the list may be empty now.
    const addField = document.getElementById('add-input');
    for (const key of [shuffle, turns, dedupe, clear]) setShown(key, control && items > 0, search, load, addField);
    // Save keeps the queue as a playlist, or the track playing alone when nothing waits.
    setShown(save, control && (items > 0 || Boolean(state.player?.track)), search, load, addField);
    // Drawn but off while they can do nothing with the tracks there are (one track to shuffle).
    setOff(shuffle, off || items < 2, search, load, addField);
    setOff(turns, off || items < 2, search, load, addField);
    setOff(dedupe, off || items < 2, search, load, addField);
    for (const key of [save, load, clear, toolsMore]) setOff(key, off, search, addField);
    // The key that lists the tools a narrow card has no room for, for whoever may change the music. For anyone else
    // Playlists is the one tool, and stands in its own place, with its words (style.css shows the narrow card's list
    // key only beside it).
    if (!control && toolsMore.isConnected) {
      if (toolsMore.contains(document.activeElement)) load.focus({ preventScroll: true });
      toolsMore.remove();
    } else if (control && !toolsMore.isConnected) {
      tools.append(toolsMore);
    }
  };

  // What a row shows apart from its place, in a few words: a row is made again only when these change (its track's
  // words and picture, who added it, whether it is next, what this login may do with it, the language, whether a finger
  // points). Its place's number is set in the row as it stands.
  const rowSign = (item: QueueItem, control: boolean, like: boolean, touch: boolean) =>
    JSON.stringify([
      item.track.id,
      item.track.title,
      item.track.uploader,
      item.track.durationMs,
      item.track.thumbnail,
      item.track.url,
      item.addedBy,
      item.addedByName,
      item.position === 0,
      control,
      like,
      state.lang,
      touch,
    ]);
  // Whether an item is one the search's words find: in its title, its channel, or who added it.
  const found = (item: QueueItem, query: string) =>
    [item.track.title, item.track.uploader ?? '', item.addedByName ?? ''].some((text) =>
      text.toLowerCase().includes(query),
    );

  // The rows of the list, in their order: those drawn already are kept (their places' numbers set as they stand) and
  // moved where they now belong, the others made; the key for the next hundred after them. Only what moved is moved
  // (rows.ts, placeRows): a row put back in the page is styled and laid out again with all it holds.
  const drawRows = (slice: QueueItem[], total: number, control: boolean, like: boolean, query: string) => {
    const words = t();
    const touch = touchScreen();
    const kept = new Map<number, { element: HTMLElement; sign: string; item: QueueItem }>();
    const wanted: HTMLElement[] = [];
    for (const item of slice) {
      const sign = rowSign(item, control, like, touch);
      const old = drawnRows.get(item.id);
      let element: HTMLElement;
      if (old && old.sign === sign) {
        element = old.element;
        const place = element.querySelector<HTMLElement>('.pos');
        if (place) setWords(place, String(item.position + 1));
      } else {
        element = row(item, control);
        // Added since the last drawing (by anyone): it slides in. Not on the first drawing, nor in a search. Its class
        // goes once that is over: moved in the page while it still had it, the row would slide in again.
        if (drawnIds && !query && !drawnIds.has(item.id) && moving()) {
          element.classList.add('enter');
          const entered = element;
          entered.addEventListener('animationend', (event) => {
            if (event.target === entered) entered.classList.remove('enter');
          });
        }
      }
      // Its removal is under way (this drawing is for another change): it stays out of sight, as it left, and its key
      // stays done with.
      const leaving = leavingIds.has(item.id) && moving();
      element.classList.toggle('gone', leaving);
      if (leaving) element.querySelector('[data-key="remove"]')?.setAttribute('aria-disabled', 'true');
      kept.set(item.id, { element, sign, item });
      wanted.push(element);
    }
    // The rest waits behind one key, which draws the next hundred.
    const left = total - shownLimit;
    if (left > 0) {
      const sign = `${state.lang}|${left}`;
      if (moreRow?.sign !== sign) {
        const more = h('button', { class: 'key sm', type: 'button' }, words.showMore(Math.min(PAGE, left), left));
        more.onclick = () => {
          const first = shownLimit;
          shownLimit += PAGE;
          draw();
          // The keyboard continues at the first row just drawn (the key itself is gone).
          list.querySelectorAll<HTMLElement>('li.row')[first]?.querySelector<HTMLElement>('a')?.focus();
        };
        moreRow = { element: h('li', { class: 'more-rows' }, more), sign };
      }
      wanted.push(moreRow.element);
    } else {
      moreRow = null;
    }
    drawnRows.clear();
    for (const [id, drawn] of kept) drawnRows.set(id, drawn);
    placeRows<Element>(list, wanted);
  };

  const draw = () => {
    const words = t();
    const items = state.queue?.items ?? [];
    const control = mayControl();
    const like = mayLike();
    // With nothing queued there is nothing to search (a search field over an empty list was live and found nothing):
    // left out (below), and a search typed before the queue ran out is let go with it, so the rows show whole when
    // tracks come again.
    const queued = items.length > 0;
    const query = queued ? search.value.trim().toLowerCase() : '';
    // The rows, filtered by the search.
    const shown = query ? items.filter((item) => found(item, query)) : items;
    // Forgotten: removals of items the queue no longer has (done), and of ones it still has after a few seconds (the
    // queue message that would take them away did not come; they show again).
    for (const [id, asked] of leavingIds) {
      if (Date.now() - asked > LEAVE_MS || !items.some((item) => item.id === id)) leavingIds.delete(id);
    }
    // What the list shows, in a few words: before the first state, the connection's message; then its rows (each one,
    // what it shows, its place, whether it is on its way out, and how many wait behind the key for more), or its
    // message for an empty queue or a search that finds nothing. Unchanged (a row moved past the hundred drawn, a
    // track's place among those not drawn), the list is left as it is.
    const slice = shown.slice(0, shownLimit);
    // Whether a finger points, once for every row's sign.
    const touch = touchScreen();
    const kind = !state.queue
      ? state.live === 'refused'
        ? 'refused'
        : 'connecting'
      : items.length === 0
        ? 'empty'
        : shown.length === 0
          ? 'none'
          : 'rows';
    const listSign = JSON.stringify(
      kind === 'rows'
        ? [
            kind,
            query,
            shown.length - shownLimit,
            slice.map((item) => [item.id, item.position, rowSign(item, control, like, touch), leavingIds.has(item.id)]),
          ]
        : [kind, state.lang, control, Boolean(state.player?.track)],
    );
    const changes = listSign !== drawnList;
    // Rows glide from one unfiltered drawing of rows to the next, with motion on: not while searching, and not on the
    // drawing that ends a search (its rows were drawn at their filtered places).
    const glide = changes && kind === 'rows' && moving() && !query && drawnQuery === '' && drawnRows.size > 0;
    // The changes, from here on. Each word and name is set only when it differs: set again, it is a change all the
    // same, and the head is drawn at every change of the queue.
    setWords(card.querySelector('#queue-h .name') as HTMLElement, words.queue);
    if (!queued && search.value) search.value = '';
    // The keyboard on the search goes on to the add field above when it is left out.
    setShown(searchField, queued, document.getElementById('add-input'));
    // The card ends at its message where its column may end, the head holding its title and the keys that still do
    // something (style.css).
    card.classList.toggle('nothing-queued', !queued);
    drawTools();
    const total = items.reduce((sum, item) => sum + (item.track.durationMs ?? 0), 0);
    // "13 tracks · 39 min in all": the number with its unit, and the length in words as every length of time is
    // written (a track's own length stays a clock). While searching, how many of the tracks the search shows.
    setWords(
      count,
      items.length === 0
        ? ''
        : query
          ? words.tracksOf(shown.length, items.length)
          : `${words.tracks(items.length)} · ${words.total(lengthText(rounded(total), state.lang))}`,
    );
    setAttr(search, 'aria-label', words.searchQueue);
    clearSearch.hidden = !query;
    setAttr(clearSearch, 'title', words.clearSearch);
    setAttr(clearSearch, 'aria-label', words.clearSearch);
    for (const [button, label, whole] of [
      [shuffle, words.shuffle, words.shuffle],
      // Take turns says on its key what it does in a word or two (one more word would push the tools onto a second
      // line of a laptop's card), and in whole to the pointer and to screen readers (below).
      [turns, words.takeTurnsKey, words.takeTurnsNow],
      [dedupe, words.dedupe, words.dedupe],
      [save, words.save, words.save],
      // Named for what it opens, the saved playlists, which anyone may look at ("Load" stayed lit for someone who
      // could not load); their rows load.
      [load, words.playlists, words.playlists],
      [clear, words.clear, words.clear],
    ] as const) {
      setWords(button.querySelector('.label') as HTMLElement, label);
      setAttr(button, 'title', whole);
    }
    setAttr(turns, 'aria-label', words.takeTurnsNow);
    setAttr(toolsMore, 'title', words.queueTools);
    setAttr(toolsMore, 'aria-label', words.queueTools);
    if (changes) {
      // After the redraw (a move with Alt+arrow, a track added by someone else) the same key of the same row gets the
      // keyboard focus back.
      keepingFocus(list, () => {
        if (kind === 'rows') {
          drawRows(slice, shown.length, control, like, query);
          return;
        }
        drawnRows.clear();
        moreRow = null;
        if (kind === 'refused' || kind === 'connecting') {
          // No state yet: while connecting, said where the rows will be (an empty box said nothing), not "the queue is
          // empty"; refused for good, an empty list (the playing card says why).
          fill(
            list,
            kind === 'refused'
              ? null
              : h('li', { class: 'empty connecting' }, icon('loader-circle', 'spin'), words.connectingTo),
          );
        } else if (kind === 'empty') {
          // Empty: what to add, and where (the add card is right above), for someone who may add, while a track plays:
          // with nothing playing the playing card says it already ("Add a track below..."), and the two lines a card
          // apart said one thing twice, one pointing down and one up.
          const advise = control && Boolean(state.player?.track);
          fill(
            list,
            h(
              'li',
              { class: 'empty' },
              icon('list-music'),
              h(
                'div',
                null,
                h('div', null, words.queueEmpty),
                advise ? h('div', { class: 'faint' }, words.queueEmptyHint) : null,
              ),
            ),
          );
        } else {
          fill(list, h('li', { class: 'empty' }, icon('search'), words.noMatch));
        }
      });
      // Measured in the next frame, which glides what moved (glideSoon); a list of a message has no rows to measure.
      if (kind === 'rows') glideSoon(glide);
      else rowTops = new Map();
      drawnList = listSign;
    }
    if (state.queue) drawnIds = new Set(items.map((item) => item.id));
    drawnQuery = query;
  };

  // Where each row stands in the list's own content (its top within the list as laid out, whatever is scrolled and
  // whatever glide is under way), by item, as last measured: the place a row glides from when it moves.
  let rowTops = new Map<string, number>();
  // The frame that measures them next, when one is asked for.
  let measuring = 0;
  // A frame after rows were drawn (or the list changed its size), before it is painted: where each row stands now. The
  // rows that moved since the last measure glide from their old place to their new one, when `glide` (motion on, no
  // search under way), and the places are kept for the next drawing. Measured in that frame, whose layout it is, never
  // in the drawing: read there, the page was laid out twice more for each change of the queue, with all its rows. Rows
  // out of sight before and after are left alone; a row coming from further away than the window is tall (a shuffle)
  // fades in where it lands instead of streaking across the list.
  const glideSoon = (glide: boolean) => {
    window.cancelAnimationFrame(measuring);
    measuring = window.requestAnimationFrame(() => {
      measuring = 0;
      // What of the list is seen: its box, inside the window (on a phone the page scrolls, and the list with it), and
      // where its content starts on the screen.
      const frame = list.getBoundingClientRect();
      const top = Math.max(frame.top, 0);
      const bottom = Math.min(frame.bottom, window.innerHeight);
      const content = frame.top + list.clientTop - list.scrollTop;
      // The reads: where each row stands, in the content (as laid out: offsetTop has no glide in it) and how tall it is.
      const now = new Map<string, number>();
      const moves: { element: HTMLElement; from: number; to: number; height: number }[] = [];
      for (const element of list.querySelectorAll<HTMLElement>('li.row')) {
        const id = element.dataset.id ?? '';
        const at = element.offsetTop;
        now.set(id, at);
        const was = rowTops.get(id);
        // New since the last measure: it slides in by its own class instead.
        if (!glide || was === undefined || Math.abs(was - at) < 0.5) continue;
        moves.push({ element, from: content + was, to: content + at, height: element.offsetHeight });
      }
      rowTops = now;
      // Whether a row standing at `at` shows any of itself in the list's seen part.
      const seen = (at: number, height: number) => at + height > top && at < bottom;
      // The writes: the animations, with no read between them.
      for (const { element, from, to, height } of moves) {
        const shift = from - to;
        // Out of sight all the way: nothing anyone would see.
        if (!seen(from, height) && !seen(to, height)) continue;
        if (Math.abs(shift) > window.innerHeight) {
          // From (or to) further than a window away: it fades in where it lands; leaving for far away, it just goes.
          if (seen(to, height))
            element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' });
          continue;
        }
        // From its old place to its new one, settling like the panel's other movements.
        element.animate([{ transform: `translateY(${shift}px)` }, { transform: 'none' }], {
          duration: 320,
          easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
        });
      }
    });
  };
  // The rows' places measured again when the list's width changes (a title wraps onto another line, and every row
  // under it stands elsewhere, with nothing moved).
  new ResizeObserver(() => glideSoon(false)).observe(list);

  search.oninput = draw;
  // Cleared: every row again, and the keyboard back in the field.
  clearSearch.onclick = (event) => {
    event.preventDefault();
    search.value = '';
    draw();
    search.focus();
  };
  shuffle.onclick = () => void act(shuffle, () => api.shuffle(guild()));
  turns.onclick = () =>
    void act(turns, async () => {
      const result = await api['turns-now'](guild());
      toast(t().tookTurns(result.moved));
    });
  dedupe.onclick = () =>
    void act(dedupe, async () => {
      const result = await api.dedupe(guild());
      toast(t().deduped(result.removed));
    });
  // The tools the card hides for want of room (a phone's, a short window's), as a list with their words; each runs what
  // its key would. Only those hidden for room: Shuffle, and autoplay's key on a card that shows it, are not listed
  // again, nor a tool left out because it cannot be pressed or does nothing here (drawTools).
  toolsMore.onclick = () => {
    const words = t();
    const box = h('div', { class: 'menu-list' });
    const dialog = menuDialog(words.queue, box);
    const choice = (source: HTMLButtonElement, name: IconName, text: string, bad = false) => {
      if (source.hidden || source.getClientRects().length > 0) return null;
      const button = h(
        'button',
        // Named after the key it stands for, so tests (and people reading the page) can tell the choices apart.
        {
          class: `choice ${bad ? 'text-bad' : ''}`.trim(),
          type: 'button',
          dataset: { tool: source.dataset.act ?? '' },
        },
        icon(name),
        h('span', { class: 'grow' }, text),
      );
      button.disabled = source.disabled || source.dataset.held !== undefined;
      button.onclick = () => {
        dialog.close();
        source.click();
      };
      return button;
    };
    fill(
      box,
      // Autoplay's key waits here too on a narrow card (style.css), named with its mode as the key is.
      choice(autoKey, 'infinity', words.autoplayKey[state.player?.autoplay ?? 'off'] ?? words.autoplay),
      choice(turns, 'users', words.takeTurnsNow),
      choice(dedupe, 'list-x', words.dedupe),
      choice(save, 'save', words.save),
      choice(load, 'folder-open', words.playlists),
      choice(clear, 'trash-2', words.clear, true),
    );
  };
  clear.onclick = async () => {
    const words = t();
    const ok = await confirmDialog({
      title: words.clearTitle,
      text: words.clearText(state.queue?.items.length ?? 0),
      ok: words.clear,
      danger: true,
      // On a phone at the window's foot, as the queue's tools that hold Clear there are, and the sound and the sleep
      // timer's lists (it stood at the top of the screen).
      foot: true,
    });
    // The rows sweep out to the right together, then the queue is cleared (refused, they come back with the reason).
    // Rows on their way out already are left to their own removal.
    if (ok) {
      const ids = (state.queue?.items ?? []).map((item) => item.id).filter((id) => !leavingIds.has(id));
      removeItems(ids, () => api.clear(guild()));
    }
  };
  save.onclick = async () => {
    const words = t();
    const saved = await askDialog({
      title: words.saveTitle,
      text: words.saveText,
      placeholder: words.playlistName,
      ok: words.save,
      send: (name) => api['playlist-save'](guild(), name),
    });
    if (saved) toast(words.savedPlaylist(saved.name, saved.size));
  };
  load.onclick = () => void playlistsDialog();

  // The rows follow the queue only: a loading track sends a few snapshots a second, and rows rebuilt on each would
  // swallow clicks. The player decides one thing here, whether there is anything to save.
  // Another server starts again from its first rows (watched before the drawing, which then uses it).
  watch(['guild'], () => {
    shownLimit = PAGE;
    // The new server's rows are not new to its queue: none slides in as if just added.
    drawnIds = null;
  });
  watch(['queue', 'lang', 'guild', 'me'], draw);
  // The search's words fitted again in another language (its width's changes fit them by themselves: the observer
  // above); measured there only, never at a change of the queue, where it laid the whole page out for nothing.
  watch(['lang'], fitSearchWords);
  // The connection alone draws no row again: rows drawn while jukecord is away asked it for their covers in vain, and
  // every row lost its cover to a blank disc. Before the first state the list is the connection's to say (connecting,
  // or nothing once refused); after it, a change of the connection turns the rows' keys off or on in place.
  let rowsReady = playerReady(state.player, state.live);
  const drawReady = () => {
    const ready = playerReady(state.player, state.live);
    if (ready === rowsReady) return;
    rowsReady = ready;
    // The first row's Play next is no key (a ghost holding its column): it stays off.
    for (const key of list.querySelectorAll<HTMLButtonElement>('li.row .acts .key:not(.ghost)')) setOff(key, !ready);
  };
  watch(['live'], () => {
    if (!state.queue) draw();
    drawReady();
  });
  // A whole state after reconnecting comes as a queue too (drawn above) and a player: the keys follow both.
  watch(['player'], drawReady);
  // Whether there is anything to save (a track playing, with nothing queued) follows the player too, and every tool
  // the connection.
  watch(['player', 'live'], drawTools);
  draw();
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

// Autoplay's three modes to choose from, each with what it does; the one in use marked.
function autoplayDialog(): void {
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

// A queued track's keys as a list (narrow cards and touch screens without dragging): play now, play next, one place
// up or down, remove. The place is read when a key is pressed: the queue may change while the list is open.
function trackMenu(id: number): void {
  const words = t();
  const now = () => state.queue?.items.find((entry) => entry.id === id) ?? null;
  const item = now();
  if (!item) return;
  const length = state.queue?.items.length ?? 0;
  const box = h('div', { class: 'menu-list' });
  const dialog = menuDialog(item.track.title, box);
  const choice = (name: IconName, text: string, run: (position: number) => Promise<unknown>, bad = false) => {
    const button = h(
      'button',
      { class: `choice ${bad ? 'text-bad' : ''}`.trim(), type: 'button' },
      icon(name),
      h('span', { class: 'grow' }, text),
    );
    button.onclick = () => {
      dialog.close();
      // Gone from the queue meanwhile (played, removed by someone else): said, where the press did nothing and the focus
      // went to the page with the row; it goes to the queue's search.
      const current = now();
      if (current) void act(null, () => run(current.position));
      else {
        toast(words.trackGone, 'pause', 'info');
        document.querySelector<HTMLInputElement>('.queue-head .head-search input')?.focus();
      }
    };
    return button;
  };
  // Like or Unlike: the track's, for whoever may like (the row's key opens this list for them alone, or for whoever
  // may change the music, who may like too).
  const liked = isLiked(item.track.id);
  const likeChoice = h(
    'button',
    { class: 'choice', type: 'button' },
    icon('heart'),
    h('span', { class: 'grow' }, liked ? words.unlike : words.like),
  );
  likeChoice.onclick = () => {
    dialog.close();
    void toggleLike(item.track);
  };
  const control = mayControl();
  // In the order of the row's keys: Play next, Play now; then the moves, Like, the source, and Remove last.
  fill(
    box,
    control && item.position > 0 ? choice('arrow-up-to-line', words.playNext, () => api.move(guild(), id, 0)) : null,
    control ? choice('play', words.playNow, () => api.jump(guild(), id)) : null,
    control && item.position > 0
      ? choice('arrow-up', words.moveUp, (position) => api.move(guild(), id, Math.max(0, position - 1)))
      : null,
    control && item.position < length - 1
      ? choice('arrow-down', words.moveDown, (position) => api.move(guild(), id, position + 1))
      : null,
    mayLike() ? likeChoice : null,
    // Where it plays from, which a touch screen's row title no longer opens (titleOf).
    sourceChoice(item.track, dialog),
    control ? choice('x', words.remove, () => api.remove(guild(), id), true) : null,
  );
}

// The saved playlists: load, rename, delete.
async function playlistsDialog(): Promise<void> {
  const words = t();
  const box = h('ul', { class: 'list' });
  // For someone who may only look: why the list has no keys.
  const why = mayControl() ? null : h('p', { class: 'look-only' }, words.playlistsLookOnly);
  // A playlist from a file or a pasted list, after the Close key (for those who may change the music).
  const importKey = h(
    'button',
    { class: 'key', type: 'button', 'data-act': 'import' },
    icon('upload'),
    words.importKey,
  );
  importKey.hidden = !mayControl();
  importKey.onclick = () => importDialog(() => void draw());
  const dialog = showDialog(words.playlists, why ? h('div', null, why, box) : box, [importKey]);
  // The dialog's Close key: where the keyboard goes when no playlist is left to stand on.
  const closeKey = () => box.closest('.dialog')?.querySelector<HTMLElement>('.dialog-keys [data-act="close"]') ?? null;
  const draw = async () => {
    let playlists: Awaited<ReturnType<typeof api.playlists>>;
    try {
      playlists = await api.playlists(guild());
    } catch (error) {
      problem(error);
      return;
    }
    // Drawn again after a rename or a deletion: the focus stays on the same key of the same playlist (found by its
    // number, which a rename keeps), or moves to the playlist now in a deleted one's place.
    keepingFocus(
      box,
      () => {
        if (playlists.length === 0) {
          fill(box, h('li', { class: 'empty' }, icon('list-music'), words.noPlaylists));
          return;
        }
        fill(box, ...playlists.map((playlist) => playlistRow(playlist)));
      },
      closeKey,
    );
  };
  // One playlist: its name and size, Load, and one key for the rest (rename, export, delete), which lists them in words
  // as a queue row's does: three bare icons beside Load left a phone's name 60 px (it wrapped, and rows differed in
  // height), and the export's arrow read as a second Load. Each key has a data-key, so the focus can find it again.
  const playlistRow = (playlist: { id: number; name: string; size: number }) => {
    // The same icon as the queue's Playlists key, which opens this list.
    const loadKey = h(
      'button',
      { class: 'key sm', type: 'button', dataset: { key: 'load' } },
      icon('folder-open'),
      words.load,
    );
    const moreKey = h(
      'button',
      {
        class: 'key sm square quiet',
        type: 'button',
        title: words.playlistMenu,
        // Which playlist, for screen readers: the key's name alone would not say.
        'aria-label': `${words.playlistMenu}: ${playlist.name}`,
        'aria-haspopup': 'dialog',
        dataset: { key: 'more' },
      },
      icon('ellipsis'),
    );
    loadKey.onclick = async () => {
      const result = await act(loadKey, () => api['playlist-load'](guild(), playlist.name));
      if (result) {
        added(result);
        dialog.close();
      }
    };
    moreKey.onclick = () => playlistMenu(playlist.name, () => void draw());
    // Someone who may only look has no Load (the dialog says why, above the list); the rest's key holds Export alone.
    const control = mayControl();
    return h(
      'li',
      { class: 'channel', dataset: { id: String(playlist.id) } },
      h(
        'span',
        { class: 'name' },
        // One line, cut short when long (its title has it whole).
        h('b', { class: 'playlist-name', title: playlist.name, 'data-clip': 'ok' }, playlist.name),
        // The count on a line of its own under the name: after a dot on the same line, a phone broke the line between
        // the dot and the count, or put the dot first on the next one.
        h('span', { class: 'faint count-tag' }, words.tracks(playlist.size)),
      ),
      control ? loadKey : null,
      moreKey,
    );
  };
  await draw();
  // The list came after the dialog opened on its Close key: the keyboard starts at the first playlist's Load instead,
  // unless it has moved on meanwhile.
  if (document.activeElement === closeKey()) box.querySelector<HTMLElement>('[data-key="load"]')?.focus();
}

// A playlist's keys besides Load, as a list in words (as a queue row's): rename, export, and delete last in the bad
// colour, under the playlist's name. Someone who may only look has Export alone. Each choice closes the list first, so
// what it opens (a question, the file kinds) stands over the playlists, and the keyboard comes back to the row's key.
// `changed` draws the playlists again after a rename or a deletion.
function playlistMenu(name: string, changed: () => void): void {
  const words = t();
  const box = h('div', { class: 'menu-list' });
  const dialog = menuDialog(name, box);
  const choice = (key: string, glyph: IconName, text: string, run: () => void, bad = false) => {
    const button = h(
      'button',
      { class: `choice ${bad ? 'text-bad' : ''}`.trim(), type: 'button', dataset: { choice: key } },
      icon(glyph),
      h('span', { class: 'grow' }, text),
    );
    button.onclick = () => {
      dialog.close();
      run();
    };
    return button;
  };
  const rename = async () => {
    const renamed = await askDialog({
      title: words.rename,
      placeholder: words.newName,
      value: name,
      ok: words.rename,
      // The name it has already: nothing to ask.
      send: async (next) => {
        if (next !== name) await api['playlist-rename'](guild(), name, next);
        return next;
      },
    });
    if (renamed && renamed !== name) changed();
  };
  const remove = async () => {
    const ok = await confirmDialog({
      title: words.deleteTitle(name),
      text: words.deleteText,
      ok: words.delete,
      danger: true,
    });
    if (ok && (await act(null, () => api['playlist-delete'](guild(), name))) !== undefined) changed();
  };
  const control = mayControl();
  fill(
    box,
    control ? choice('rename', 'pencil', words.rename, () => void rename()) : null,
    // The playlist as a file, of the kind chosen next.
    choice('export', 'download', words.exportKey, () => exportDialog(name)),
    control ? choice('delete', 'trash-2', words.delete, () => void remove(), true) : null,
  );
}

// A playlist as a file: the three kinds to choose from, each with what it holds; the choice is saved by the browser.
function exportDialog(name: string): void {
  const words = t();
  const box = h('div', { class: 'menu-list' });
  const dialog = menuDialog(words.exportTitle(name), box);
  const kind = (format: PlaylistFile['format'], label: string, hint: string) => {
    const button = h(
      'button',
      { class: 'choice', type: 'button', dataset: { format } },
      icon('download'),
      h(
        'span',
        { class: 'grow' },
        h('span', { class: 'choice-name' }, label),
        h('span', { class: 'choice-hint' }, hint),
      ),
    );
    button.onclick = () => {
      dialog.close();
      void act(null, async () => {
        const file = await api['playlist-export'](guild(), name, format);
        // A link to the text, pressed and let go: the browser saves it under the file's name.
        const type = format === 'json' ? 'application/json' : format === 'm3u' ? 'audio/x-mpegurl' : 'text/plain';
        const link = h('a', { href: URL.createObjectURL(new Blob([file.content], { type })), download: file.filename });
        document.body.append(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
      });
    };
    return button;
  };
  fill(
    box,
    kind('text', words.formatText, words.formatTextHint),
    kind('m3u', words.formatM3u, words.formatM3uHint),
    kind('json', words.formatJson, words.formatJsonHint),
  );
}

// A playlist from a file or a pasted list: its name, the list (a file chosen fills it), and the key that imports it.
// `done` redraws the playlists under it.
function importDialog(done: () => void): void {
  const words = t();
  // Each field with its name over it, which stays once the field is filled: a placeholder alone went with the first
  // letter typed, and a filled dialog showed two boxes with no names. One import dialog is open at a time, so the ids
  // the names point at are the page's only ones.
  const name = h('input', { type: 'text', maxlength: '100', id: 'import-name' });
  const paste = h('textarea', { class: 'paste', rows: '7', placeholder: words.importPaste, id: 'import-list' });
  const picker = h('input', {
    type: 'file',
    accept: '.txt,.m3u,.m3u8,.json,text/plain,application/json,audio/x-mpegurl',
    hidden: true,
  });
  // Choosing a file fills the list, so its key stands under the list; Import is the dialog's main key, beside Close as
  // in every dialog (it stood in the body beside this one, with Close alone on a row under it).
  const choose = h('button', { class: 'key', type: 'button' }, icon('folder-open'), words.chooseFile);
  const go = h(
    'button',
    { class: 'key primary', type: 'button', 'data-act': 'import-go' },
    icon('upload'),
    words.importKey,
  );
  // What is missing, under its field, until something is typed there.
  const whyName = h('p', { class: 'add-failed', role: 'alert', hidden: true });
  const whyList = h('p', { class: 'add-failed', role: 'alert', hidden: true });
  name.oninput = () => {
    whyName.hidden = true;
  };
  paste.oninput = () => {
    whyList.hidden = true;
  };
  const box = h(
    'div',
    { class: 'import-form' },
    h('p', { class: 'import-text' }, words.importText),
    h(
      'div',
      { class: 'labelled' },
      h('label', { class: 'field-label', for: 'import-name' }, words.playlistName),
      h('label', { class: 'field' }, name),
      whyName,
    ),
    h(
      'div',
      { class: 'labelled' },
      h('label', { class: 'field-label', for: 'import-list' }, words.importList),
      paste,
      whyList,
      h('div', { class: 'import-keys' }, choose),
    ),
    picker,
  );
  const dialog = showDialog(words.importTitle, box, [go]);
  choose.onclick = () => picker.click();
  picker.onchange = async () => {
    const file = picker.files?.[0];
    if (!file) return;
    if (file.size > 1024 * 1024) {
      toast(words.fileTooLarge, 'bad', 'circle-alert');
      return;
    }
    paste.value = await file.text();
    whyList.hidden = true;
    // No name yet: the file's own, without its extension.
    if (!name.value.trim()) name.value = file.name.replace(/\.[a-z0-9]{2,5}$/i, '').slice(0, 100);
    if (name.value.trim()) whyName.hidden = true;
  };
  go.onclick = async () => {
    const title = name.value.trim();
    // Both said at once, the focus on the first of them.
    if (!paste.value.trim()) missing(whyList, paste);
    if (!title) missing(whyName, name);
    if (!title || !paste.value.trim()) return;
    fill(go, icon('loader-circle', 'spin'), words.importing);
    const result = await act(go, () => api['playlist-import'](guild(), title, paste.value));
    fill(go, icon('upload'), words.importKey);
    if (!result) return;
    // Done, or done with some left out (to look at): no colour of the player's states. A file cut at the most a playlist
    // holds says so, with how many it had.
    toast(
      result.cut > 0
        ? words.importedCut(result.playlist.name, result.tracks, result.tracks + result.leftOut, result.most)
        : words.imported(result.playlist.name, result.tracks, result.leftOut),
      result.leftOut > 0 ? 'pause' : 'done',
    );
    dialog.close();
    done();
  };
}

// What an add did, as a toast: how many went in and what was left out. When nothing was playing the first began at
// once and is the playing track, not in the queue: "Added 1 track" sent people to look for it there.
export function added(result: {
  items: unknown[];
  skippedTooLong: number;
  skippedFull: number;
  skippedLimit?: number;
  skippedNotFound?: number;
  /** The first item began playing at once (a jukecord from before 0.5 does not say). */
  started?: boolean;
}): void {
  const words = t();
  const parts = [
    result.started && result.items.length > 0
      ? words.addedPlaying(result.items.length)
      : words.added(result.items.length),
  ];
  if (result.skippedTooLong > 0) parts.push(words.leftLong(result.skippedTooLong));
  if (result.skippedFull > 0) parts.push(words.leftFull(result.skippedFull));
  // A jukecord from before the limit per person says nothing of it.
  const limited = result.skippedLimit ?? 0;
  if (limited > 0) parts.push(words.leftLimit(limited));
  // A link of another service: its tracks not found on YouTube.
  const notFound = result.skippedNotFound ?? 0;
  if (notFound > 0) parts.push(words.leftNotFound(notFound));
  toast(parts.join(' · '), result.skippedTooLong + result.skippedFull + limited + notFound > 0 ? 'pause' : 'done');
}

// An add's refusal as the add card says it: "Could not add:" and jukecord's reason in the panel's language, in the middle
// of the sentence (no capital); a request that never reached jukecord says so on its own.
function refusal(reason: unknown): string {
  return reason instanceof ApiError ? t().couldNotAdd(translate(reason.message, state.lang)) : messageOf(reason);
}

/**
 * Whether typed text is an address (with or without its scheme) rather than search words, by the rule the server
 * reads it with (src/media/source.ts, parseInput): an address is added as it is, words are searched.
 */
export function looksLikeAddress(text: string): boolean {
  const trimmed = text.trim();
  if (/\s/.test(trimmed)) return false;
  return /^https?:\/\/\S+$/i.test(trimmed) || /^[a-z0-9-]+(\.[a-z0-9-]+)+\/\S*$/i.test(trimmed);
}

// Where an add puts what it finds: the end of the queue, next, or playing now.
type Where = 'end' | 'next' | 'now';

/**
 * Adding: an address or search words, to the end of the queue, next, or to play now. Words show what YouTube found
 * under the field a moment after typing stops (a list to pick from, with the keyboard or the pointer); a link pasted
 * or dropped anywhere on the player's page is added as the field would add it.
 */
export function addCard(): HTMLElement {
  // A combobox: the field keeps the keyboard, and the arrows move through the list it controls.
  const input = h('input', {
    type: 'text',
    autocomplete: 'off',
    enterkeyhint: 'go',
    id: 'add-input',
    role: 'combobox',
    'aria-autocomplete': 'list',
    'aria-expanded': 'false',
    'aria-controls': 'add-found',
  });
  const field = h('label', { class: 'field' }, icon('link'), input);
  // Add is the card's main key, as it is what Enter does: in a shared queue, the key that draws the eye must not be Play
  // now, which cuts off the track everyone is hearing. In the main keys' blue once there are words to add (draw).
  const add = h('button', { class: 'key', type: 'submit', dataset: { at: 'end' } });
  const next = h('button', { class: 'key', type: 'button', dataset: { at: 'next' } });
  const now = h('button', { class: 'key', type: 'button', dataset: { at: 'now' } });
  const form = h('form', { class: 'add' }, field, add, next, now);
  // What a search found: a listbox of results, a line for the state of the search, and the keys that pick.
  const list = h('ul', { class: 'found-list', id: 'add-found', role: 'listbox' });
  // The results fade out at an edge with more beyond it, as every list that scrolls.
  fadeEdges(list);
  const searchState = h('p', { class: 'found-state' });
  // The keys that pick from the keyboard are each key's own (its title and aria-keyshortcuts below, and the shortcuts'
  // list): a line of them under the results told everyone how to use the card.
  const found = h('div', { class: 'found', hidden: true }, searchState, list);
  // How many were found, said to screen readers as the list changes.
  const said = h('p', { class: 'sr', role: 'status' });
  // What someone who may only look may do, in place of the field and its keys (a field that looked usable and three
  // dim keys, Add the loudest thing on the card, read as an add card that was broken). Words a touch screen shows too.
  const why = h('p', { class: 'look-only', hidden: true }, icon('headphones'), h('span'));
  // Why the last add from the field did not go through, under the field (the bar is far from it on a desktop). It is
  // said here alone, out loud too: a toast saying the same in the bar showed the reason twice.
  const failed = h('p', { class: 'add-failed', role: 'alert', hidden: true });
  // While a link brought in from outside is held over the page: where it goes. (What autoplay does when the queue
  // runs out is the queue's to say, on its autoplay key: a line here said it again.)
  const dropNote = h('p', { class: 'drop-note', hidden: true }, icon('list-plus'), h('span'));
  const card = h('section', { class: 'card add-card', 'aria-label': 'add' }, form, failed, found, said, why, dropNote);

  // The key whose add is running: its words and its busy state stay while the card redraws for other reasons.
  let busy: HTMLButtonElement | null = null;
  // What that add is of.
  let adding = '';
  // The last add's refusal and the server it was for: said in the panel's language of the moment, and only while that
  // server is shown (another server's refusal is not this one's).
  let refused: { guild: string; reason: unknown } | null = null;
  const keyOf = (where: Where) => (where === 'end' ? add : where === 'next' ? next : now);
  // Whether the field holds words, said to the whole page: one of its keys is the main one at a time, Add while there are
  // words to add (listening.ts, mainKey).
  const sayTyped = () => update({ typed: input.value.trim() !== '' });
  const drawMain = () => add.classList.toggle('primary', pageMain() === 'add');
  watch(['typed', 'onPlayer'], drawMain);
  const draw = () => {
    const words = t();
    if (refused && refused.guild !== guild()) refused = null;
    failed.hidden = refused === null;
    failed.textContent = refused ? refusal(refused.reason) : '';
    drawMain();
    input.placeholder = words.addPlaceholder;
    input.setAttribute('aria-label', words.addPlaceholder);
    card.setAttribute('aria-label', words.add);
    // Drawn again only when their words change, or a press is over: keys filled again at every change of the queue
    // put nodes in, which the column's :has() rules look at again for all of it, the queue's hundred rows included.
    if (busy !== add) refill(add, words.add, icon('list-plus'), words.add);
    if (busy !== next) refill(next, words.playNext, icon('arrow-up-to-line'), words.playNext);
    if (busy !== now) refill(now, words.playNow, icon('play'), words.playNow);
    // Each key's key in the field (Enter, Shift+Enter, and Ctrl+Enter, or on a Mac Cmd+Enter, which is the key there),
    // in its title and for screen readers (both of Play now's work everywhere).
    for (const [key, name, keys, aria] of [
      [add, words.add, 'Enter', 'Enter'],
      [next, words.playNext, 'Shift+Enter', 'Shift+Enter'],
      [now, words.playNow, `${commandKey(browserPlatform())}+Enter`, 'Control+Enter Meta+Enter'],
    ] as const) {
      key.title = `${name} (${keys})`;
      key.setAttribute('aria-keyshortcuts', aria);
    }
    const control = mayControl();
    // Before the first state (connecting) there is nothing to add to yet: the field and its keys are off until the
    // player's state comes (they looked ready beside a card saying it was connecting). While the connection is away
    // the keys are off again (an add would go to a jukecord that does not answer); the field stays, so words being
    // typed as a laptop wakes are not taken from under the fingers.
    const known = state.player !== null;
    const ready = playerReady(state.player, state.live);
    input.disabled = !control || !known;
    // While an add runs the keys are busy, not disabled: a disabled key drops the keyboard focus.
    for (const key of [add, next, now]) {
      setOff(key, !control || !ready);
      if (busy !== null) key.setAttribute('aria-disabled', 'true');
      else if (key.dataset.held === undefined) key.removeAttribute('aria-disabled');
    }
    field.title = control ? '' : lookOnlyWhy();
    // Known to only look (a server is shown and they may not change its music): no field and no keys they cannot
    // press, the line saying what they may do instead. Before a server is shown, the field stays as it is.
    const lookOnly = !control && Boolean(state.guild);
    form.hidden = lookOnly;
    why.hidden = !lookOnly;
    (why.lastElementChild as HTMLElement).textContent = lookOnlyWhy();
    list.setAttribute('aria-label', words.foundLabel);
  };

  // ---- what a search found -----------------------------------------------------------------------------------
  // The results shown, the words they are for, the one the arrows are on (-1: none), and what this page found
  // lately, by the words in lower case (typing back a letter shows the earlier results at once).
  let results: SearchResult[] = [];
  let resultsFor = '';
  let active = -1;
  const known = new Map<string, SearchResult[]>();
  // The search under way, and the wait after the last key.
  let asking: AbortController | null = null;
  let typing = 0;

  // Words worth searching: two letters or more, not an address, from someone who may add, while jukecord is there to
  // ask (with the connection away a search waited for an answer that was not coming).
  const searchable = (text: string) =>
    text.length >= 2 && !looksLikeAddress(text) && mayControl() && playerReady(state.player, state.live);

  const setActive = (index: number) => {
    active = index;
    const options = [...list.querySelectorAll<HTMLElement>('[role="option"]')];
    options.forEach((option, at) => {
      option.setAttribute('aria-selected', String(at === index));
    });
    const chosen = options[index];
    if (chosen) {
      input.setAttribute('aria-activedescendant', chosen.id);
      chosen.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  };

  // The column the card stands in says how its results share it with the queue (style.css): beside it (found-fit, and
  // found-results with any result shown), or in its place (found-alone). Classes of the column's own, where :has() rules
  // on it were looked at again at every row the queue put in or took out, and the whole column, a hundred rows with it,
  // styled again. The queue stays where it was scrolled to: a list not drawn forgets that, and in Safari one whose box
  // changes its way of sizing does.
  let queueAt = 0;
  const mark = (fit: boolean, results: boolean, alone: boolean) => {
    const column = card.parentElement;
    if (!column) return;
    const now = column.classList;
    if (
      now.contains('found-fit') === fit &&
      now.contains('found-results') === results &&
      now.contains('found-alone') === alone
    )
      return;
    const queue = column.querySelector('.card.fill > .queue-list');
    if (queue && !now.contains('found-alone')) queueAt = queue.scrollTop;
    now.toggle('found-fit', fit);
    now.toggle('found-results', results);
    now.toggle('found-alone', alone);
    if (queue && !alone) queue.scrollTop = queueAt;
  };
  const markColumn = (alone = false) => {
    const fit = card.classList.contains('found-fit');
    mark(fit, fit && list.querySelector('.result') !== null, fit && alone);
  };

  // Whether the column has room for both: five whole results (or all there are) over three of the queue's rows, which
  // the queue keeps while it shows (style.css). With less, the results stand in the queue's place until they close:
  // pushed together, the queue was a head with no row under it.
  const ROWS_BESIDE = 5;
  const share = () => {
    markColumn();
    if (!card.parentElement?.classList.contains('found-results')) return;
    const last = list.children[Math.min(ROWS_BESIDE, list.children.length) - 1];
    if (!last) return;
    list.style.maxHeight = '';
    list.style.marginBottom = '';
    const box = list.getBoundingClientRect();
    markColumn(last.getBoundingClientRect().bottom + list.scrollTop > box.bottom + 0.5);
  };

  const close = () => {
    found.hidden = true;
    card.classList.remove('found-fit');
    markColumn();
    if (list.style.maxHeight) list.style.maxHeight = '';
    if (list.style.marginBottom) list.style.marginBottom = '';
    input.setAttribute('aria-expanded', 'false');
    setActive(-1);
  };

  // The list ends on whole rows: the row its foot cuts shows at least half of itself (which says there is more to
  // scroll to), or none of it: the list stops at the row before it, with the room of its own padding under it (a few
  // pixels of a cover's top edge over the line of keys read as a mistake, and so did the cover's ring alone). Measured
  // with the list's top at its start; asked again whenever the room may have changed (the results, the window, the
  // cards around it).
  const fitFound = () => {
    // Nothing shown: nothing to fit (and nothing written, at the queue's every change).
    if (found.hidden || results.length === 0) return;
    list.style.maxHeight = '';
    list.style.marginBottom = '';
    const room = list.clientHeight;
    if (list.scrollHeight <= room + 1) return;
    // Where the list's rows start when it is scrolled to its top, on the screen.
    const origin = list.getBoundingClientRect().top + list.clientTop - list.scrollTop;
    for (const row of list.children) {
      const box = row.getBoundingClientRect();
      const start = box.top - origin;
      // Whole in the list, or cut but showing at least half of itself: nothing to change.
      if (box.bottom - origin <= room + 0.5) continue;
      if (room - start >= box.height / 2) return;
      // Its padding at the foot scrolls with the rows: the same room under the last whole row is a margin instead.
      list.style.maxHeight = `${start}px`;
      list.style.marginBottom = getComputedStyle(list).paddingBottom;
      return;
    }
  };
  // Whether the results have to fit in the column: in two columns, where the page does not scroll, they share it with the
  // queue under the card (found-fit, in the style), or stand in the queue's place where both do not fit (share). Asked
  // without the results, whose own height may make the page scroll. In one column it does, and the list lengthens it; the
  // results are not taken away there, as a phone's window changes its height while they are scrolled.
  const fitColumn = () => {
    const at = list.scrollTop;
    const queue = card.parentElement?.querySelector('.card.fill > .queue-list');
    const beside = !card.parentElement?.classList.contains('found-alone');
    const queueWas = queue && beside ? queue.scrollTop : queueAt;
    card.classList.remove('found-fit');
    if (!window.matchMedia(ONE_COLUMN).matches) {
      found.hidden = true;
      markColumn();
      card.classList.toggle('found-fit', document.documentElement.scrollHeight <= window.innerHeight + 1);
    }
    found.hidden = false;
    share();
    fitFound();
    // Where both lists were scrolled to: one not drawn forgets it, and the queue was longer for a moment, and less
    // scrolled.
    if (list.scrollTop !== at) list.scrollTop = at;
    queueAt = queueWas;
    if (queue && !card.parentElement?.classList.contains('found-alone')) queue.scrollTop = queueAt;
  };

  // Opens the list under the field, in the card, so the field stays where it is.
  const open = () => {
    if (!found.hidden) return;
    input.setAttribute('aria-expanded', 'true');
    fitColumn();
  };
  // Another size of window, or a phone or a tablet turned: one column may have become two, or two one (the queue stayed
  // away in one column, where the results no longer stand in its place).
  window.addEventListener('resize', () => {
    if (!found.hidden) fitColumn();
  });

  // One result as an option: its cover, title, channel and length, and the picks a pointer can press (the keyboard picks
  // with Enter, Shift+Enter and Ctrl+Enter, which the card's keys say in their titles). A phone's narrow card shows the
  // Add pick alone (three icons a row squeezed the titles onto two lines): there a tap on the row chooses it, and Play
  // next and Play now are the keys above, in words, which act on the result chosen.
  const option = (result: SearchResult, index: number): HTMLElement => {
    const words = t();
    // From jukecord, as every cover is (api.ts), never from the image host.
    const address = searchCoverUrl(guild(), result);
    const picture = address ? h('img', { src: address, alt: '', loading: 'lazy', decoding: 'async' }) : null;
    const cover = h('span', { class: 'cover' }, picture ?? h('span', { class: 'note' }, icon('music-2')));
    if (picture)
      picture.onerror = () => {
        picture.remove();
        cover.append(h('span', { class: 'note' }, icon('music-2')));
      };
    const pick = (where: Where, name: IconName, label: string) =>
      h('span', { class: 'pick', title: label, dataset: { pick: where } }, icon(name));
    // The length first, as the queue's rows have it: on a phone the line is cut, and the channel can lose its end.
    const sub = [result.durationMs === null ? null : clock(result.durationMs), result.uploader].filter(Boolean);
    const element = h(
      'li',
      { class: 'result', role: 'option', id: `add-found-${index}`, 'aria-selected': 'false' },
      cover,
      h(
        'span',
        { class: 'text' },
        // Two lines at most; the whole title is its title.
        h('span', { class: 'name', title: result.title, 'data-clip': 'ok' }, result.title),
        sub.length > 0 ? h('span', { class: 'sub', title: sub.join(' · '), 'data-clip': 'ok' }, sub.join(' · ')) : null,
      ),
      // For the pointer only: a screen reader hears the option, and its keys from the field's description. In the order
      // of the add card's keys above them (Add, Play next, Play now: from the gentlest to the one that cuts off what
      // everyone hears), as every row of the panel has them; reversed under those keys, they read as the other way.
      h(
        'span',
        { class: 'picks', 'aria-hidden': 'true' },
        pick('end', 'list-plus', words.add),
        pick('next', 'arrow-up-to-line', words.playNext),
        pick('now', 'play', words.playNow),
      ),
    );
    // A press on a pick plays or queues it; anywhere else on the row adds it, as Enter does. The field keeps the
    // keyboard (a pointer press on the list must not take it away and close the list).
    element.onpointerdown = (event) => event.preventDefault();
    element.onclick = (event) => {
      const where = (event.target as Element).closest<HTMLElement>('[data-pick]')?.dataset.pick as Where | undefined;
      // A narrow card, where Play next's pick is not shown: a tap beside the Add pick chooses the row, for the keys above.
      const narrow = element.querySelector('[data-pick="next"]')?.getClientRects().length === 0;
      if (!where && narrow) {
        setActive(index);
        return;
      }
      void submit(where ?? 'end', result.url);
    };
    return element;
  };

  // Draws the results for the words (and the state of the search) and opens the list.
  const show = (text: string, shown: SearchResult[]) => {
    const words = t();
    results = shown;
    resultsFor = text;
    fill(list, ...results.map(option));
    markColumn();
    list.removeAttribute('aria-busy');
    searchState.hidden = results.length > 0;
    fill(searchState, results.length > 0 ? null : words.foundNone);
    said.textContent = results.length > 0 ? words.foundCount(results.length) : words.foundNone;
    setActive(-1);
    open();
    // Open already (new words), the rows changed: room for both or not, and the list ends on whole rows again.
    share();
    fitFound();
  };

  // Asks jukecord what YouTube finds for the words; an older question still under way is dropped.
  const ask = async (text: string) => {
    asking?.abort();
    const mine = new AbortController();
    asking = mine;
    const words = t();
    // While it looks: the earlier results stay (marked busy), or a line says it is looking.
    if (results.length === 0) {
      fill(searchState, icon('loader-circle', 'spin'), words.searching);
      searchState.hidden = false;
      open();
    } else {
      list.setAttribute('aria-busy', 'true');
    }
    try {
      const answer = await api.search(guild(), text, 8, mine.signal);
      known.set(text.toLowerCase(), answer.results);
      // Only for the words still in the field: typing on asked again already.
      if (input.value.trim() === text) show(text, answer.results);
    } catch (error) {
      if (mine.signal.aborted) return;
      list.removeAttribute('aria-busy');
      // Too many searches at once (typing fast): the results shown stay, and the next pause asks again.
      if (error instanceof ApiError && error.status === 429) return;
      // Otherwise why, in the list's place (a refusal, every lookup slot taken, YouTube refusing jukecord).
      const message = error instanceof ApiError ? sayError(error.message, state.lang) : words.networkFailed;
      results = [];
      fill(list);
      markColumn();
      fill(searchState, icon('circle-alert'), message);
      searchState.hidden = false;
      said.textContent = message;
      open();
    } finally {
      if (asking === mine) asking = null;
    }
  };

  input.oninput = () => {
    const text = input.value.trim();
    window.clearTimeout(typing);
    if (!searchable(text)) {
      asking?.abort();
      results = [];
      resultsFor = '';
      close();
      return;
    }
    // Known on this page already: at once. Otherwise a moment after the last key.
    const seen = known.get(text.toLowerCase());
    if (seen) {
      asking?.abort();
      show(text, seen);
      return;
    }
    typing = window.setTimeout(() => void ask(text), 350);
  };

  input.onkeydown = (event) => {
    const options = results.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      // Closed with results for these words (after Escape): the arrows open it again.
      if (found.hidden && options > 0 && resultsFor === input.value.trim()) open();
      if (found.hidden || options === 0) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      // From none, Down goes to the first and Up to the last; past either end, round to the other.
      setActive(active < 0 ? (step > 0 ? 0 : options - 1) : (active + step + options) % options);
    } else if (event.key === 'Escape' && !found.hidden) {
      // The list closes; the words stay.
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Escape' && input.value !== '') {
      // Escape again (the list closed, or none was open): the words go, as a search field's do, with whatever they
      // found and the last refusal under the field.
      event.preventDefault();
      event.stopPropagation();
      window.clearTimeout(typing);
      asking?.abort();
      input.value = '';
      sayTyped();
      results = [];
      resultsFor = '';
      refused = null;
      failed.hidden = true;
      close();
    } else if (event.key === 'Enter') {
      // Enter adds, Shift+Enter plays next, Ctrl+Enter (Cmd+Enter on a Mac) plays now: the result the arrows are on,
      // or what is typed.
      event.preventDefault();
      const where: Where = event.ctrlKey || event.metaKey ? 'now' : event.shiftKey ? 'next' : 'end';
      const chosen = !found.hidden ? results[active] : undefined;
      void submit(where, chosen?.url);
    }
  };
  // Back in the field with results for its words: they show again.
  input.onfocus = () => {
    if (results.length > 0 && resultsFor === input.value.trim() && searchable(resultsFor)) open();
  };
  // Out of the card (Tab past the keys, a click elsewhere): the list closes. Within it (the keys) it stays.
  card.addEventListener('focusout', (event) => {
    const to = event.relatedTarget as Node | null;
    if (!to || !card.contains(to)) close();
  });

  // ---- adding --------------------------------------------------------------------------------------------------
  // What waits for its turn, in order, one at a time from this card: words entered, and links pasted or dropped, while an
  // add runs; each for the server it was entered in, whichever is shown when its turn comes.
  const waiting: { server: string; where: Where; text: string; fromField: boolean; typed: string }[] = [];
  // Every key looks the input up; while that runs (a playlist can take seconds) the key says so. `text` is what to
  // add: a picked result's address, a dropped link, or (left out) what is typed. `typed` is what the field said at the
  // press: words typed since are the next add's. `turn` is the server of one that waited.
  const submit = async (
    where: Where,
    text?: string,
    fromField = true,
    typed = input.value,
    turn?: string,
  ): Promise<void> => {
    const what = (text ?? input.value).trim();
    if (!what) {
      input.focus();
      return;
    }
    // Enter in the field while the connection is away asks nothing, as its keys are off then (draw).
    if (!turn && !playerReady(state.player, state.live)) return;
    const server = turn ?? guild();
    if (busy) {
      // A link dropped meanwhile waits its turn, and so do other words entered in the field; a second press of a key with
      // the same words (Enter again, another key) is the first one's.
      const again = fromField && (what === adding || waiting.some((one) => one.text === what));
      if (!again && waiting.length < 10) waiting.push({ server, where, text: what, fromField, typed });
      return;
    }
    const button = keyOf(where);
    busy = button;
    adding = what;
    refused = null;
    // As a sign of its own, so the key's words come back once the add is over (refill, in draw).
    refill(button, 'adding', icon('loader-circle', 'spin'), t().adding);
    draw();
    let failure: unknown = null;
    let result: Awaited<ReturnType<typeof api.add>> | null = null;
    try {
      result = await (where === 'now' ? api['play-now'](server, what) : api.add(server, what, where));
    } catch (error) {
      failure = error;
    }
    // The key gets its own words back.
    busy = null;
    draw();
    if (result) {
      // From the field (typed, or a result picked): the field is cleared and the list goes, unless it holds other words
      // by now (a link typed while a long playlist was being added went with the first one's).
      if (fromField && input.value === typed) {
        input.value = '';
        sayTyped();
        results = [];
        resultsFor = '';
        close();
      }
      added(result);
    } else if (fromField && input.value === typed) {
      // From the field: said under it, where the person is looking (see failed above), and nowhere else.
      refused = { guild: server, reason: failure };
      draw();
    } else {
      // A link pasted or dropped anywhere on the page: the field may be out of sight (a phone's page scrolled), so the
      // bar says it, and the line under the field (for what is typed there now) says nothing.
      toast(refusal(failure), 'bad', 'circle-alert');
    }
    const after = waiting.shift();
    if (after) void submit(after.where, after.text, after.fromField, after.typed, after.server);
  };
  // A new try (typing) takes the last refusal away.
  input.addEventListener('input', () => {
    sayTyped();
    refused = null;
    failed.hidden = true;
  });
  form.onsubmit = (event) => {
    event.preventDefault();
    const chosen = !found.hidden ? results[active] : undefined;
    void submit('end', chosen?.url);
  };
  // Play next and Play now act on the result the arrows are on, when the list is open; else on what is typed.
  for (const [key, where] of [
    [next, 'next'],
    [now, 'now'],
  ] as const) {
    key.onclick = () => {
      const chosen = !found.hidden ? results[active] : undefined;
      void submit(where, chosen?.url);
    };
  }

  // ---- links pasted or dropped anywhere on the player's page -----------------------------------------------
  // Only on the player's page, with nothing open over it, for someone who may add: the same add, busy state and
  // refusals as the field's.
  const welcome = () =>
    mayControl() &&
    !card.closest('[hidden]') &&
    !document.querySelector('.dialog, .sheet') &&
    Boolean(state.guild) &&
    // Not while there is nothing to add to yet, or the connection is away (the add card's keys are off then).
    playerReady(state.player, state.live);
  document.addEventListener('paste', (event) => {
    const target = event.target as HTMLElement | null;
    // Pasting into a field is typing.
    if (target?.closest('input, textarea, [contenteditable]') || !welcome()) return;
    const text = event.clipboardData?.getData('text')?.trim() ?? '';
    if (!looksLikeAddress(text)) return;
    event.preventDefault();
    void submit('end', text, false);
  });
  // A drag that started on this page (a queue row, a title link) is the page's own, not a link brought in.
  let ownDrag = false;
  document.addEventListener('dragstart', () => {
    ownDrag = true;
  });
  document.addEventListener('dragend', () => {
    ownDrag = false;
  });
  // Something brought in from outside: the add card says where it goes while it is held over the page.
  let over = 0;
  const holding = (on: boolean) => {
    card.classList.toggle('drop-target', on);
    dropNote.hidden = !on;
    (dropNote.lastElementChild as HTMLElement).textContent = t().dropHere;
  };
  const bringsLink = (event: DragEvent) =>
    !ownDrag &&
    [...(event.dataTransfer?.types ?? [])].some((type) => type === 'text/uri-list' || type === 'text/plain');
  document.addEventListener('dragenter', (event) => {
    if (!bringsLink(event) || !welcome()) return;
    over += 1;
    holding(true);
  });
  document.addEventListener('dragleave', (event) => {
    if (!bringsLink(event)) return;
    over = Math.max(0, over - 1);
    if (over === 0) holding(false);
  });
  document.addEventListener('dragover', (event) => {
    if (!bringsLink(event) || !welcome()) return;
    // Taken here, so the browser does not open the link in place of the panel (and stop the music here).
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });
  document.addEventListener('drop', (event) => {
    if (!bringsLink(event) || !welcome()) return;
    event.preventDefault();
    over = 0;
    holding(false);
    // The first address of a link list, else the text as it is.
    const list = event.dataTransfer?.getData('text/uri-list') ?? '';
    const text =
      list
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line && !line.startsWith('#')) ??
      event.dataTransfer?.getData('text/plain')?.trim() ??
      '';
    if (looksLikeAddress(text)) void submit('end', text, false);
  });

  watch(['lang', 'guild', 'me', 'player', 'queue', 'live'], draw);
  // The cards above and below may change their height (a title of two lines, the queue's head), and with them the
  // results' room.
  watch(['player', 'queue'], fitFound);
  // Another server: its results are its own to look up.
  watch(['guild'], () => {
    asking?.abort();
    known.clear();
    results = [];
    resultsFor = '';
    close();
  });
  watch(['lang'], () => {
    // The words of the list's state and its count follow the language; the results stay.
    if (!found.hidden && results.length > 0) show(resultsFor, results);
  });
  draw();
  return card;
}

/** The voice channel: where the bot is, the channels it could join, and who listens in browsers. */
export function voiceCard(): HTMLElement {
  const pill = h('span', { class: 'pill tone-idle' });
  const where = h('div', { class: 'where' });
  const leave = h('button', { class: 'key sm', type: 'button' });
  // With no bot, the host's way to one: the settings page's bot setup, opened (its words the Discord tile's key's).
  const setUp = h(
    'a',
    { class: 'key sm', href: '/settings?change=discord', 'data-route': 'settings', 'data-act': 'bot-set-up' },
    icon('bot'),
    h('span', null),
  );
  const top = h('div', { class: 'voice-now' }, icon('radio'), where, leave, setUp);
  const channels = h('ul', { class: 'channels scroll' });
  // A server's many channels fade out at an edge with more beyond it, as every list that scrolls.
  fadeEdges(channels);
  const listening = h('div', { class: 'listeners' });
  // Beside the people listening: inviting more of them (a listening link, or for the host a friend's login link).
  const invite = h(
    'button',
    { class: 'key sm', type: 'button', 'data-act': 'invite', 'aria-haspopup': 'dialog' },
    icon('user-plus'),
    h('span', { class: 'label' }),
  );
  invite.onclick = () => inviteDialog();
  // The voice channel's sound on one row, so the card grows by no more than a row: its icon, as every row of the card
  // starts with one (its words in their column), its volume (with a bot only), and its preset, which browsers listening
  // apply too, on a key that opens the presets (named in short on the key, in whole in its title and for screen
  // readers).
  const volume = h('input', { type: 'range', min: '0', max: '200', step: '5' });
  const volumeLevel = h('span', { class: 'num level' });
  const volumePart = h('label', { class: 'volume-part' }, volume, volumeLevel);
  // Without the volume (browser-only has none; a login that may not change the music has no slider to move), the row
  // says what it is about instead.
  const soundWord = h('span', { class: 'sound-word' });
  const presetKey = h('button', { class: 'key sm', type: 'button', 'aria-haspopup': 'dialog', 'data-act': 'sound' });
  // For a login that may not change it, the preset in words where the key would be: what plays, not a key to press.
  const presetWords = h('span', { class: 'preset-words' });
  const soundBox = h('div', { class: 'sound' }, icon('volume-2'), volumePart, soundWord, presetKey, presetWords);
  const card = h(
    'section',
    { class: 'card', 'aria-labelledby': 'voice-h' },
    h('div', { class: 'card-head' }, h('h2', { id: 'voice-h' }), pill),
    top,
    channels,
    soundBox,
    listening,
  );
  // While the volume is held (dragged, or moved by the keyboard), the slider is not moved back by the live updates.
  let held = false;

  const draw = () => {
    const words = t();
    const voice = state.voice;
    const browserOnly = state.status?.mode === 'browser-only';
    // Named for what it holds: the voice channel where there is a bot; without one, where the music plays (browsers),
    // its sound and who listens ("Voice channel" stood over "No Discord bot here").
    (card.querySelector('#voice-h') as HTMLElement).textContent = browserOnly ? words.listeningTogether : words.voice;
    const current = voice?.current ?? null;
    pill.className = `pill ${current ? 'tone-play' : 'tone-idle'}`;
    top.classList.toggle('joined', Boolean(current) && !browserOnly);
    // The box under the title says where the bot is (or that it is in no channel): a pill saying it too was the
    // same words twice. Browser-only is said once, in the top bar; here the card explains it.
    pill.hidden = true;
    fill(pill, h('span', { class: 'dot' }), current ? words.inVoice : words.notInVoice);
    // Setting up a bot is the host's alone (jukecord's own settings).
    setUp.hidden = !browserOnly || state.me?.kind !== 'host';
    // Its token saved, what is left is the restart.
    (setUp.lastElementChild as HTMLElement).textContent = state.botWaits ? words.restartNow : words.keyBotSetUp;
    top.classList.toggle('waits', browserOnly && state.botWaits);
    if (browserOnly) {
      fill(where, h('span', { class: 'muted' }, state.botWaits ? words.botWaits : words.noBot));
      leave.hidden = true;
      channels.hidden = true;
    } else {
      const people = voice?.channels.find((channel) => channel.id === current?.channelId)?.people;
      fill(
        where,
        // An empty name: the bot is in a channel this person cannot see in Discord.
        current ? h('b', null, current.name || words.hiddenChannel) : h('span', { class: 'muted' }, words.notInVoice),
        current && people !== undefined ? h('span', { class: 'faint' }, ` · ${words.people(people)}`) : null,
      );
      refill(leave, words.leave, icon('log-out'), words.leave);
      const control = mayControl();
      // The channels' Join keys, as Leave, only for whoever may move the bot (a login that may only look had them dim).
      // The channel the bot is in is the box's, not the list's (it showed twice).
      const list = (voice?.channels ?? []).filter((channel) => channel.id !== current?.channelId);
      // Rebuilt only when a channel, its people, the bot's place or the rights change: a listener coming or going
      // must not take the Join key from under the pointer.
      const sign = JSON.stringify([list, current?.channelId ?? null, control, state.lang]);
      // In the only channel there is: nothing more to list.
      channels.hidden = list.length === 0 && current !== null;
      // The channel whose Join the keyboard is on, to give it back once the list is drawn again (people come and go).
      const joining = channels.contains(document.activeElement)
        ? document.activeElement?.closest<HTMLElement>('[data-id]')?.dataset.id
        : undefined;
      const byKeyboard = document.activeElement?.matches(':focus-visible') ?? false;
      if (list.length === 0) {
        refill(channels, sign, h('li', { class: 'empty' }, words.noChannels));
      } else {
        refill(
          channels,
          sign,
          ...list.map((channel) => {
            const here = channel.id === current?.channelId;
            const join = h('button', { class: 'key sm', type: 'button' }, words.join);
            // Off while there is no state or the connection is away (drawReady turns it on in place).
            join.disabled = !playerReady(state.player, state.live);
            join.onclick = () =>
              void act(join, async () => {
                const id = guild();
                const voice = await api.join(id, channel.id);
                // The answer for a server no longer shown is dropped.
                if (state.guild?.id === id) update({ voice });
              });
            return h(
              'li',
              { class: `channel ${here ? 'current' : ''}`.trim(), dataset: { id: channel.id } },
              icon('volume-2'),
              // One line, cut short when long, its whole name the title (style.css).
              h('span', { class: 'name', title: channel.name, 'data-clip': 'ok' }, channel.name),
              h('span', { class: 'faint num' }, words.people(channel.people)),
              here ? h('span', { class: 'badge tone-play' }, words.botHere) : control ? join : null,
            );
          }),
        );
      }
      // Leave is there while the bot is in a channel: gone once it left, the keyboard goes on to the channels' first
      // Join; and from a Join whose channel the bot is in now, to Leave. Only the keyboard: after a press of the mouse,
      // Space pauses the music from anywhere on the page, and with the focus handed on it made the bot leave again.
      const leaving = leave.matches(':focus-visible');
      setShown(
        leave,
        Boolean(current) && control,
        ...(leaving ? [channels.querySelector<HTMLElement>('.key'), invite] : []),
      );
      if (joining !== undefined && !channels.contains(document.activeElement)) {
        const again = channels.querySelector<HTMLElement>(`[data-id="${CSS.escape(joining)}"] .key`);
        const next = again ?? (byKeyboard ? (leave.hidden ? invite : leave) : null);
        next?.focus({ preventScroll: true });
      }
    }
    // The voice channel's sound. The volume is the voice channel's alone (browser-only has none), and its slider and
    // the presets' key are for whoever may change the music; anyone else reads the preset in words (the sound, which
    // they hear), with no slider or key to press (both were dim).
    const sound = state.sound;
    const control = mayControl();
    const sliding = control && !browserOnly;
    volumePart.hidden = !sliding;
    soundWord.hidden = sliding;
    soundWord.textContent = words.soundName;
    volume.setAttribute('aria-label', words.voiceVolume);
    volume.title = words.voiceVolume;
    if (!held) volume.value = String(sound.volume);
    volumeLevel.textContent = `${held ? volume.value : sound.volume}%`;
    refill(
      presetKey,
      `${sound.preset}|${state.lang}`,
      icon('audio-lines'),
      words.presetsShort[sound.preset] ?? sound.preset,
      icon('chevron-down'),
    );
    // The key's short word in whole, with what it is for: to a screen reader and on hover.
    const presetLabel = `${words.soundName}: ${words.presets[sound.preset] ?? sound.preset}`;
    presetKey.setAttribute('aria-label', presetLabel);
    presetKey.title = presetLabel;
    setShown(presetKey, control);
    presetWords.hidden = control;
    presetWords.textContent = words.presets[sound.preset] ?? sound.preset;
    drawListening();
    drawReady();
  };
  // Every key of the card acts on the player or asks jukecord: off until the player's state has come (the sound and
  // the volume it shows are not known before it), and while the connection is away. Turned on or off in place, never by
  // drawing the card again (its faces would load their pictures again at every player snapshot).
  const drawReady = () => {
    const ready = playerReady(state.player, state.live);
    // The bot's setup is a link: without its address it is no link, and its look says it is off (style.css).
    if (ready) {
      setUp.setAttribute('href', '/settings?change=discord');
      setUp.dataset.route = 'settings';
      setUp.removeAttribute('aria-disabled');
      delete setUp.dataset.held;
    } else if (setUp === document.activeElement || setUp.dataset.held !== undefined) {
      // With the keyboard on it, it stays a link, which keeps the focus, and does nothing meanwhile (dom.ts holdWhile).
      setUp.dataset.held = '';
      setUp.setAttribute('aria-disabled', 'true');
    } else {
      setUp.removeAttribute('href');
      delete setUp.dataset.route;
      setUp.setAttribute('aria-disabled', 'true');
    }
    setOff(presetKey, !ready);
    setOff(leave, !ready);
    setOff(invite, !ready);
    setOff(volume, !ready);
    for (const join of channels.querySelectorAll<HTMLButtonElement>('.key')) setOff(join, !ready);
  };
  // Who listens in browsers: the words, as many faces as the row holds with Invite at its end (six at most), and how
  // many listen, in words, as the channels above say theirs ("3 people": faces alone, with no count, said nothing of
  // how many, and "+2" counted only the ones beyond the faces). Five faces and "+1" beside the words sent Invite onto
  // a line of its own at 1440 px.
  let fittedWidth = -1;
  // The row's words as drawn last, and whether Invite stands on their line (its top above their foot: a wrapped
  // Invite starts under the line).
  let label = h('span', { class: 'grow' });
  const together = () => invite.getBoundingClientRect().top < label.getBoundingClientRect().bottom;
  const drawListening = () => {
    const words = t();
    const people = state.listeners.people;
    (invite.querySelector('.label') as HTMLElement).textContent = words.invite;
    invite.title = words.inviteToListen;
    const most = Math.min(6, people.length);
    // The faces made once, so fitting moves them rather than making them (and their pictures) again.
    const faces = people.slice(0, most).map((person) => listenerFace(person));
    // The row with as many faces, and its whole words or its short ones ("In browsers", the whole ones its title).
    const row = (shown: number, short = false) => {
      label = h(
        'span',
        { class: 'grow', title: short ? words.listeningHere : null },
        short ? words.listeningShort : words.listeningHere,
      );
      // Invite stays on the page while what is before it is drawn again: taken off and put back, it dropped the
      // keyboard's focus each time someone came or went.
      for (const part of [...listening.childNodes]) if (part !== invite || !mayInvite()) part.remove();
      if (mayInvite() && invite.parentNode !== listening) listening.append(invite);
      const before = [
        icon('headphones'),
        label,
        ...(shown > 0 ? [h('span', { class: 'faces' }, ...faces.slice(0, shown))] : []),
        // Faces say who; the count says how many, all of them (nobody, with no face).
        h(
          'span',
          { class: 'faint num' },
          state.listeners.count > 0 ? words.people(state.listeners.count) : words.nobody,
        ),
      ];
      listening.prepend(...before);
    };
    row(most);
    fittedWidth = listening.clientWidth;
    // Nothing to give up (no Invite), or not laid out (a hidden card): as drawn.
    if (!mayInvite() || fittedWidth === 0 || together()) return;
    // The most faces that stand beside Invite, each person's colour: with the whole words, else with the short ones
    // (in English the count's words left a 1024 px window's column no room for a face, and 1440 px two of five); a
    // face is given up only where the short words leave it no room either.
    for (let shown = most; shown >= 1; shown -= 1) {
      for (const short of shown === most ? [true] : [false, true]) {
        row(shown, short);
        if (together()) return;
      }
    }
    // No face beside it: the count alone, with the short words.
    row(0, true);
    if (together()) return;
    // Not even the count beside it (a narrow column): every face on the first line, and Invite under them as before.
    row(most);
  };
  // Fitted again in the next frame (never inside the observer's own call, whose sizes it would change) when the row
  // has another width (the window), or when Invite went under the words since the fit with faces to give up (a font
  // came in after it and widened them). A fit that holds changes nothing, so this does not go round.
  let refit = 0;
  const fitSoon = () => {
    if (refit) return;
    refit = window.requestAnimationFrame(() => {
      refit = 0;
      const wrapped = mayInvite() && listening.contains(invite) && !together();
      if (listening.clientWidth !== fittedWidth || (wrapped && listening.querySelectorAll('.faces > *').length > 0))
        drawListening();
    });
  };
  new ResizeObserver(fitSoon).observe(listening);
  // Any of the panel's fonts coming in (a weight or a part of the alphabet first used by the faces or the count) takes
  // another width than the row was fitted with: fitted again, with more faces too if they fit now.
  document.fonts.addEventListener('loadingdone', () => drawListening());
  leave.onclick = () =>
    void act(leave, async () => {
      const id = guild();
      const voice = await api.leave(id);
      if (state.guild?.id === id) update({ voice });
    });
  // The volume says its number as it moves, and is sent when it is let go (or at each step of the keyboard).
  volume.onpointerdown = () => {
    held = true;
  };
  volume.oninput = () => {
    held = true;
    volumeLevel.textContent = `${volume.value}%`;
  };
  volume.onchange = () => {
    const id = guild();
    void act(null, async () => {
      const sound = await api.volume(id, Number(volume.value));
      if (state.guild?.id === id) update({ sound });
    }).finally(() => {
      held = false;
      draw();
    });
  };
  // Let go without a change (a click on the value it had): the live value shows again.
  volume.onblur = () => {
    held = false;
    draw();
  };
  presetKey.onclick = () => soundDialog();
  watch(['voice', 'listeners', 'lang', 'status', 'guild', 'me', 'sound', 'botWaits'], draw);
  watch(['player', 'live'], drawReady);
  draw();
  return card;
}

// The voice channel's presets, each with what it does: choosing one applies it in voice and in the browsers listening.
function soundDialog(): void {
  const words = t();
  const box = h('div', { class: 'menu-list' });
  const dialog = menuDialog(
    words.soundName,
    h(
      'div',
      null,
      // Who hears it: with no bot there is no voice channel to speak of.
      h(
        'p',
        { class: 'faint dialog-note' },
        state.status?.mode === 'browser-only' ? words.soundHintBrowsers : words.soundHint,
      ),
      box,
    ),
  );
  fill(
    box,
    ...SOUND_PRESETS.map((preset) => {
      const button = h(
        'button',
        {
          class: 'choice',
          type: 'button',
          'aria-pressed': String(state.sound.preset === preset),
          dataset: { preset },
        },
        h(
          'span',
          { class: 'grow' },
          h('span', null, words.presets[preset] ?? preset),
          h('span', { class: 'faint hint' }, words.presetHints[preset] ?? ''),
        ),
        icon('check', 'check'),
      );
      button.onclick = () => {
        dialog.close();
        const id = guild();
        void act(null, async () => {
          const sound = await api.sound(id, preset);
          if (state.guild?.id === id) update({ sound });
        });
      };
      return button;
    }),
  );
}

// Which list the history card shows: what played lately, or what this login liked (kept in this browser).
function libraryView(): 'history' | 'liked' {
  try {
    return localStorage.getItem('jukecord.library') === 'liked' ? 'liked' : 'history';
  } catch {
    return 'history';
  }
}

/**
 * A row of the history or of the liked tracks: its album, title and a line under it, its heart, and one key that lists
 * in words what adds it again (see libraryMenu), at every width: on a wide card (a 2560 px screen's) the list
 * gave way to three bare icons. Each only for a login that can press it: the heart for one that may like, the list for
 * one that may change the music (a login that may only look had them dim, three add icons on every row).
 */
function libraryRow(track: Track, id: string, sub: (HTMLElement | null)[]): HTMLElement {
  const words = t();
  const more = h(
    'button',
    {
      class: 'key sm square quiet lib-more',
      type: 'button',
      title: words.trackMenu,
      'aria-label': words.trackMenu,
      dataset: { key: 'more' },
    },
    icon('ellipsis'),
  );
  more.onclick = () => libraryMenu(track);
  // The heart and the list are off until the player's state has come, and while the connection is away: a like and an
  // add asked a jukecord that was not known to be there (historyCard turns them on in place).
  const heart = heartKey(track);
  const off = !playerReady(state.player, state.live);
  more.disabled = off;
  if (heart) heart.disabled = off;
  return h(
    'li',
    { class: 'row', dataset: { id } },
    album(track),
    h(
      'div',
      { class: 'text' },
      // Two lines at most (style.css); the whole title is its title.
      // The title's link, but on a touch screen, where the row's list (for whoever may change the music) opens the
      // source (titleOf).
      h('div', { class: 'name', title: track.title, 'data-clip': 'ok' }, titleOf(track)),
      subLine(...sub),
    ),
    // The heart, then the key that lists the rest.
    h('div', { class: 'acts' }, heart, mayControl() ? more : null),
  );
}

// A history or liked row's keys as a list, titled with the track, in the add card's order (from the gentlest to the one
// that cuts off what everyone hears): add again, play next, play now.
function libraryMenu(track: Track): void {
  const words = t();
  const box = h('div', { class: 'menu-list' });
  const dialog = menuDialog(track.title, box);
  // Each named for what it does (data-choice), as the row's keys were, so their order can be told.
  const choice = (key: string, name: IconName, text: string, run: () => Promise<unknown>) => {
    const button = h(
      'button',
      { class: 'choice', type: 'button', dataset: { choice: key } },
      icon(name),
      h('span', { class: 'grow' }, text),
    );
    button.onclick = () => {
      dialog.close();
      void act(null, run);
    };
    return button;
  };
  fill(
    box,
    choice('again', 'list-plus', words.addAgain, async () => added(await api.add(guild(), track.url))),
    choice('next', 'arrow-up-to-line', words.playNext, async () => added(await api.add(guild(), track.url, 'next'))),
    choice('now', 'play', words.playNow, async () => added(await api['play-now'](guild(), track.url))),
    // Where it plays from, which a touch screen's row title no longer opens (titleOf).
    sourceChoice(track, dialog),
  );
}

/** What played recently and what this login liked, one list at a time, with keys to play each again. */
export function historyCard(): HTMLElement {
  const count = h('span', { class: 'count' });
  const list = h('ol', { class: 'list scroll history' });
  // Its rows fade out at an edge with more beyond it, as the queue's.
  fadeEdges(list);
  // Within the keyboard's reach while its rows' keys are off (no state yet, the connection away) and their titles are
  // words (a touch screen).
  keepReachable(list);
  // The two lists, as a row of two choices; the card's heading names both, for screen readers.
  let view = libraryView();
  const choices = h('div', { class: 'seg library-seg', role: 'group' });
  const heading = h('h2', { id: 'history-h', class: 'sr' });
  // With the liked tracks shown: all of them into the queue.
  const addAll = h('button', { class: 'key sm quiet', type: 'button', 'data-act': 'likes-add' });
  const card = h(
    'section',
    { class: 'card fill', 'aria-labelledby': 'history-h' },
    h('div', { class: 'card-head' }, heading, choices, count, h('div', { class: 'tools' }, addAll)),
    list,
  );
  const drawChoices = () => {
    const words = t();
    choices.setAttribute('aria-label', words.listChoice);
    const likedCount = state.liked?.length ?? 0;
    fill(
      choices,
      ...(
        [
          ['history', words.history, null],
          ['liked', words.liked, likedCount > 0 ? likedCount : null],
        ] as const
      ).map(([value, label, number]) => {
        const button = h(
          'button',
          { type: 'button', 'aria-pressed': String(view === value), dataset: { view: value } },
          label,
          number === null ? null : h('span', { class: 'seg-count' }, String(number)),
        );
        button.onclick = () => {
          if (view === value) return;
          view = value;
          keep('library', value);
          draw();
          // The likes asked again when their list is opened: another tab or Discord may have changed them.
          if (value === 'liked') void refreshLikes();
        };
        return button;
      }),
    );
  };
  const draw = () => {
    const words = t();
    heading.textContent = words.library;
    // No count: it would only ever say how many entries were asked for.
    count.textContent = '';
    drawChoices();
    fill(addAll, icon('list-plus'), words.addAll);
    // With the liked tracks shown, for whoever may add them, while there are some to add (a dim key otherwise); off
    // until the player's state has come and while the connection is away, as the rows' keys.
    setShown(addAll, view === 'liked' && mayControl() && (state.liked?.length ?? 0) > 0);
    setOff(addAll, !playerReady(state.player, state.live));
    keepingFocus(list, () => {
      if (view === 'liked') {
        const liked = state.liked ?? [];
        if (liked.length === 0) fill(list, h('li', { class: 'empty' }, icon('heart'), words.noLiked));
        else
          fill(
            list,
            ...liked.map((entry) =>
              libraryRow(entry.track, `liked-${entry.track.id}`, [
                entry.track.uploader ? h('span', null, entry.track.uploader) : null,
                entry.track.durationMs !== null ? h('span', { class: 'num' }, clock(entry.track.durationMs)) : null,
              ]),
            ),
          );
        return;
      }
      if (state.history.length === 0) fill(list, h('li', { class: 'empty' }, icon('history'), words.noHistory));
      else
        fill(
          list,
          ...state.history.map((entry: HistoryEntry) =>
            // Who added it, when it played, its length (left out where the column is narrow: style.css).
            libraryRow(entry.track, `${entry.playedAt}-${entry.track.id}`, [
              rowBy(entry.addedBy, entry.addedByName),
              h('span', { dataset: { at: String(entry.playedAt) } }, ago(entry.playedAt)),
              entry.track.durationMs !== null ? h('span', { class: 'num' }, clock(entry.track.durationMs)) : null,
            ]),
          ),
        );
    });
  };
  addAll.onclick = () =>
    void act(addAll, async () => {
      added(await api['likes-add'](guild()));
    });
  watch(['history', 'lang', 'me', 'guild', 'liked'], draw);
  // The rows' hearts and lists turned on or off in place as the state comes and the connection goes and comes back,
  // never by drawing the rows again (their covers would be asked of a jukecord away, and every player snapshot would
  // draw them).
  let rowsReady = playerReady(state.player, state.live);
  watch(['player', 'live'], () => {
    const ready = playerReady(state.player, state.live);
    if (ready === rowsReady) return;
    rowsReady = ready;
    for (const key of list.querySelectorAll<HTMLButtonElement>('li.row .acts .key')) setOff(key, !ready);
    setOff(addAll, !ready);
  });
  draw();
  // "3 min ago" keeps up once a minute by changing those words only: rebuilt rows would drop the keyboard focus.
  window.setInterval(() => {
    for (const span of list.querySelectorAll<HTMLElement>('[data-at]')) span.textContent = ago(Number(span.dataset.at));
  }, 60_000);
  return card;
}

/** A listener's name as the panel says it: a guest, a friend and the host in the person's language, anyone else by
 * name (the host has no Discord name: the server says "Host"). */
export function listenerName(person: Omit<Listener, 'avatar'>): string {
  if (person.guest) return t().guest;
  if (person.friend) return t().friend;
  if (person.id === null) return t().host;
  return person.name;
}

/** A listener's face, small: a Discord picture or initials, and for a role (a guest, a friend, the host: no account,
 * no id) a person, as the account key shows it. */
export function listenerFace(person: Listener): HTMLElement {
  const role = Boolean(person.guest || person.friend || person.id === null);
  return face(listenerName(person), avatarUrl(person.id, person.avatar), 'sm', role);
}

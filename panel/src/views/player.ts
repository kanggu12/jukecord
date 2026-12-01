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
import { avatarUrl, cssUrl, face, fill, h, icon, keepingFocus, refill, setOff, subLine } from '../dom.ts';
import type { IconName } from '../icons.ts';
import { listenInCard, pressListen, resumesForGuest } from '../listening.ts';
import type { Live } from '../live.ts';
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
import { fadeEdges } from '../ui/fade.ts';
import { askDialog, confirmDialog, menuDialog, messageOf, problem, showDialog, toast } from '../ui/layers.ts';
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
      if (before === null) button.removeAttribute('aria-disabled');
      else button.setAttribute('aria-disabled', before);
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
 * A track's title in a row or on the playing card: a link to where it plays from, but on a touch screen where its
 * menu has "Open the source" (`menu`): there the title is the row's words (a finger aiming at the row met a link 15
 * px high that left jukecord), and the menu's choice goes there instead. With no menu (a guest's row) it stays the
 * link: its only way to the source.
 */
function titleOf(track: Track, menu: boolean): HTMLElement {
  if (menu && touchScreen()) return h('span', null, track.title);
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
  const pause = h('button', { class: 'key primary faces', type: 'button', 'data-act': 'pause' });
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
  // Brings the card back after Skip if no answer has done it by then.
  let skipTimer = 0;
  let drawnTrack: number | null | undefined;
  let drawnMode = '';

  const draw = () => {
    const player = state.player;
    const words = t();
    const playingTrack = player?.track ?? null;
    // The keys in the head are about the track playing: with none, neither is there (Lyrics for no track, and More
    // offering to stop after it, were keys that did nothing).
    // The Lyrics key says its name, and is there only where lyrics are looked up (JUKECORD_LYRICS).
    (lyricsKey.querySelector('.label') as HTMLElement).textContent = words.lyrics;
    lyricsKey.hidden = !state.status?.lyrics || !playingTrack;
    // The More key holds what changes the music: there for whoever may.
    moreKey.title = words.nowMore;
    moreKey.setAttribute('aria-label', words.nowMore);
    moreKey.hidden = !mayControl() || !playingTrack;
    // To stop after this track: said under it while it is so, with the key that plays on after it for whoever may.
    stopNote.hidden = !player?.stopAfter || !playingTrack;
    stopWords.textContent = words.stopsAfter;
    keepPlaying.textContent = words.keepPlaying;
    keepPlaying.title = words.keepPlayingHint;
    keepPlaying.setAttribute('aria-label', words.keepPlayingHint);
    keepPlaying.hidden = !mayControl();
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
    // under it. Before the first state the head says the connection's, as the bar's label does and in its colours:
    // connecting (the colour of a wait), or no live updates (refused for good, the colour of a problem). It said "Now
    // playing" there, over a body saying "Connecting" beside the bar's "Connecting".
    const headWords = !player
      ? state.live === 'refused'
        ? words.refused
        : words.connectingLive
      : status === 'idle'
        ? words.stopped
        : label;
    const headTone = !player ? (state.live === 'refused' ? 'bad' : 'pause') : tone;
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
      // A link, but where More holds "Open the source" on a touch screen (titleOf).
      const linked = !(mayControl() && touchScreen());
      refill(title, `${track.id}|${track.title}|${linked}`, titleOf(track, mayControl()));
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
      // Nothing playing: with tracks waiting, the Play key starts them; with none, adding one plays it.
      const hint = (state.queue?.items.length ?? 0) > 0 ? words.idleQueued : words.idleHint;
      refill(title, `idle|${words.idle}`, h('span', { class: 'muted' }, words.idle));
      refill(meta, `idle|${hint}`, h('span', null, hint));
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
    // With nothing playing, the key starts the queue (when there is one); before the first state it waits.
    setOff(pause, !player || !control || (!track && !queued), addField);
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
    setOff(skip, !maySkip() || !track, pause, addField);
    refill(stop, words.stop, icon('square'), h('span', { class: 'label' }, words.stop));
    stop.title = words.stop;
    setOff(stop, !control || !track, pause, addField);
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
    setOff(repeat, !control || !player, pause, addField);
    // The key with the focus is not drawn any more (the queue ran out under Stop, say): the focus goes to the first key
    // still drawn and on, else to the add field, never to the page.
    if (focused && focused.getClientRects().length === 0) {
      const next = [pause, skip, stop, repeat].find((key) => !key.hidden && !key.disabled) ?? addField;
      next?.focus({ preventScroll: true });
    }
    bar.setAttribute('aria-disabled', String(!control || !track || status === 'loading'));
    bar.setAttribute('aria-label', words.seekLabel);
    // Only for a login that may like: a guest has no likes (as it has no keys), and a login that may only look (a View
    // link) had a dim heart it could not press.
    like.hidden = !track || state.me?.kind === 'guest' || !mayLike();
    like.title = words.like;
    like.setAttribute('aria-label', words.like);
    like.setAttribute('aria-pressed', String(track !== null && isLiked(track.id)));
    tick();
  };

  // Moves the bar and the time; called four times a second while playing.
  const tick = () => {
    const player = state.player;
    if (!player?.track) return;
    const duration = player.durationMs ?? player.track.durationMs ?? 0;
    const at = dragging ?? positionNow(player, live.now());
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
  const seek = (ms: number) => {
    void act(null, () => api.seek(guild(), Math.max(0, Math.round(ms))));
  };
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
    seek(target);
  };
  bar.onkeydown = (event) => {
    if (bar.getAttribute('aria-disabled') === 'true' || !state.player) return;
    const step = event.key === 'ArrowRight' ? 10_000 : event.key === 'ArrowLeft' ? -10_000 : 0;
    if (!step) return;
    event.preventDefault();
    seek(positionNow(state.player, live.now()) + step);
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
  watch(['player', 'lang', 'guild', 'me'], drawAutoplay);
  drawAutoplay();

  // Long queues draw their first rows only, a hundred more at each press of the last row's key: a thousand rows
  // rebuilt on every change would hold a phone still for seconds.
  const PAGE = 100;
  let shownLimit = PAGE;

  // Dragging a row by its grip: which item, and where it would land.
  let dragged: QueueItem | null = null;
  // The items drawn last time (null before the first state, and again after a server switch), so a row that is new
  // can slide in.
  let drawnIds: Set<number> | null = null;
  // The search the rows were last drawn for: rows glide only from one unfiltered drawing to the next (the rows of a
  // search that ends are not where they were drawn, and would glide over each other).
  let drawnQuery = '';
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
        // the row's menu opens the source (titleOf): the row has one for whoever may change the music or like.
        h(
          'div',
          { class: 'name', title: item.track.title, 'data-clip': 'ok' },
          titleOf(item.track, control || mayLike()),
        ),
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
        dragged = item;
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
        let index = item.position + (before ? 0 : 1);
        if (dragged.position < index) index -= 1;
        const moving = dragged;
        // Landing past the rows drawn: the next rows are drawn too, so it stays in sight.
        if (index >= shownLimit - 1) shownLimit += PAGE;
        void act(null, () => api.move(guild(), moving.id, index));
      };
      // Alt+arrow moves a row with the keyboard.
      element.onkeydown = (event) => {
        if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
        event.preventDefault();
        const up = event.key === 'ArrowUp';
        // The first row has no place above it and the last none below: nothing to ask for (jukecord would refuse a
        // place past the end).
        if (up ? item.position === 0 : item.position >= (state.queue?.items.length ?? 0) - 1) return;
        const index = item.position + (up ? -1 : 1);
        // Moving past the rows drawn draws the next ones, so the row (and the focus on it) stays in sight.
        if (index >= shownLimit) shownLimit += PAGE;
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
    tools.hidden = state.me?.kind === 'guest' || !known;
    // A tool left out, or turned off, with the keyboard's focus on it (Clear, Remove duplicates with nothing left to
    // remove) hands it to the queue's search, Playlists, or the add field: the list may be empty now.
    const addField = document.getElementById('add-input');
    for (const key of [shuffle, turns, dedupe, clear]) setShown(key, control && items > 0, search, load, addField);
    // Save keeps the queue as a playlist, or the track playing alone when nothing waits.
    setShown(save, control && (items > 0 || Boolean(state.player?.track)), search, load, addField);
    // Drawn but off while they can do nothing with the tracks there are (one track to shuffle).
    setOff(shuffle, items < 2, search, load, addField);
    setOff(turns, items < 2, search, load, addField);
    setOff(dedupe, items < 2, search, load, addField);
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

  const draw = () => {
    const words = t();
    const items = state.queue?.items ?? [];
    const control = mayControl();
    (card.querySelector('#queue-h .name') as HTMLElement).textContent = words.queue;
    // With nothing queued there is nothing to search (a search field over an empty list was live and found nothing):
    // left out, and a search typed before the queue ran out is let go with it, so the rows show whole when tracks
    // come again. The keyboard on it goes on to the add field above.
    const queued = items.length > 0;
    if (!queued) search.value = '';
    setShown(searchField, queued, document.getElementById('add-input'));
    // The card ends at its message where its column may end, the head holding its title and the keys that still do
    // something (style.css).
    card.classList.toggle('nothing-queued', !queued);
    drawTools();
    const total = items.reduce((sum, item) => sum + (item.track.durationMs ?? 0), 0);
    // "13 tracks · 39 min in all": the number with its unit, and the length in words as every length of time is
    // written (a track's own length stays a clock).
    // While searching, how many of the tracks the search shows.
    const searching = search.value.trim() !== '';
    const matching = searching
      ? items.filter((item) =>
          [item.track.title, item.track.uploader ?? '', item.addedByName ?? ''].some((text) =>
            text.toLowerCase().includes(search.value.trim().toLowerCase()),
          ),
        ).length
      : items.length;
    count.textContent =
      items.length === 0
        ? ''
        : searching
          ? words.tracksOf(matching, items.length)
          : `${words.tracks(items.length)} · ${words.total(lengthText(rounded(total), state.lang))}`;
    fitSearchWords();
    search.setAttribute('aria-label', words.searchQueue);
    clearSearch.hidden = !searching;
    clearSearch.title = words.clearSearch;
    clearSearch.setAttribute('aria-label', words.clearSearch);
    for (const [button, label] of [
      [shuffle, words.shuffle],
      [turns, words.takeTurnsKey],
      [dedupe, words.dedupe],
      [save, words.save],
      // Named for what it opens, the saved playlists, which anyone may look at ("Load" stayed lit for someone who
      // could not load); their rows load.
      [load, words.playlists],
      [clear, words.clear],
    ] as const) {
      (button.querySelector('.label') as HTMLElement).textContent = label;
      button.title = label;
    }
    // Take turns says on its key what it does in a word or two (one more word would push the tools onto a second
    // line of a laptop's card), and in whole to the pointer and to screen readers.
    turns.title = words.takeTurnsNow;
    turns.setAttribute('aria-label', words.takeTurnsNow);
    toolsMore.title = words.queueTools;
    toolsMore.setAttribute('aria-label', words.queueTools);
    // The rows, filtered by the search; the scroll position survives the redraw.
    const query = search.value.trim().toLowerCase();
    const shown = query
      ? items.filter((item) =>
          [item.track.title, item.track.uploader ?? '', item.addedByName ?? ''].some((text) =>
            text.toLowerCase().includes(query),
          ),
        )
      : items;
    const scroll = list.scrollTop;
    // Rows glide from one unfiltered drawing to the next, with motion on: not while searching, and not on the drawing
    // that ends a search (its rows were drawn at their filtered places).
    const glide = moving() && !query && drawnQuery === '';
    // Where each row stands on the screen now (with any glide still under way), to glide it from there to its new
    // place after the redraw. Only reads: they take one layout between them.
    const before = new Map<string, number>();
    if (glide) {
      for (const element of list.querySelectorAll<HTMLElement>('li.row'))
        before.set(element.dataset.id ?? '', element.getBoundingClientRect().top);
    }
    // Forgotten: removals of items the queue no longer has (done), and of ones it still has after a few seconds (the
    // queue message that would take them away did not come; they show again).
    for (const [id, asked] of leavingIds) {
      if (Date.now() - asked > LEAVE_MS || !items.some((item) => item.id === id)) leavingIds.delete(id);
    }
    // After the redraw (a move with Alt+arrow, a track added by someone else) the same key of the same row gets the
    // keyboard focus back.
    keepingFocus(list, () => {
      if (!state.queue) {
        // No state yet: while connecting, said where the rows will be (an empty box said nothing), not "the queue is
        // empty"; refused for good, an empty list (the playing card says why).
        fill(
          list,
          state.live === 'refused'
            ? null
            : h('li', { class: 'empty connecting' }, icon('loader-circle', 'spin'), words.connectingTo),
        );
      } else if (items.length === 0) {
        // Empty: what to add, and where (the add card is right above), for someone who may add.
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
              control ? h('div', { class: 'faint' }, words.queueEmptyHint) : null,
            ),
          ),
        );
      } else if (shown.length === 0) {
        fill(list, h('li', { class: 'empty' }, icon('search'), words.noMatch));
      } else {
        const rows = document.createDocumentFragment();
        for (const item of shown.slice(0, shownLimit)) {
          const element = row(item, control);
          // Added since the last drawing (by anyone): it slides in. Not on the first drawing, nor in a search.
          if (drawnIds && !query && !drawnIds.has(item.id) && moving()) element.classList.add('enter');
          // Its removal is under way (this drawing is for another change): it stays out of sight, as it left, and
          // its key stays done with.
          if (leavingIds.has(item.id) && moving()) {
            element.classList.add('gone');
            element.querySelector('[data-key="remove"]')?.setAttribute('aria-disabled', 'true');
          }
          rows.append(element);
        }
        // The rest waits behind one key, which draws the next hundred.
        const left = shown.length - shownLimit;
        if (left > 0) {
          const more = h('button', { class: 'key sm', type: 'button' }, words.showMore(Math.min(PAGE, left), left));
          more.onclick = () => {
            const first = shownLimit;
            shownLimit += PAGE;
            draw();
            // The keyboard continues at the first row just drawn (the key itself is gone).
            list.querySelectorAll<HTMLElement>('li.row')[first]?.querySelector<HTMLElement>('a')?.focus();
          };
          rows.append(h('li', { class: 'more-rows' }, more));
        }
        list.replaceChildren(rows);
      }
    });
    list.scrollTop = scroll;
    if (glide && before.size > 0) glideRows(before);
    if (state.queue) drawnIds = new Set(items.map((item) => item.id));
    drawnQuery = query;
  };

  // Each row that was drawn before glides from its old place on the screen to its new one. Every position is read
  // first and every animation started after: an animation started between two reads makes the next read lay the page
  // out again, once per row (with a thousand queued and a hundred rows drawn, that held a phone still for most of a
  // second at each track start). Rows out of sight before and after are left alone; a row coming from further away
  // than the window is tall (a shuffle) fades in where it lands instead of streaking across the list.
  const glideRows = (before: Map<string, number>) => {
    // What of the list is seen: its box, inside the window (on a phone the page scrolls, and the list with it).
    const frame = list.getBoundingClientRect();
    const top = Math.max(frame.top, 0);
    const bottom = Math.min(frame.bottom, window.innerHeight);
    // The reads: where each row that was drawn before stands now, and how tall it is.
    const moves: { element: HTMLElement; from: number; to: number; height: number }[] = [];
    for (const element of list.querySelectorAll<HTMLElement>('li.row')) {
      const from = before.get(element.dataset.id ?? '');
      // New since the last drawing: it slides in by its own class instead.
      if (from === undefined) continue;
      const box = element.getBoundingClientRect();
      moves.push({ element, from, to: box.top, height: box.height });
    }
    // Whether a row standing at `at` shows any of itself in the list's seen part.
    const seen = (at: number, height: number) => at + height > top && at < bottom;
    // The writes: the animations, with no read between them.
    for (const { element, from, to, height } of moves) {
      const shift = from - to;
      // Not moved, or out of sight all the way: nothing anyone would see.
      if (Math.abs(shift) < 0.5 || (!seen(from, height) && !seen(to, height))) continue;
      if (Math.abs(shift) > window.innerHeight) {
        // From (or to) further than a window away: it fades in where it lands; leaving for far away, it just goes.
        if (seen(to, height)) element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' });
        continue;
      }
      // From its old place to its new one, settling like the panel's other movements.
      element.animate([{ transform: `translateY(${shift}px)` }, { transform: 'none' }], {
        duration: 320,
        easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
      });
    }
  };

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
      button.disabled = source.disabled;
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
    const name = await askDialog({
      title: words.saveTitle,
      text: words.saveText,
      placeholder: words.playlistName,
      ok: words.save,
    });
    if (!name) return;
    const saved = await act(save, () => api['playlist-save'](guild(), name));
    if (saved) toast(`${saved.name} · ${words.tracks(saved.size)}`);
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
  watch(['queue', 'lang', 'guild', 'me', 'live'], draw);
  // Whether there is anything to save (a track playing, with nothing queued) follows the player too.
  watch(['player'], drawTools);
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
      // Gone from the queue meanwhile (played, removed by someone else): nothing to do.
      const current = now();
      if (current) void act(null, () => run(current.position));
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
    const next = await askDialog({ title: words.rename, placeholder: words.newName, value: name, ok: words.rename });
    // Not made busy: a disabled key drops the keyboard focus, which the drawing after must keep.
    if (next && next !== name && (await act(null, () => api['playlist-rename'](guild(), name, next))) !== undefined)
      changed();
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
  const box = h(
    'div',
    { class: 'import-form' },
    h('p', { class: 'import-text' }, words.importText),
    h(
      'div',
      { class: 'labelled' },
      h('label', { class: 'field-label', for: 'import-name' }, words.playlistName),
      h('label', { class: 'field' }, name),
    ),
    h(
      'div',
      { class: 'labelled' },
      h('label', { class: 'field-label', for: 'import-list' }, words.importList),
      paste,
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
    // No name yet: the file's own, without its extension.
    if (!name.value.trim()) name.value = file.name.replace(/\.[a-z0-9]{2,5}$/i, '').slice(0, 100);
  };
  go.onclick = async () => {
    const title = name.value.trim();
    if (!title) {
      name.focus();
      return;
    }
    if (!paste.value.trim()) {
      paste.focus();
      return;
    }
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
  // Add is the main key, as it is what Enter does: in a shared queue, the key that draws the eye must not be Play now,
  // which cuts off the track everyone is hearing.
  const add = h('button', { class: 'key primary', type: 'submit', dataset: { at: 'end' } });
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
  // The last add's refusal and the server it was for: said in the panel's language of the moment, and only while that
  // server is shown (another server's refusal is not this one's).
  let refused: { guild: string; reason: unknown } | null = null;
  const keyOf = (where: Where) => (where === 'end' ? add : where === 'next' ? next : now);
  const draw = () => {
    const words = t();
    if (refused && refused.guild !== guild()) refused = null;
    failed.hidden = refused === null;
    failed.textContent = refused ? refusal(refused.reason) : '';
    input.placeholder = words.addPlaceholder;
    input.setAttribute('aria-label', words.addPlaceholder);
    card.setAttribute('aria-label', words.add);
    if (busy !== add) fill(add, icon('list-plus'), words.add);
    if (busy !== next) fill(next, icon('arrow-up-to-line'), words.playNext);
    if (busy !== now) fill(now, icon('play'), words.playNow);
    // Each key's key in the field (Enter, Shift+Enter, Ctrl+Enter or Cmd+Enter), in its title and for screen readers.
    for (const [key, name, keys, aria] of [
      [add, words.add, 'Enter', 'Enter'],
      [next, words.playNext, 'Shift+Enter', 'Shift+Enter'],
      [now, words.playNow, 'Ctrl+Enter', 'Control+Enter Meta+Enter'],
    ] as const) {
      key.title = `${name} (${keys})`;
      key.setAttribute('aria-keyshortcuts', aria);
    }
    const control = mayControl();
    // Before the first state (connecting) there is nothing to add to yet: the field and its keys are off until the
    // player's state comes (they looked ready beside a card saying it was connecting).
    const ready = state.player !== null;
    input.disabled = !control || !ready;
    // While an add runs the keys are busy, not disabled: a disabled key drops the keyboard focus.
    for (const key of [add, next, now]) {
      key.disabled = !control || !ready;
      if (busy !== null) key.setAttribute('aria-disabled', 'true');
      else key.removeAttribute('aria-disabled');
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

  // Words worth searching: two letters or more, not an address, from someone who may add.
  const searchable = (text: string) => text.length >= 2 && !looksLikeAddress(text) && mayControl();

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

  const close = () => {
    found.hidden = true;
    card.classList.remove('found-fit');
    list.style.maxHeight = '';
    list.style.marginBottom = '';
    input.setAttribute('aria-expanded', 'false');
    setActive(-1);
  };

  // The list ends on whole rows: the row its foot cuts shows at least half of itself (which says there is more to
  // scroll to), or none of it: the list stops at the row before it, with the room of its own padding under it (a few
  // pixels of a cover's top edge over the line of keys read as a mistake, and so did the cover's ring alone). Measured
  // with the list's top at its start; asked again whenever the room may have changed (the results, the window, the
  // cards around it).
  const fitFound = () => {
    list.style.maxHeight = '';
    list.style.marginBottom = '';
    if (found.hidden || results.length === 0) return;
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
  window.addEventListener('resize', fitFound);

  // Opens the list under the field, in the card, so the field stays where it is. In two columns, where the page does
  // not scroll, the list shares its column with the queue under the card (found-fit, in the style): it gives way to
  // three of the queue's rows, or takes their room on a short window; grown with it, the card pushed the queue down to
  // its head and a sliver of a row. In one column the page scrolls, and the list lengthens it.
  const open = () => {
    if (!found.hidden) return;
    const pageScrolls = document.documentElement.scrollHeight > window.innerHeight + 1;
    card.classList.toggle('found-fit', !pageScrolls && !window.matchMedia(ONE_COLUMN).matches);
    found.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    fitFound();
  };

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
    list.removeAttribute('aria-busy');
    searchState.hidden = results.length > 0;
    fill(searchState, results.length > 0 ? null : words.foundNone);
    said.textContent = results.length > 0 ? words.foundCount(results.length) : words.foundNone;
    setActive(-1);
    open();
    // Open already (new words), the rows changed: the list ends on whole rows again.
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
  // What waits for its turn: links pasted or dropped while an add runs (one at a time from this card, in order).
  const waiting: { where: Where; text: string; fromField: boolean }[] = [];
  // Every key looks the input up; while that runs (a playlist can take seconds) the key says so. `text` is what to
  // add: a picked result's address, a dropped link, or (left out) what is typed.
  const submit = async (where: Where, text?: string, fromField = true): Promise<void> => {
    const what = (text ?? input.value).trim();
    if (!what) {
      input.focus();
      return;
    }
    if (busy) {
      // A link dropped meanwhile waits its turn; a second press of a key (Enter again, another key) is the first one's.
      if (!fromField && waiting.length < 10) waiting.push({ where, text: what, fromField });
      return;
    }
    const button = keyOf(where);
    busy = button;
    refused = null;
    fill(button, icon('loader-circle', 'spin'), t().adding);
    draw();
    let failure: unknown = null;
    let result: Awaited<ReturnType<typeof api.add>> | null = null;
    try {
      result = await (where === 'now' ? api['play-now'](guild(), what) : api.add(guild(), what, where));
    } catch (error) {
      failure = error;
    }
    // The key gets its own words back.
    busy = null;
    draw();
    if (result) {
      // From the field (typed, or a result picked): the field is cleared and the list goes.
      if (fromField) {
        input.value = '';
        results = [];
        resultsFor = '';
        close();
      }
      added(result);
    } else if (fromField) {
      // From the field: said under it, where the person is looking (see failed above), and nowhere else.
      refused = { guild: guild(), reason: failure };
      draw();
    } else {
      // A link pasted or dropped anywhere on the page: the field may be out of sight (a phone's page scrolled), so the
      // bar says it, and the line under the field (for what was typed there) says nothing.
      toast(refusal(failure), 'bad', 'circle-alert');
    }
    const after = waiting.shift();
    if (after) void submit(after.where, after.text, after.fromField);
  };
  // A new try (typing) takes the last refusal away.
  input.addEventListener('input', () => {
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
    mayControl() && !card.closest('[hidden]') && !document.querySelector('.dialog, .sheet') && Boolean(state.guild);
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

  watch(['lang', 'guild', 'me', 'player', 'queue'], draw);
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
    (card.querySelector('#voice-h') as HTMLElement).textContent = words.voice;
    const voice = state.voice;
    const browserOnly = state.status?.mode === 'browser-only';
    const current = voice?.current ?? null;
    pill.className = `pill ${current ? 'tone-play' : 'tone-idle'}`;
    top.classList.toggle('joined', Boolean(current) && !browserOnly);
    // The box under the title says where the bot is (or that it is in no channel): a pill saying it too was the
    // same words twice. Browser-only is said once, in the top bar; here the card explains it.
    pill.hidden = true;
    fill(pill, h('span', { class: 'dot' }), current ? words.inVoice : words.notInVoice);
    // Setting up a bot is the host's alone (jukecord's own settings).
    setUp.hidden = !browserOnly || state.me?.kind !== 'host';
    (setUp.lastElementChild as HTMLElement).textContent = words.keyBotSetUp;
    if (browserOnly) {
      fill(where, h('span', { class: 'muted' }, words.noBot));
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
      // Leave and the channels' Join keys only for whoever may move the bot (a login that may only look had them dim).
      leave.hidden = !current || !control;
      // The channel the bot is in is the box's, not the list's (it showed twice).
      const list = (voice?.channels ?? []).filter((channel) => channel.id !== current?.channelId);
      // Rebuilt only when a channel, its people, the bot's place or the rights change: a listener coming or going
      // must not take the Join key from under the pointer.
      const sign = JSON.stringify([list, current?.channelId ?? null, control, state.lang]);
      // In the only channel there is: nothing more to list.
      channels.hidden = list.length === 0 && current !== null;
      if (list.length === 0) {
        refill(channels, sign, h('li', { class: 'empty' }, words.noChannels));
      } else {
        refill(
          channels,
          sign,
          ...list.map((channel) => {
            const here = channel.id === current?.channelId;
            const join = h('button', { class: 'key sm', type: 'button' }, words.join);
            join.onclick = () =>
              void act(join, async () => {
                const id = guild();
                const voice = await api.join(id, channel.id);
                // The answer for a server no longer shown is dropped.
                if (state.guild?.id === id) update({ voice });
              });
            return h(
              'li',
              { class: `channel ${here ? 'current' : ''}`.trim() },
              icon('volume-2'),
              // One line, cut short when long, its whole name the title (style.css).
              h('span', { class: 'name', title: channel.name, 'data-clip': 'ok' }, channel.name),
              h('span', { class: 'faint num' }, words.people(channel.people)),
              here ? h('span', { class: 'badge tone-play' }, words.botHere) : control ? join : null,
            );
          }),
        );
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
      fill(
        listening,
        icon('headphones'),
        label,
        shown > 0 ? h('span', { class: 'faces' }, ...faces.slice(0, shown)) : null,
        // Faces say who; the count says how many, all of them (nobody, with no face).
        h(
          'span',
          { class: 'faint num' },
          state.listeners.count > 0 ? words.people(state.listeners.count) : words.nobody,
        ),
        mayInvite() ? invite : null,
      );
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
  watch(['voice', 'listeners', 'lang', 'status', 'guild', 'me', 'sound'], draw);
  draw();
  return card;
}

// The voice channel's presets, each with what it does: choosing one applies it in voice and in the browsers listening.
function soundDialog(): void {
  const words = t();
  const box = h('div', { class: 'menu-list' });
  const dialog = menuDialog(
    words.soundName,
    h('div', null, h('p', { class: 'faint dialog-note' }, words.soundHint), box),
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
  return h(
    'li',
    { class: 'row', dataset: { id } },
    album(track),
    h(
      'div',
      { class: 'text' },
      // Two lines at most (style.css); the whole title is its title.
      // The title's link, but on a touch screen where the row's list (for whoever may change the music) opens the
      // source (titleOf).
      h('div', { class: 'name', title: track.title, 'data-clip': 'ok' }, titleOf(track, mayControl())),
      subLine(...sub),
    ),
    // The heart, then the key that lists the rest.
    h('div', { class: 'acts' }, heartKey(track), mayControl() ? more : null),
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
    // With the liked tracks shown, for whoever may add them, while there are some to add (a dim key otherwise).
    setShown(addAll, view === 'liked' && mayControl() && (state.liked?.length ?? 0) > 0);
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

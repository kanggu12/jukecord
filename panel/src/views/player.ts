/**
 * What the player screen's cards share: the disc and the album picture, doing an action from a key, going to another
 * place in the track, likes, the rows' titles and who added them, and what was added. The cards are each a module of
 * their own: now.ts (what plays now), queue.ts, add.ts, voice.ts and history.ts.
 *
 * Each card builds its elements once and redraws only the parts that change, when the state it watches changes.
 * The progress bar moves on a 4-per-second timer only while something plays; nothing moves while idle or paused.
 */

import { translate } from '../../../src/core/say.ts';
import { ApiError, api, coverUrl, type Listener, type Player, type Track } from '../api.ts';
import { avatarUrl, cssUrl, face, h, held, icon } from '../dom.ts';
import { listenInCard, type MainKey, mainKey } from '../listening.ts';
import { isLiked, mayControl, maySkip, positionNow, state, t, update } from '../state.ts';
import { messageOf, problem, toast } from '../ui/layers.ts';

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

/** The disc's mode from the player's status. */
export function discMode(player: Player | null): 'playing' | 'paused' | 'idle' {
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

/** The server shown (the panel only draws cards once one is chosen). */
export function guild(): string {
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

/** Sets what draws the bar at the place asked for: the playing card's, once it is made (now.ts). */
export function drawPlaceWith(draw: () => void): void {
  drawPlace = draw;
}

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

/** Whether this login may like (a token that may only look may not). */
export function mayLike(): boolean {
  return Boolean(state.me) && state.me?.scope !== 'read';
}

/**
 * A heart that likes a track (pressed: liked), small for rows; none for a login that may not like (it had one, dim).
 */
export function heartKey(track: Track): HTMLButtonElement | null {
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

/**
 * "added by Alice" / "added by the host" / "added by Autoplay" (autoplay's rows carry "autoplay" for who added them).
 */
export function addedBy(id: string | null, name: string | null): string {
  if (id === 'autoplay') return t().byAutoplay;
  return id ? t().addedBy(name ?? id) : t().byHost;
}

/**
 * Who added a track, in a row's line: "by Alice" (in Korean the name first already), first after a mark like "Next", so
 * the room a phone's row lacks is taken from the time and the length, never from the person, who is the point of the
 * line (at the line's end "added by the ..." lost the name on every phone and tablet).
 */
export function rowBy(id: string | null, name: string | null): HTMLElement {
  const words = t();
  const text = id === 'autoplay' ? words.rowByAutoplay : id ? words.rowBy(name ?? id) : words.rowByHost;
  return h('span', { class: 'by' }, text);
}

/** Whether the pointer is a finger (a phone, a tablet): a row is pressed whole there, never a few words of it. */
export function touchScreen(): boolean {
  return window.matchMedia('(pointer: coarse)').matches;
}

/**
 * A track's title in a row or on the playing card: a link to where it plays from, but on a touch screen the row's words
 * (a finger aiming at the row met a link 15 px high that left jukecord), for every login: a row menu, where there is
 * one, has "Open the source" instead. A guest's rows and a View link's have none, and their titles were those links.
 */
export function titleOf(track: Track): HTMLElement {
  if (touchScreen()) return h('span', null, held(track.title));
  return h('a', { href: track.url, target: '_blank', rel: 'noopener noreferrer' }, held(track.title));
}

/**
 * "Open the source" in a menu titled with a track: its page where it plays from, in a new tab, as its title's link
 * opens it with a mouse. The menu closes once the link has been followed. `site`: the site's name under the words, in a
 * list whose choices each have a line under their name (the playing card's More), so every row's first line stands
 * where the others' do.
 */
export function sourceChoice(track: Track, dialog: { close: () => void }, site = false): HTMLElement {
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
export function transportKeys(): 'all' | 'skip' | 'none' {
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

/**
 * What an add did, as a toast: how many went in and what was left out. When nothing was playing the first began at once
 * and is the playing track, not in the queue: "Added 1 track" sent people to look for it there.
 */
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

/**
 * An add's refusal as the add card says it: "Could not add:" and jukecord's reason in the panel's language, in the
 * middle of the sentence (no capital); a request that never reached jukecord says so on its own.
 */
export function refusal(reason: unknown): string {
  return reason instanceof ApiError ? t().couldNotAdd(translate(reason.message, state.lang)) : messageOf(reason);
}

/** Where an add puts what it finds: the end of the queue, next, or playing now. */
export type Where = 'end' | 'next' | 'now';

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

/**
 * The player screen's library card: what played recently, and the tracks this login liked.
 */

import { api, type HistoryEntry, type Track } from '../api.ts';
import { fill, h, icon, keepingFocus, setOff, subLine } from '../dom.ts';
import type { IconName } from '../icons.ts';
import { playerReady } from '../ready.ts';
import { keep, mayControl, state, t, watch } from '../state.ts';
import { clock } from '../time.ts';
import { fadeEdges, keepReachable } from '../ui/fade.ts';
import { menuDialog } from '../ui/layers.ts';
import {
  act,
  added,
  ago,
  album,
  guild,
  heartKey,
  refreshLikes,
  rowBy,
  setShown,
  sourceChoice,
  titleOf,
} from './player.ts';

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

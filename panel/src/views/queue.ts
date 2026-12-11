/**
 * The player screen's queue: its rows, reordering them, the menu of a track, and the playlists (saving the queue as
 * one, playing one, a file in and out).
 */

import { api, type PlaylistFile, type QueueItem } from '../api.ts';
import { fill, h, icon, keepingFocus, setAttr, setOff, setWords, subLine } from '../dom.ts';
import type { IconName } from '../icons.ts';
import { playerReady } from '../ready.ts';
import { placeRows } from '../rows.ts';
import { isLiked, mayControl, state, t, watch } from '../state.ts';
import { clock, lengthText, rounded } from '../time.ts';
import { fadeEdges, keepReachable } from '../ui/fade.ts';
import { askDialog, confirmDialog, menuDialog, missing, problem, showDialog, toast } from '../ui/layers.ts';
import { autoplayDialog } from './now.ts';
import {
  act,
  added,
  album,
  guild,
  mayLike,
  moving,
  rowBy,
  setShown,
  sourceChoice,
  titleOf,
  toggleLike,
  touchScreen,
} from './player.ts';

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

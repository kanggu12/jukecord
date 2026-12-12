/**
 * The player screen's card for adding tracks: an address, or a search with its results, played now, next or last.
 */

import { sayError } from '../../../src/core/say.ts';
import { ApiError, api, type SearchResult, searchCoverUrl } from '../api.ts';
import { ONE_COLUMN } from '../columns.ts';
import { fill, h, held, icon, refill, setOff } from '../dom.ts';
import type { IconName } from '../icons.ts';
import { browserPlatform, commandKey, composing, playerReady } from '../ready.ts';
import { lookOnlyWhy, mayControl, state, t, update, watch } from '../state.ts';
import { clock } from '../time.ts';
import { fadeEdges } from '../ui/fade.ts';
import { toast } from '../ui/layers.ts';
import { added, guild, pageMain, refusal, type Where } from './player.ts';

/**
 * Whether typed text is an address (with or without its scheme) rather than search words, by the rule the server
 * reads it with (src/media/source.ts, parseInput): an address is added as it is, words are searched.
 */
export function looksLikeAddress(text: string): boolean {
  const trimmed = text.trim();
  if (/\s/.test(trimmed)) return false;
  return /^https?:\/\/\S+$/i.test(trimmed) || /^[a-z0-9-]+(\.[a-z0-9-]+)+\/\S*$/i.test(trimmed);
}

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
        h('span', { class: 'name', title: result.title, 'data-clip': 'ok' }, held(result.title)),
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
    // A key that ends a word being made (Enter, an arrow, Escape) is the input method's.
    if (composing(event)) return;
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

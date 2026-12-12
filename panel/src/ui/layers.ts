/**
 * The layers above the page: toasts (inside the top bar), sheets (from under the bar to the window's end) and
 * dialogs (centred, over a dark scrim; a list of choices on a phone is a sheet at the window's foot instead). Each is
 * drawn by the panel, never by the browser (no alert, confirm or prompt), and each closes with Escape.
 *
 * Toasts never float over the cards: they take the free space in the bar, one at a time, so they cannot cut across
 * another box's edge (on a narrow window the toast is itself a strip of the bars' glass, as wide as the window, right
 * above the listening bar); while a dialog is open, whose shade covers the bar, they are said in the dialog, as its
 * own words. Sheets hang below the bar, under it, with the scrim under the bar too, so the bar and its toasts stay
 * readable over them. The system's Back closes the layer on top.
 *
 * A dialog's keys stand in one order everywhere: the key that leaves (Cancel, Close, Back) first, the main key last,
 * at the dialog's right.
 */

import { sayError, translate } from '../../../src/core/say.ts';
import { ApiError } from '../api.ts';
import { h, held, icon } from '../dom.ts';
import { wholeEnd } from '../i18n.ts';
import type { IconName } from '../icons.ts';
import { composing } from '../ready.ts';
import { state, t } from '../state.ts';
import { fadeEdges } from './fade.ts';

/**
 * What a toast says by its icon's colour: something done (no colour: the second ink), something to look at (the pause
 * colour, which the log's warnings wear too), or a problem. Not the play or load colours: they are the player's states,
 * and a toast saying something was done is neither playing nor getting ready (its tick was the sky blue of "Getting
 * ready", a vote's the pause amber, an import's the play green).
 */
type Tone = 'done' | 'pause' | 'bad';

let toastTimer = 0;
// The toast shown now, and when its time ends. Put by while a dialog opened after it is over it: the place it was said in
// and the time it had left.
let shown: { element: HTMLElement; ends: number; by?: { place: Element; left: number } } | null = null;

/**
 * Shows a short message in the bar: what happened, in a few words. While a dialog is open the bar is under its shade,
 * so the message is said in the dialog instead, and moves to the bar for the rest of its time if the dialog closes
 * first.
 */
export function toast(said: string, tone: Tone = 'done', name: IconName = 'check'): void {
  const box = toastBox();
  if (!box) return;
  // Its last two words kept together, as the panel's own sentences are (i18n.ts): jukecord's messages come as they are.
  const message = wholeEnd(said);
  window.clearTimeout(toastTimer);
  shown?.element.remove();
  // Problems stay a little longer: they usually need reading.
  const lasts = tone === 'bad' ? 6000 : 3500;
  const element = h(
    'div',
    // Something done takes no tone: its icon in the second ink (style.css .toast .icon).
    { class: tone === 'done' ? 'toast' : `toast tone-${tone}`, role: tone === 'bad' ? 'alert' : 'status' },
    icon(name),
    // Two lines at most in the bar; a longer message is cut, and its whole text is the title.
    h('span', { title: message, 'data-clip': 'ok' }, held(message)),
  );
  // The line along its foot runs out in the same time.
  element.style.setProperty('--toast-ms', `${lasts}ms`);
  box.replaceChildren(element);
  const mine = { element, ends: Date.now() + lasts };
  shown = mine;
  toastTimer = window.setTimeout(() => endToast(mine), lasts);
}

function endToast(which: NonNullable<typeof shown>): void {
  which.element.remove();
  if (shown === which) shown = null;
}

// Where a toast goes: the dialog on top, when one is open (its shade covers the bar), else the bar.
function toastBox(): Element | null {
  const top = layers.at(-1)?.element;
  return top?.matches('.dialog') ? top.querySelector('.dialog-notes') : document.querySelector('.toasts');
}

// A dialog closing with a toast still in it: the toast goes on in the bar (or the dialog below) for the rest of its
// time, its line running out from there.
function handOver(from: HTMLElement): void {
  if (!shown || !from.contains(shown.element)) return;
  const left = shown.ends - Date.now();
  const box = toastBox();
  if (!box || left < 300) {
    shown.element.remove();
    return;
  }
  shown.element.style.setProperty('--toast-ms', `${left}ms`);
  box.replaceChildren(shown.element);
}

// A dialog opening while a toast shows: the toast is put by, and goes on where it was said once the dialog is closed. It
// is about what was done before: shown in the dialog, the sleep timer said in red that a playlist's name was taken.
function putToastBy(): void {
  const place = shown?.element.parentElement;
  const left = (shown?.ends ?? 0) - Date.now();
  if (!shown || shown.by || !place || left < 300) return;
  window.clearTimeout(toastTimer);
  shown.by = { place, left };
  shown.element.remove();
}

// The toast put by, back in its place for the time it had left (two seconds at least, to be read at all).
function bringToastBack(): void {
  if (!shown?.by || toastBox() !== shown.by.place) return;
  const mine = shown;
  const left = Math.max(2000, shown.by.left);
  shown.by.place.replaceChildren(shown.element);
  delete shown.by;
  shown.ends = Date.now() + left;
  shown.element.style.setProperty('--toast-ms', `${left}ms`);
  toastTimer = window.setTimeout(() => endToast(mine), left);
}

/** Shows an error from an action as a toast, in the panel's language. */
export function problem(error: unknown): void {
  toast(messageOf(error), 'bad', 'circle-alert');
}

/**
 * A refusal or a failure as people read it: jukecord's refusals come in short English, which the same table as the
 * bot's turns into the person's language; a request that never reached jukecord (the browser's own "Failed to
 * fetch") says so in the panel's words.
 */
export function messageOf(error: unknown): string {
  if (error instanceof ApiError) return sayError(error.message, state.lang);
  if (error instanceof TypeError) return t().networkFailed;
  return sayError(error instanceof Error ? error.message : String(error), state.lang);
}

/**
 * What a test found, in the panel's language: jukecord's Korean for it when there is one, else its words as they came
 * (inside a line of its own, a finding that starts with an address keeps its small letters, which a sentence's
 * capital would change).
 */
export function foundText(text: string): string {
  // The table's line for it in the panel's language, else the words as they came: never a sentence's capital (an
  // address at the start stays "https://...").
  return translate(text, state.lang);
}

// The open layers (the sheet and dialogs over it), newest last. Escape closes the newest only, and Tab stays inside it:
// a rename dialog over the playlists closes alone, and the keyboard never wanders to the page under the scrim. A
// dialog's entry keeps its shade too, which goes away and comes back with it while another dialog is over it.
const layers: { element: HTMLElement; close: () => void; shade?: HTMLElement }[] = [];

/** Whether a sheet or a dialog is open (the player's shortcuts wait while one is). */
export function layerOpen(): boolean {
  return layers.length > 0;
}

// What the keyboard can reach in a layer: enabled, shown (a section hidden at this width is skipped), and not in a part
// made inert (a sheet's page while its question is asked: Tab went round to the close key the question stands for).
function reachable(root: HTMLElement): HTMLElement[] {
  return [
    ...root.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'),
  ].filter(
    (element) =>
      !element.hasAttribute('disabled') && element.getClientRects().length > 0 && element.closest('[inert]') === null,
  );
}

document.addEventListener('keydown', (event) => {
  const top = layers.at(-1);
  if (!top) return;
  // Escape takes back a word being made in one of the layer's fields before it closes the layer.
  if (composing(event)) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    top.close();
    return;
  }
  if (event.key !== 'Tab') return;
  const keys = reachable(top.element);
  const first = keys[0];
  const last = keys.at(-1);
  // From the last key forward, or the first backward, round to the other end; from outside the layer, into it.
  const inside = top.element.contains(document.activeElement);
  if (
    !inside ||
    (event.shiftKey && document.activeElement === first) ||
    (!event.shiftKey && document.activeElement === last)
  ) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
});

// The system's Back (a phone's back gesture, the browser's key) closes the layer on top, as Escape does, instead of
// leaving the panel or changing the page under the layer. While any layer is open the history's newest entry is a
// layer's (the same address, marked in its state): Back takes it away and the panel closes the top layer, putting an
// entry back if another layer is still open. A layer the panel closes itself (its key, Escape, a choice) takes its
// entry away with a Back of its own, unless another layer opens in the same turn (the menu reopened in a new language).
// A page loaded again on a layer's entry (reloaded while a layer was open, or come back to from elsewhere) starts on
// it: a layer opened then (a settings sheet brought back with what was typed in it) takes that entry, as it would have
// before the reload, rather than put a second one over it, which Back took for a page and drew the page once more.
let armed = (history.state as { jukecordLayer?: boolean } | null)?.jukecordLayer === true;
// A Back the panel asked for itself: its popstate is not the person's.
let ownBack = false;
// Closing the top layer because of the person's Back: its entry is gone already.
let byBack = false;
let disarmTimer = 0;
// A layer opened: the history's newest entry becomes a layer's, if it is not one already.
function arm(): void {
  window.clearTimeout(disarmTimer);
  if (armed) return;
  history.pushState({ jukecordLayer: true }, '');
  armed = true;
}
// The last layer closed by the panel: its entry goes, at the end of this turn, if no layer opened meanwhile.
function disarmSoon(): void {
  if (byBack) return;
  window.clearTimeout(disarmTimer);
  disarmTimer = window.setTimeout(() => {
    if (layers.length > 0 || !armed) return;
    armed = false;
    ownBack = true;
    history.back();
  }, 0);
}

/**
 * For the panel's popstate: true when the history moved because of a layer (the person's Back closed the layer on
 * top, or the panel's own Back took a closed layer's entry away), false when it is a move between pages.
 */
export function layerBack(historyState: unknown): boolean {
  const onLayerEntry = (historyState as { jukecordLayer?: boolean } | null)?.jukecordLayer === true;
  if (ownBack) {
    ownBack = false;
    armed = onLayerEntry;
    return true;
  }
  const top = layers.at(-1);
  if (top && !onLayerEntry) {
    armed = false;
    byBack = true;
    top.close();
    byBack = false;
    // Another layer still open (a dialog over the menu): it gets an entry of its own for the next Back.
    if (layers.length > 0) arm();
    return true;
  }
  armed = onLayerEntry;
  return false;
}

/**
 * A move to another page by the panel itself (a link, the menu's pages): the closed layer's entry, still the newest,
 * becomes the new page's, so Back from the new page goes to the one before, not to a layer that is gone.
 */
export function goTo(path: string): void {
  if (location.pathname === path) return;
  if (armed && layers.length === 0) {
    window.clearTimeout(disarmTimer);
    armed = false;
    history.replaceState(null, '', path);
    return;
  }
  history.pushState(null, '', path);
}

// A click on the shade closes its layer, but not the second press of a double click on the key that opened it: the layer
// opened and closed at once, and the key seemed to do nothing.
function shadeClick(close: () => void): (event: MouseEvent) => void {
  const opened = performance.now();
  return (event) => {
    if (event.detail > 1 && performance.now() - opened < 600) return;
    close();
  };
}

// Puts a layer on top (with its shade, for a dialog); returns the function that takes it off again.
function push(element: HTMLElement, close: () => void, shade?: HTMLElement): () => void {
  const entry = { element, close, ...(shade ? { shade } : {}) };
  layers.push(entry);
  arm();
  return () => {
    const index = layers.indexOf(entry);
    if (index >= 0) layers.splice(index, 1);
    if (layers.length === 0) disarmSoon();
  };
}

// Gives the keyboard focus back to the element that had it before a layer opened. One drawn again meanwhile (the
// menu's tokens after one was made, a playlist renamed) is found again by its data-key, within its row's data-id
// when it has one; with neither, the focus stays where the closing left it.
function refocus(previous: HTMLElement | null): void {
  if (!previous) return;
  if (previous.isConnected) {
    previous.focus?.();
    return;
  }
  const key = previous.dataset.key;
  if (!key) return;
  // The old element's row, read from the detached copy: closest() still walks its old parents.
  const id = previous.closest<HTMLElement>('[data-id]')?.dataset.id;
  const selector = id
    ? `[data-id="${CSS.escape(id)}"] [data-key="${CSS.escape(key)}"]`
    : `[data-key="${CSS.escape(key)}"]`;
  document.querySelector<HTMLElement>(selector)?.focus();
}

// The one open sheet, closed when another opens.
let closeSheet: (() => void) | null = null;

/**
 * Opens a sheet from under the bar; returns its body to fill and a way to close it. With a `head` (the menu's who is
 * logged in), the head and the close key are one band at the sheet's top that stays while the body scrolls under it:
 * the close key alone over the body covered whatever scrolled under it (the menu's Motion switch on a phone). Without
 * one (the lyrics, whose own head does not scroll), the key stands in the sheet's top corner. `leave`, when given, is
 * asked before the person closes it (its close key, the scrim, Escape, Back): false keeps it open, and a promise is
 * waited for (the settings page's sheet asks whether to drop changes it has not saved). The close returned here never
 * asks.
 */
export function sheet(options: {
  side?: 'left' | 'right';
  label: string;
  head?: Node;
  onClose?: () => void;
  leave?: () => boolean | Promise<boolean>;
}): {
  body: HTMLElement;
  close: () => void;
} {
  closeSheet?.();
  const scrim = h('div', { class: 'scrim' });
  const body = h('div', { class: 'sheet-body scroll' });
  // What it holds fades out at an edge with more beyond it, as every box that scrolls.
  fadeEdges(body);
  // A close key of its own: on a phone the sheet covers the whole width, and there is no scrim left to tap.
  const shut = h(
    'button',
    { class: 'key sm square quiet sheet-close', type: 'button', title: t().close, 'aria-label': t().close },
    icon('x'),
  );
  // The head's band, outside the box that scrolls: its words and the close key on one line, on a face of its own.
  const head = options.head ? h('div', { class: 'sheet-head' }, h('div', { class: 'grow' }, options.head), shut) : null;
  // A div: the dialog role is not allowed on an aside.
  const panel = h(
    'div',
    { class: `sheet ${options.side === 'left' ? 'left' : ''}`.trim(), role: 'dialog', 'aria-label': options.label },
    head ?? shut,
    body,
  );
  const previous = document.activeElement as HTMLElement | null;
  const close = () => {
    if (closeSheet !== close) return;
    closeSheet = null;
    off();
    scrim.remove();
    panel.remove();
    options.onClose?.();
    refocus(previous);
  };
  // The person's ways out ask the sheet first, when it has a question: yes at once closes it here and now (Back's turn
  // takes its history entry away with it), a promise closes it when it says yes.
  const leave = () => {
    const answer = options.leave?.() ?? true;
    if (answer === true) close();
    else if (answer !== false) void answer.then((yes) => yes && close());
  };
  const off = push(panel, leave);
  shut.onclick = leave;
  scrim.onclick = shadeClick(leave);
  document.body.append(scrim, panel);
  closeSheet = close;
  // The first thing to press that is shown gets the focus (the close key comes last), so the keyboard continues
  // inside the sheet.
  queueMicrotask(() => (reachable(body)[0] ?? shut).focus());
  return { body, close };
}

/** Closes whatever sheet is open. */
export function closeSheets(): void {
  closeSheet?.();
}

// Opens a dialog; resolves with what `content` decides when it closes. A `menu` (a list of choices a key opens) is a
// sheet at the window's foot on a phone (style.css, .dialog.menu): as a box in the middle of the screen its edges cut
// across the cards under the shade, and a long list ran down over the listening bar.
// `focusMain`: a dialog that shows something gives its main key the focus first (see below); a question its first.
function dialog<T>(
  build: (finish: (value: T) => void) => { title: string; text?: string; content?: Node; keys: Node[] },
  cancel: T,
  menu = false,
  focusMain = false,
): Promise<T> {
  return new Promise((resolve) => {
    const previous = document.activeElement as HTMLElement | null;
    const scrim = h('div', { class: 'scrim full' });
    // The dialog under this one, when one is open (a question over the Invite dialog, a playlist's keys over the
    // playlists): it steps away while this one is open, its shade with it, and comes back when this one closes. One
    // dialog shows at a time: over another at the same top, a shorter one cut across it (half a line of the Invite
    // dialog showed under the question's edge, and on a phone the edge sliced the QR code in two).
    const top = layers.at(-1);
    const under = top?.element.matches('.dialog') ? top : null;
    let done = false;
    let off = () => {};
    // Stops watching the content's length (set below when there is content).
    let unwatch = () => {};
    const finish = (value: T) => {
      if (done) return;
      done = true;
      off();
      unwatch();
      scrim.remove();
      box.remove();
      // The dialog under it back, before the focus goes back to the key in it that opened this one.
      if (under) stepAside(under, false);
      // A toast said in this dialog goes on where the next one is said (the bar, or the dialog below).
      handOver(box);
      bringToastBack();
      refocus(previous);
      resolve(value);
    };
    const parts = build(finish);
    const content = parts.content ? h('div', { class: 'dialog-content scroll' }, parts.content) : null;
    // A long list fades out at an edge with more beyond it (on a phone the periods' list ended on a whole row with two
    // more hidden under it, and nothing said so).
    if (content) fadeEdges(content);
    // A long list scrolls in the dialog: the keyboard must reach it then.
    if (content && parts.content instanceof Element) {
      unwatch = reachableWhenLong(content, parts.content, parts.title);
    }
    const box = h(
      'div',
      { class: menu ? 'dialog menu' : 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': parts.title },
      h('div', { class: 'dialog-head' }, h('h2', null, held(parts.title))),
      parts.text ? h('p', { class: 'dialog-text' }, held(parts.text)) : null,
      content,
      // Toasts raised while this dialog is on top, said as its own words over its keys (its shade covers the bar where
      // they are said otherwise).
      h('div', { class: 'dialog-notes' }),
      h('div', { class: 'dialog-keys' }, ...parts.keys),
    );
    putToastBy();
    off = push(box, () => finish(cancel), scrim);
    scrim.onclick = shadeClick(() => finish(cancel));
    if (under) stepAside(under, true);
    document.body.append(scrim, box);
    // The input, else the first choice of a list or key of what the dialog holds, else among its own keys the main one
    // of a dialog that shows something (Copy of a token shown once: Close comes first now, and Enter on it lost the
    // token), or the first (Cancel, in a question): the first one that can take the focus (a list's first choice can be
    // off: the queue's tools for someone who may only look), or the focus stayed on the key under the shade, and Enter
    // opened the dialog again.
    queueMicrotask(() =>
      (
        (box.querySelector(
          'input:not(:disabled), .choice:not(:disabled), .dialog-content .key:not(:disabled)',
        ) as HTMLElement | null) ??
        (focusMain ? box.querySelector<HTMLElement>('.dialog-keys .key.primary:not(:disabled)') : null) ??
        box.querySelector<HTMLElement>('.dialog-keys .key:not(:disabled)')
      )?.focus(),
    );
  });
}

// Hides a dialog and its shade while another dialog is over it, or shows them again.
function stepAside(layer: { element: HTMLElement; shade?: HTMLElement }, aside: boolean): void {
  layer.element.hidden = aside;
  if (layer.shade) layer.shade.hidden = aside;
}

// A dialog's content longer than the dialog has room for scrolls inside it (a short window, a page zoomed in): it then
// takes the keyboard's focus too, as a named region, so Tab reaches it and the arrows scroll it (a list of shortcuts
// has nothing in it that the keyboard could stop on). Watched while the dialog is open: a list can fill in later.
function reachableWhenLong(scroller: HTMLElement, inner: Element, name: string): () => void {
  const check = () => {
    const long = scroller.scrollHeight > scroller.clientHeight + 1;
    if (long) {
      scroller.tabIndex = 0;
      scroller.setAttribute('role', 'region');
      scroller.setAttribute('aria-label', name);
    } else {
      scroller.removeAttribute('tabindex');
      scroller.removeAttribute('role');
      scroller.removeAttribute('aria-label');
    }
  };
  // The scroller's own size (the window's height) and what it holds (rows added later).
  const watcher = new ResizeObserver(check);
  watcher.observe(scroller);
  watcher.observe(inner);
  // The way to stop watching, when the dialog closes.
  return () => watcher.disconnect();
}

/**
 * Asks before something that cannot be undone; `content` is what it will do, when words alone do not say it. `foot`:
 * asked of what a list of choices holds (the queue's tools), it is a sheet at the window's foot on a phone as that list
 * is (style.css, .dialog.menu), not a box at the top of the screen.
 */
export function confirmDialog(options: {
  title: string;
  text?: string;
  content?: Node;
  ok: string;
  danger?: boolean;
  foot?: boolean;
}): Promise<boolean> {
  return dialog<boolean>(
    (finish) => ({
      title: options.title,
      ...(options.text ? { text: options.text } : {}),
      ...(options.content ? { content: options.content } : {}),
      keys: [
        h('button', { class: 'key', type: 'button', onclick: () => finish(false) }, t().cancel),
        h(
          'button',
          { class: `key ${options.danger ? 'danger' : 'primary'}`, type: 'button', onclick: () => finish(true) },
          options.ok,
        ),
      ],
    }),
    false,
    options.foot ?? false,
  );
}

/** Says under a field left empty that it is needed, and goes to it: a press that only moved the focus said nothing. */
export function missing(why: HTMLElement, field: HTMLElement): void {
  why.textContent = t().flowTypeIt;
  why.hidden = false;
  field.focus();
}

/**
 * Asks for a short text (a playlist name) and does with it what `send` does. Refused (a name another playlist has), the
 * dialog stays with the words and says why under them: closed first, the name typed was lost with it.
 */
export function askDialog<T>(options: {
  title: string;
  text?: string;
  placeholder: string;
  value?: string;
  ok: string;
  send: (value: string) => Promise<T>;
}): Promise<T | null> {
  return dialog<T | null>((finish) => {
    const input = h('input', {
      type: 'text',
      value: options.value ?? '',
      placeholder: options.placeholder,
      maxlength: '100',
      'aria-label': options.placeholder,
    });
    const why = h('p', { class: 'add-failed', role: 'alert', hidden: true });
    const key = h('button', { class: 'key primary', type: 'button' }, options.ok);
    const submit = async () => {
      const value = input.value.trim();
      // A second press while the first is under way asks nothing more.
      if (key.classList.contains('busy')) return;
      if (!value) {
        missing(why, input);
        return;
      }
      key.classList.add('busy');
      key.setAttribute('aria-disabled', 'true');
      why.hidden = true;
      try {
        finish(await options.send(value));
      } catch (error) {
        why.textContent = messageOf(error);
        why.hidden = false;
        input.focus();
      } finally {
        key.classList.remove('busy');
        key.removeAttribute('aria-disabled');
      }
    };
    key.onclick = () => void submit();
    // Typing again takes the refusal away.
    input.oninput = () => {
      why.hidden = true;
    };
    input.onkeydown = (event) => {
      // The Enter that ends a word being made is the input method's, not the dialog's.
      if (event.key !== 'Enter' || composing(event)) return;
      // Taken here: the dialog closes on it and the focus goes back to the key that opened it, which the same press
      // would otherwise press again (a second rename dialog over the first).
      event.preventDefault();
      void submit();
    };
    return {
      title: options.title,
      ...(options.text ? { text: options.text } : {}),
      content: h('div', null, h('label', { class: 'field' }, input), why),
      keys: [h('button', { class: 'key', type: 'button', onclick: () => finish(null) }, t().cancel), key],
    };
  }, null);
}

/**
 * A dialog of pages (a guided flow): its title stays, and each page fills the content and the row of keys it returns
 * (Back, the next step's key, Cancel). Escape and the shade close it, as any dialog; `done` settles when it closes.
 */
export function pagedDialog(
  title: string,
  content: HTMLElement,
): { keys: HTMLElement; close: () => void; done: Promise<void> } {
  let closeIt: () => void = () => {};
  const done = dialog<void>((finish) => {
    closeIt = () => finish();
    return { title, content, keys: [] };
  }, undefined);
  // The dialog is on the page as soon as it is made: its own row of keys is the pages' to fill.
  const keys = content.closest('.dialog')?.querySelector<HTMLElement>('.dialog-keys') ?? h('div');
  return { keys, close: () => closeIt(), done };
}

/**
 * Shows something with a close key (the shortcuts, the playlists): Close first, the dialog's own keys after it, the
 * main one last (Import stood left of Close, and Save as picture too, where every question has Cancel first).
 */
export function showDialog(
  title: string,
  content: Node,
  keys: Node[] = [],
  { menu = false }: { menu?: boolean } = {},
): { close: () => void; done: Promise<void> } {
  let closeIt: () => void = () => {};
  const done = dialog<void>(
    (finish) => {
      closeIt = () => finish();
      return {
        title,
        content,
        keys: [
          // Named by what it does, as the dialogs' other keys are (data-act), so tests can tell it from them.
          h('button', { class: 'key', type: 'button', 'data-act': 'close', onclick: () => finish() }, t().close),
          ...keys,
        ],
      };
    },
    undefined,
    menu,
    true,
  );
  return { close: () => closeIt(), done };
}

/**
 * A list of choices a key opens (a row's ⋯, the queue's tools, the sleep timer, the periods): a dialog with a close
 * key on a wide window, a sheet at the window's foot on a phone, its edges at the window's.
 */
export function menuDialog(title: string, content: Node): { close: () => void; done: Promise<void> } {
  return showDialog(title, content, [], { menu: true });
}

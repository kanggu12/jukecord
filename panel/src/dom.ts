/**
 * Small helpers for building the page: an element maker, icons, and the formats people read (times, sizes, ago).
 *
 * No framework: each view builds its elements once and updates the parts that change, which keeps the panel light
 * and the timing of every update in plain sight.
 */
import { ICONS, type IconName } from './icons.ts';

type Child = Node | string | number | null | undefined | false;
type Props = Record<string, unknown> & { class?: string; dataset?: Record<string, string> };

/** Makes an element: h('button', { class: 'key', onclick }, icon('play'), 'Play'). */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') element.className = String(value);
    else if (key === 'dataset') Object.assign(element.dataset, value);
    // Through the CSS object model: the content security policy blocks style attributes, not this.
    else if (key === 'style') element.style.cssText = String(value);
    // Event handlers are properties (onclick, oninput ...); everything else is an attribute.
    else if (key.startsWith('on') && typeof value === 'function')
      (element as unknown as Record<string, unknown>)[key] = value;
    else if (value === true) element.setAttribute(key, '');
    else element.setAttribute(key, String(value));
  }
  append(element, children);
  return element;
}

/** Adds children, skipping the empty ones (so conditions can be written inline). */
export function append(parent: Element, children: Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    parent.append(child instanceof Node ? child : String(child));
  }
}

/** Replaces an element's children. */
export function fill(parent: Element, ...children: Child[]): void {
  parent.replaceChildren();
  append(parent, children);
}

// Whether the panel's keys are off for a moment only, the live connection being away (holdWhile).
let waiting: () => boolean = () => false;

/**
 * Says when keys are off only for a moment (`fn`: the live connection is away). A key turned off then with the
 * keyboard's focus on it keeps the focus: it looks and says that it is off, and does nothing when pressed, until it is
 * on again (setOff). Handed on as for a key that is off for good, the focus went from Pause to the add field, or from a
 * row to the page, each time the connection dropped for a second, and what was typed next went there.
 */
export function holdWhile(fn: () => boolean): void {
  waiting = fn;
  const held = (event: Event) =>
    event.target instanceof Element ? event.target.closest<HTMLElement>('[data-held]') : null;
  // Before any key's own handler: a press of a held key (by the pointer, Enter or Space) ends here.
  document.addEventListener(
    'click',
    (event) => {
      if (!held(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
  // A held slider does not move under the keyboard (style.css keeps the pointer off it); Tab still leaves it.
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Tab' && held(event) instanceof HTMLInputElement) event.preventDefault();
    },
    true,
  );
}

/**
 * Turns a key (or a slider) off, or on again, by what it can do now. A disabled key cannot hold the keyboard's focus,
 * which then fell to the page (Stop pressed by the keyboard, Skip on the last track, Clear): a key turned off while it
 * has the focus hands it to the first of `instead` that can take it (on the page, not disabled). Off for a moment only,
 * it keeps the focus instead (holdWhile).
 */
export function setOff(
  key: HTMLButtonElement | HTMLInputElement,
  off: boolean,
  ...instead: (HTMLElement | null | undefined)[]
): void {
  // Whether this change takes the focus away from the key (not one it lost already).
  const losing = off && !key.disabled && document.activeElement === key;
  // Held already, or the one the focus is on as the connection goes: said to be off, and left where it is.
  const hold = off && waiting() && (losing || key.dataset.held !== undefined);
  if (hold) {
    key.dataset.held = '';
    key.setAttribute('aria-disabled', 'true');
    return;
  }
  if (key.dataset.held !== undefined) {
    delete key.dataset.held;
    // A press still under way, or a track getting ready, says that it is off for itself.
    if (!key.matches('.busy, .getting')) key.removeAttribute('aria-disabled');
  }
  key.disabled = off;
  if (!losing) return;
  const next = instead.find(
    (element): element is HTMLElement =>
      element instanceof HTMLElement && !(element as HTMLButtonElement).disabled && element.getClientRects().length > 0,
  );
  next?.focus({ preventScroll: true });
}

/**
 * Runs `rebuild`, which replaces the rows of `list`, and gives the keyboard focus back to the same key of the same row:
 * the row is found by its data-id and the key by its data-key. A key that is no longer there (Play next on the row
 * that became first) or is hidden falls back to the row's link, never to a neighbouring key that does something else.
 * A row that is gone (removed, played) passes the focus to the row that took its place, on its link, which names its
 * track to a screen reader (a row without one, on the same key); the last row's goes to the row before it, and with
 * no row left, to `empty` when given (the list's own key).
 */
export function keepingFocus(list: HTMLElement, rebuild: () => void, empty?: () => HTMLElement | null): void {
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const row = focused && list.contains(focused) ? focused.closest<HTMLElement>('[data-id]') : null;
  const id = row?.dataset.id;
  const key = focused?.dataset.key;
  // Where the row stood among the rows, for when it is gone after the rebuild.
  const place = row ? [...list.querySelectorAll('[data-id]')].indexOf(row) : -1;
  rebuild();
  if (!id) return;
  const rows = [...list.querySelectorAll<HTMLElement>('[data-id]')];
  const again = rows.find((element) => element.dataset.id === id);
  // A key that can take the focus: on the page (not display: none), not held invisible, not disabled.
  const shown = (element: HTMLElement | null) =>
    element &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility !== 'hidden' &&
    !(element as HTMLButtonElement).disabled
      ? element
      : null;
  if (!again) {
    // The row now at its place, or the last one when it was last (rows on their way out, marked gone, passed over);
    // none left, the focus has nowhere to go in the list.
    const staying = rows.filter((element) => !element.classList.contains('gone'));
    const instead = staying[Math.min(place, staying.length - 1)];
    const target = instead
      ? (shown(instead.querySelector<HTMLElement>('a')) ??
        (key ? shown(instead.querySelector<HTMLElement>(`[data-key="${key}"]`)) : null))
      : (empty?.() ?? null);
    target?.focus({ preventScroll: true });
    return;
  }
  const same = key ? shown(again.querySelector<HTMLElement>(`[data-key="${key}"]`)) : null;
  (same ?? shown(again.querySelector<HTMLElement>('a')))?.focus({ preventScroll: true });
}

/**
 * Sets an element's words, only when they differ: words set again are a change all the same, which the page lays out
 * again (the queue's head is drawn at every change of the queue, several a second). Words alone in their element are
 * changed in place: a new text node put in is a node inserted, which the stylesheet's :has() rules look at again for
 * the element and every one round it (a row's place number, set so, restyled the whole list).
 */
export function setWords(element: HTMLElement, text: string): void {
  const only = element.firstChild;
  if (only && only.nodeType === Node.TEXT_NODE && !only.nextSibling) {
    if ((only as Text).data !== text) (only as Text).data = text;
  } else if (element.textContent !== text) element.textContent = text;
}

/** Sets an attribute, only when its value differs (see setWords). */
export function setAttr(element: Element, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

/**
 * fill(), but only when `sign` (what the children show, in a few words) differs from the last time. Views redraw on
 * every snapshot, several a second while a track loads; children replaced under a pointer lose the click, and a
 * focused key that is replaced loses the keyboard focus.
 */
export function refill(parent: HTMLElement, sign: string, ...children: Child[]): void {
  if (parent.dataset.sign === sign) return;
  parent.dataset.sign = sign;
  fill(parent, ...children);
}

/**
 * A row's line under its title (when it was played, how long, who added it): its parts on one line, 8 px apart, the
 * last cut short when the row is narrow (style.css), and all of them in the line's title, so nothing cut is lost (a
 * line that wrapped made one row taller than the next).
 */
export function subLine(...parts: (HTMLElement | null | undefined | false)[]): HTMLElement {
  const shown = parts.filter((part): part is HTMLElement => part instanceof HTMLElement);
  const whole = shown.map((part) => part.textContent ?? '').join(' · ');
  return h('div', { class: 'sub', title: whole, 'data-clip': 'ok' }, ...shown);
}

/**
 * Words with a long name in them (JUKECORD_PUBLIC_URL) that may also break after its underscores, as fill() and h() take
 * them: a <wbr> is no character, so it is not copied. Broken where the line happened to end, a name in brackets left its
 * closing bracket alone on the next line.
 */
export function breakable(text: string): (string | HTMLElement)[] {
  return text.split(/(?<=_)(?=[A-Z])/).flatMap((part, at) => (at === 0 ? [part] : [h('wbr'), part]));
}

// A bracket or quotation mark that opens, with what stands right after it: a letter or figure (with its accents), or a
// run of anything else up to the next space (an emoji of several parts stays one).
const OPENED = /([([{“‘「『《〈【（［]+(?:[\p{L}\p{N}]\p{M}*|[^\s\p{L}\p{N}]+))/u;

/**
 * Words that may wrap, as h() and fill() take them, with no line ending on the bracket that opens the next one's words.
 * Safari, told to break Korean between words (style.css, keep-all), also breaks right after a bracket: the playing card
 * read "Slow Trains (" over "Extended Mix)", and most songs' titles end in such words. The bracket and the letter after
 * it go in a box that does not wrap; what is copied or read aloud is the text as it was.
 */
export function held(text: string): DocumentFragment {
  const words = document.createDocumentFragment();
  // Split by a pattern with one group, every second part is the group's.
  text.split(OPENED).forEach((part, at) => {
    if (at % 2 === 1) words.append(h('span', { class: 'held' }, part));
    else if (part) words.append(part);
  });
  return words;
}

const SVG = 'http://www.w3.org/2000/svg';

/** A line icon. Decorative unless given a label (then screen readers read the label). */
export function icon(name: IconName, extra = ''): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `icon ${extra}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  // The shapes are fixed strings from the icon table, never input, so innerHTML is safe here.
  svg.innerHTML = ICONS[name];
  return svg;
}

/** An address as a CSS url(): quotes, backslashes and line breaks escaped, so it cannot end the string early. */
export function cssUrl(address: string): string {
  return `url("${address.replace(/["\\\n]/g, (c) => encodeURIComponent(c))}")`;
}

/** The picture of a Discord user, or null for the default (the panel draws initials instead). */
export function avatarUrl(id: string | null, hash: string | null, size = 64): string | null {
  return id && hash ? `https://cdn.discordapp.com/avatars/${id}/${hash}.png?size=${size}` : null;
}

/** The icon of a Discord server, or null. */
export function guildIconUrl(id: string, hash: string | null, size = 64): string | null {
  return hash ? `https://cdn.discordapp.com/icons/${id}/${hash}.png?size=${size}` : null;
}

/**
 * A round picture with the person's initials behind it, shown when the picture is missing or fails to load. A role (the
 * host, a guest, a friend: a login with no account, so no name of its own) shows a person instead of letters, on a
 * neutral face: the role's word gave letters that read as a name ("손" for a guest reads as the surname Son).
 */
export function face(name: string, url: string | null, extra = '', role = false): HTMLElement {
  const box = h(
    'span',
    { class: ['avatar', role ? 'role' : '', extra].filter(Boolean).join(' '), title: name },
    role ? icon('user') : initials(name),
  );
  // The colour behind the letters: a hue from the name, the same for a person everywhere (style.css .avatar). A role
  // has none: it is no one person to tell apart, and its word (whose hue it took) changed with the language.
  if (!role) box.style.setProperty('--hue', String(hueOf(name)));
  if (url) {
    // Not lazy: the picture is not in the page until it has loaded, and a lazy picture outside the page never loads.
    const img = h('img', { src: url, alt: '', referrerpolicy: 'no-referrer' });
    img.onerror = () => img.remove();
    img.onload = () => box.replaceChildren(img);
  }
  return box;
}

/** A hue (0 to 359) for a name: the same name always gets the same, and different names are spread round the wheel. */
export function hueOf(name: string): number {
  let hash = 0;
  for (const char of name) hash = (Math.imul(hash, 31) + (char.codePointAt(0) ?? 0)) >>> 0;
  return hash % 360;
}

/** One or two letters for a name ("Alice" A, "Blue Sky" BS, "한강 산책" 한산). */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0]?.[0], words[1]?.[0]] : [...(words[0] ?? '?')].slice(0, 1);
  return letters.join('').toUpperCase() || '?';
}

/** Throws away the current timer and starts another; returns a function that cancels it. */
export function every(ms: number, fn: () => void): () => void {
  const timer = window.setInterval(fn, ms);
  return () => window.clearInterval(timer);
}

/**
 * The sheet a settings area is looked at and changed in: a glass sheet at the window's edge, under the bar, with its
 * head (the area's icon and name in the sheet's own band with its close key, and under it where a change stands among
 * its steps), its page (which scrolls) and its foot (Cancel or Back on the left, the page's main key on the right),
 * always in sight.
 *
 * It stands where it covers whole tiles: its edge in the gap before the grid's last column, or in the page's side
 * where that has room for it, so its edge crosses no tile; on a window of 900 px or less it is as wide as the window
 * and rises from the bottom. Enter in a field presses the main key. While it holds changes not saved yet, every way
 * out (its close key, the scrim, Escape, Back, a page or key of the bar, the keyboard's reload) first asks in its foot
 * whether to keep editing or to discard them.
 */
import { fill, h, icon } from '../dom.ts';
import type { IconName } from '../icons.ts';
import { t } from '../state.ts';
import { fadeEdges } from '../ui/fade.ts';
import { sheet } from '../ui/layers.ts';
import { leaveAnswer, submitsOnEnter } from './settings-model.ts';

/** A sheet of the settings page. */
export interface AreaSheet {
  /**
   * Its head: the area's icon and name, and the steps of the change shown (none for the details); `failed`, the steps
   * whose values a check refused, marked so instead of done.
   */
  head(name: IconName, title: string, steps: readonly string[] | null, at: number, failed?: ReadonlySet<number>): void;
  /** Shows a page: its content in place of the last one's, from its top. */
  show(...content: (Node | null)[]): void;
  /** The foot's keys: Cancel or Back on the left, the page's main key on the right (Enter presses it). */
  keys(left: HTMLButtonElement | null, main: HTMLButtonElement | null): void;
  /** How many changes it holds that are not saved (asked before leaving). */
  changes: () => number;
  /** Asks, when it holds changes, whether to discard them; true to go on (nothing is closed). */
  confirm(): Promise<boolean>;
  /** Asks the same, and closes it on a yes; true when it closed. */
  leave(): Promise<boolean>;
  /** Closes it without asking (after a save, or Done). */
  close(): void;
  /** Whether it is still open. */
  readonly isOpen: () => boolean;
  /** The part that scrolls: the page shown. */
  readonly page: HTMLElement;
}

/**
 * Opens the sheet. `edge` gives where its left edge stands (a pixel from the window's left), or null for the whole
 * width; it is asked again as the window changes. `closed` runs once it has closed, however that happened.
 */
export function areaSheet(label: string, edge: () => number | null, closed: () => void): AreaSheet {
  const words = t();
  // The question before leaving, while it is asked: its answer, given once.
  let asking: ((go: boolean) => void) | null = null;
  // Changes not saved, as the page that fills the sheet counts them.
  let changes: () => number = () => 0;
  let open = true;
  // The head: the area's icon in its well and its name, in the sheet's own band with its close key (shared: the band
  // stays while the page scrolls); the steps of a change under it, on a bar of their own (none for the details).
  const mark = h('span', { class: 'set-sheet-mark', 'aria-hidden': 'true' });
  const name = h('h2', { class: 'set-sheet-title' });
  const steps = h('ol', { class: 'set-steps' });
  const stepBar = h('div', { class: 'set-sheet-head' }, steps);
  // The page: what it holds scrolls, faded at an edge with more beyond it, and reachable by the keyboard when it holds
  // nothing that can take the focus (a page of words alone).
  const page = h('div', { class: 'set-sheet-page scroll' });
  fadeEdges(page);
  // While what it holds is longer than the page, the page itself takes the keyboard's focus as a group named by the
  // sheet's title (a group, not a region: the tile of the same name is that region already), so Tab reaches it and
  // the arrows scroll it: a phone's check of words and lines alone scrolled with nothing in it the keyboard could stop
  // on. Looked at again as it changes size and as its page is drawn anew.
  const reach = () => {
    if (page.scrollHeight > page.clientHeight + 1) {
      page.tabIndex = 0;
      page.setAttribute('role', 'group');
      page.setAttribute('aria-label', name.textContent || label);
    } else {
      page.removeAttribute('tabindex');
      page.removeAttribute('role');
      page.removeAttribute('aria-label');
    }
  };
  new ResizeObserver(reach).observe(page);
  new MutationObserver(reach).observe(page, { childList: true, subtree: true });
  // The foot: its keys, or the question before leaving in their place.
  const foot = h('div', { class: 'set-sheet-foot' });
  let left: HTMLButtonElement | null = null;
  let main: HTMLButtonElement | null = null;
  const flow = h('div', { class: 'set-flow' }, stepBar, page, foot);
  // While the question is asked, the rest of the sheet (its head with the close key, its steps, its page) takes no
  // focus and no press: Tab goes round the question's two keys alone (it went on to the field above and the close key,
  // and a key pressed there answered nothing).
  const hold = (on: boolean): void => {
    for (const part of [panel.querySelector('.sheet-head'), stepBar, page]) part?.toggleAttribute('inert', on);
  };
  // Asks the question (or, asked already, takes it back: a second Escape or Back means "stay").
  const ask = (): boolean | Promise<boolean> => {
    const answer = leaveAnswer(changes(), asking !== null);
    if (answer === 'close') return true;
    if (answer === 'keep') {
      asking?.(false);
      return false;
    }
    return new Promise<boolean>((resolve) => {
      const keep = h('button', { class: 'key', type: 'button', dataset: { key: 'keep-editing' } }, words.flowKeep);
      const discard = h(
        'button',
        { class: 'key danger', type: 'button', dataset: { key: 'discard' } },
        words.flowDiscard,
      );
      // Its answer puts the keys back, once.
      const answered = (go: boolean) => {
        if (asking !== answered) return;
        asking = null;
        hold(false);
        fill(foot, left, h('span', { class: 'set-foot-gap' }), main);
        foot.classList.remove('asking');
        if (!go) (main ?? left)?.focus({ preventScroll: true });
        resolve(go);
      };
      asking = answered;
      keep.onclick = () => answered(false);
      discard.onclick = () => answered(true);
      foot.classList.add('asking');
      fill(
        foot,
        h(
          'p',
          { class: 'set-ask', role: 'alert' },
          icon('circle-alert', 'set-ask-icon'),
          h('span', null, words.flowLeave(changes())),
        ),
        h('div', { class: 'set-ask-keys' }, keep, discard),
      );
      hold(true);
      // The safe answer under the keyboard: Enter keeps what was typed.
      keep.focus({ preventScroll: true });
    });
  };
  const { body, close: shut } = sheet({
    label,
    head: h('div', { class: 'set-sheet-name' }, mark, name),
    leave: ask,
    onClose: () => {
      open = false;
      asking = null;
      document.removeEventListener('click', guardBar, true);
      document.removeEventListener('keydown', guardReload, true);
      removeEventListener('resize', place);
      closed();
    },
  });
  const panel = body.parentElement as HTMLElement;
  panel.classList.add('set-sheet');
  body.append(flow);
  // Its edge where the page wants it, now and whenever the window changes.
  function place(): void {
    const at = edge();
    if (at === null) panel.style.removeProperty('--set-sheet-w');
    else panel.style.setProperty('--set-sheet-w', `${Math.max(0, document.documentElement.clientWidth - at)}px`);
  }
  place();
  addEventListener('resize', place, { passive: true });
  // Enter in a field presses the main key (when it can be pressed); an address's field of one line is one too.
  flow.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement;
    const line = target.hasAttribute('data-line');
    if (!submitsOnEnter(event, { tagName: target.tagName, type: (target as HTMLInputElement).type, line })) return;
    event.preventDefault();
    if (asking || !main || main.disabled || main.hidden) return;
    main.click();
  });
  // A page or key of the bar (the bar stays over the scrim) asks first, then does what it was pressed for.
  function guardBar(event: MouseEvent): void {
    const target = (event.target as Element | null)?.closest('.bar a, .bar button');
    if (!target || panel.contains(target) || changes() === 0) return;
    // A link opened elsewhere (a new tab) leaves nothing behind.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void Promise.resolve(ask()).then((go) => {
      if (!go) return;
      shut();
      (target as HTMLElement).click();
    });
  }
  document.addEventListener('click', guardBar, true);
  // The keyboard's reload (F5, Ctrl+R, Cmd+R) asks first too, in the sheet's own words, then reloads on a yes: a token
  // or an address typed went with the page without a word. (A tab closed, or the browser's own reload key, is the
  // browser's: the panel puts up no message box of the browser's.)
  function guardReload(event: KeyboardEvent): void {
    const reload =
      event.key === 'F5' || ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'r');
    if (!reload || changes() === 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void Promise.resolve(ask()).then((go) => {
      if (go) location.reload();
    });
  }
  document.addEventListener('keydown', guardReload, true);
  return {
    head(iconName, title, list, at, failed) {
      fill(mark, icon(iconName));
      name.textContent = title;
      // The bar of steps for a change; the details have none, and the band's line is the head's end then.
      stepBar.hidden = list === null;
      panel.classList.toggle('stepped', list !== null);
      // The steps: those done, one whose check failed (its problem's mark, never the done check beside the failure),
      // the one shown (its name read with its place), and those to come.
      fill(
        steps,
        ...(list ?? []).map((step, index) => {
          const refused = index !== at && failed?.has(index) === true;
          return h(
            'li',
            {
              class: refused ? 'failed' : index < at ? 'done' : '',
              'aria-current': index === at ? 'step' : null,
              'aria-label':
                index === at
                  ? words.moveStep(index + 1, list?.length ?? 0, step)
                  : refused
                    ? `${step}: ${words.setChecksFailed(1)}`
                    : null,
            },
            h(
              'span',
              { class: 'set-step-mark', 'aria-hidden': 'true' },
              refused
                ? icon('circle-alert', 'set-step-alert')
                : index < at
                  ? icon('check', 'set-step-icon')
                  : String(index + 1),
            ),
            h('span', { class: 'set-step-name' }, step),
          );
        }),
      );
    },
    show(...content) {
      fill(page, ...content);
      page.scrollTop = 0;
    },
    keys(nextLeft, nextMain) {
      left = nextLeft;
      main = nextMain;
      if (asking) return;
      // The gap between them keeps the main key at the right when there is no key on the left.
      fill(foot, left, h('span', { class: 'set-foot-gap' }), main);
    },
    set changes(count: () => number) {
      changes = count;
    },
    get changes() {
      return changes;
    },
    confirm: () => Promise.resolve(ask()),
    leave: () =>
      Promise.resolve(ask()).then((go) => {
        if (go) shut();
        return go;
      }),
    close: () => shut(),
    isOpen: () => open,
    page,
  };
}

/**
 * A field for an address, which may be longer than the field is wide (a database's, an identity provider's): its
 * words wrap and the field grows a line at a time, so the whole address stays in sight at every width (one line cut
 * "postgres://jukecord@database.home.exa" at its end on a phone and in the narrow sheet of a wide screen). It holds
 * one line all the same: Enter is the sheet's (its `data-line` mark), and a line break pasted into it is taken out.
 */
export function addressField(attributes: Record<string, string>): {
  box: HTMLElement;
  input: HTMLTextAreaElement;
  /** Fits its height to its lines again, after its value is set by the page (a key back to the default). */
  fit: () => void;
} {
  const input = h('textarea', {
    rows: '1',
    autocomplete: 'off',
    spellcheck: 'false',
    inputmode: 'url',
    'data-line': '',
    ...attributes,
  });
  const box = h('span', { class: 'field set-input grows' }, input);
  // Its height that of its lines, measured from nothing so that it shrinks as well as grows.
  const fit = () => {
    input.style.height = '0px';
    input.style.height = `${input.scrollHeight}px`;
  };
  // Before the page's own handler reads the value (added first, it runs first): one line, then its height.
  input.addEventListener('input', () => {
    if (/[\r\n]/.test(input.value)) {
      // The caret stays where it was, less the breaks taken out before it.
      const before = input.value.slice(0, input.selectionStart).replace(/[\r\n]+/g, '').length;
      input.value = input.value.replace(/[\r\n]+/g, '');
      input.setSelectionRange(before, before);
    }
    fit();
  });
  // Fitted when it is first laid out and whenever its width changes (the sheet follows the window's width); its own
  // height changing calls this too, and is let be. Once the field is gone, nothing is watched any more.
  let width = -1;
  const watch = new ResizeObserver(() => {
    if (!box.isConnected) {
      watch.disconnect();
      return;
    }
    if (box.clientWidth === width) return;
    width = box.clientWidth;
    fit();
  });
  watch.observe(box);
  return { box, input, fit };
}

/** A key of the sheet's foot: its words, the main one in the brand's blue. */
export function footKey(words: string, main = false, data?: string): HTMLButtonElement {
  return h(
    'button',
    { class: main ? 'key primary' : 'key', type: 'button', ...(data ? { dataset: { key: data } } : {}) },
    words,
  );
}

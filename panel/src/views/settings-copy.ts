/**
 * A value the host copies out of a settings sheet into another place: the Discord login's return address into the
 * application's OAuth2 redirects, a database move's command into a terminal. Its words whole in a field's face (they
 * wrap where the sheet is narrow, never cut short), and a Copy key beside it that says itself that it copied.
 */
import { h, icon } from '../dom.ts';
import { t } from '../state.ts';
import { toast } from '../ui/layers.ts';
import { copyText } from './invite.ts';

// How long the key says Copied: long enough to be read once, short enough to be Copy again for the next press.
const COPIED_MS = 2000;

/** The value and its Copy key, on one line; `key` names the key for the keyboard's way back to it (its data-key). */
export function copyLine(text: string, key: string): HTMLElement {
  const words = t();
  // The words as they are copied, in the code face: selectable by hand as well, and what Copy selects where the
  // browser gives no clipboard (plain http at a home address).
  // An address, which has no spaces, may also break after each of its slashes (a <wbr> is no character: it is not
  // copied): broken where the line ended, it left its last letter alone on the next.
  const parts = text.split(/(?<=\/)(?!\/)/).flatMap((part, at) => (at === 0 ? [part] : [h('wbr'), part]));
  const shown = h('code', { class: 'set-copy-text' }, h('span', null, ...parts));
  // The key's two faces in one place, the one shown on top: Copy, and for a moment after a press Copied. On the key
  // itself, where the eye is: a message over the sheet covered its Back and Next on a phone.
  const faces = {
    copy: h('span', { class: 'face' }, icon('copy'), words.copy),
    copied: h('span', { class: 'face', 'aria-hidden': 'true' }, icon('check'), words.copied),
  };
  const copy = h(
    'button',
    { class: 'key faces set-copy-key', type: 'button', dataset: { key } },
    faces.copy,
    faces.copied,
  );
  // The same for a screen reader, which says nothing of a key's words changing under it.
  const said = h('span', { class: 'sr', role: 'status' });
  const show = (copied: boolean) => {
    if (copied) faces.copy.setAttribute('aria-hidden', 'true');
    else faces.copy.removeAttribute('aria-hidden');
    if (copied) faces.copied.removeAttribute('aria-hidden');
    else faces.copied.setAttribute('aria-hidden', 'true');
    said.textContent = copied ? words.copied : '';
  };
  // Back to Copy after a moment, counted from the last press.
  let timer = 0;
  copy.onclick = async () => {
    window.clearTimeout(timer);
    if (await copyText(text, shown)) {
      show(true);
      timer = window.setTimeout(() => show(false), COPIED_MS);
      return;
    }
    // Only when no way worked: left selected for the host's own copy, and said in words, which a key has no room for.
    show(false);
    toast(words.textNotCopied, 'bad', 'circle-alert');
  };
  return h('div', { class: 'set-copy' }, shown, copy, said);
}

/**
 * A value the host copies out of a settings sheet into another place: the Discord login's return address into the
 * application's OAuth2 redirects, a database move's command into a terminal. Its words whole in a field's face (they
 * wrap where the sheet is narrow, never cut short), and a Copy key beside it that says in the bar whether it copied.
 */
import { h, icon } from '../dom.ts';
import { t } from '../state.ts';
import { toast } from '../ui/layers.ts';
import { copyText } from './invite.ts';

/** The value and its Copy key, on one line; `key` names the key for the keyboard's way back to it (its data-key). */
export function copyLine(text: string, key: string): HTMLElement {
  const words = t();
  // The words as they are copied, in the code face: selectable by hand as well, and what Copy selects where the
  // browser gives no clipboard (plain http at a home address).
  const shown = h('code', { class: 'set-copy-text' }, text);
  const copy = h('button', { class: 'key set-copy-key', type: 'button', dataset: { key } }, icon('copy'), words.copy);
  copy.onclick = async () => {
    // Copied, or (only when no way worked) left selected for the host's own copy, and the bar says which: the bar
    // stays over a sheet, where the panel says what happened.
    if (await copyText(text, shown)) toast(words.copied);
    else toast(words.textNotCopied, 'bad', 'circle-alert');
  };
  return h('div', { class: 'set-copy' }, shown, copy);
}

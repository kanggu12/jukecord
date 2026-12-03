/**
 * Inviting, in one place: a listening link for guests (anyone with it listens along to this server without a Discord
 * account, changing nothing) and, for the host, a login link for a friend (one browser, once, within ten minutes, to
 * view or to control). Each link comes with a QR code drawn here, for a phone's camera, and a copy key; nothing outside
 * jukecord sees a link. A listening link is shown once (only its hash is kept); the ones that still work are listed
 * under it, with their guests and a key to revoke each.
 */
import { api, type ListenLink } from '../api.ts';
import { fill, h, icon, subLine } from '../dom.ts';
import type { IconName } from '../icons.ts';
import { opensHereOnly, reachableLink } from '../links.ts';
import { type QrCode, qrCode } from '../qr.ts';
import { hostLike, mayControl, state, t } from '../state.ts';
import { clockTime, momentText } from '../time.ts';
import { confirmDialog, problem, showDialog } from '../ui/layers.ts';
import { act, ago } from './player.ts';

// How many browsers a listening link takes (the server's GUESTS_PER_LINK; its answers carry it too).
const GUESTS = 25;

/** Whether this login may invite: listening links for whoever may change the music, login links for the host (and
 * whoever may do what the host may). */
export function mayInvite(): boolean {
  return Boolean(state.guild) && (mayControl() || hostLike());
}

// A link made on the server for its own address: when that is this machine (no public address set) but the panel was
// opened at another one (a LAN address), the link is given at the panel's address, which reaches the same jukecord.
function reachable(url: string): string {
  return reachableLink(url, location.href);
}

/** A moment as the panel writes moments ("Nov 20, 21:41", "11월 20일 21:41"), or its time of day alone ("21:41"). */
export function when(ms: number, timeOnly = false): string {
  return timeOnly ? clockTime(ms) : momentText(ms, state.lang);
}

/** The code as an SVG: dark modules on a light square, with the four-module quiet zone the standard asks for. */
export function qrSvg(code: QrCode, label: string): SVGSVGElement {
  const side = code.size + 8;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${side} ${side}`);
  svg.setAttribute('class', 'qr');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  // One path for every dark module, a square each, so the code is one shape.
  let path = '';
  code.dark.forEach((row, y) => {
    row.forEach((on, x) => {
      if (on) path += `M${x + 4} ${y + 4}h1v1h-1z`;
    });
  });
  const back = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  back.setAttribute('width', String(side));
  back.setAttribute('height', String(side));
  back.setAttribute('class', 'qr-back');
  const marks = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  marks.setAttribute('d', path);
  marks.setAttribute('class', 'qr-marks');
  svg.append(back, marks);
  return svg;
}

/**
 * Copies a text for a Copy key, in its click: through the clipboard where the browser gives one (https, this machine),
 * else by selecting the text where it is shown and copying the selection, as the browser's own Copy does (a page on
 * plain http at a LAN address, the usual way to run jukecord at home, gets no clipboard at all, and Copy said "copy it
 * by hand" every time). Resolves whether it was copied; when not, the text stays selected, ready for Ctrl+C.
 */
export async function copyText(text: string, shown: HTMLElement): Promise<boolean> {
  // The clipboard, where there is one; refused (no permission), the selection is tried as where there is none.
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // On to the selection, still within the click's time to copy.
    }
  }
  // The text selected where it is shown...
  const range = document.createRange();
  range.selectNodeContents(shown);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  let copied = false;
  try {
    // ...and copied as the browser's Copy would copy it (allowed in a click; the only way on plain http).
    copied = document.execCommand('copy');
  } catch {
    // A browser that refuses outright: not copied.
  }
  // Copied: the selection goes (the text plain again). Not: it stays, for the person's own Copy.
  if (copied) selection?.removeAllRanges();
  return copied;
}

// A link just made: its QR code, the link itself (selectable), a copy key, and what it is good for. A link that opens
// on this computer alone (no public address set, the panel opened here) has no QR code, which a phone could not use:
// it says where it opens, and where the host sets the address that opens it anywhere (it showed the code and "scan it
// with a phone" for a localhost link).
function made(url: string, notes: string[]): HTMLElement {
  const words = t();
  const here = opensHereOnly(url);
  const code = here ? null : qrCode(url);
  const link = h('div', { class: 'secret invite-url' }, url);
  // What Copy did, said in the dialog itself (a message in the bar would sit under the dialog's shade).
  const result = h('p', { class: 'copy-result', role: 'status' });
  const copy = h(
    'button',
    { class: 'key primary', type: 'button', 'data-act': 'invite-copy' },
    icon('copy'),
    words.copy,
  );
  copy.onclick = async () => {
    // Copied, or (only when no way worked) selected for copying by hand, and the words say which.
    if (await copyText(url, link)) {
      result.className = 'copy-result';
      fill(result, icon('check'), words.copied);
    } else {
      result.className = 'copy-result text-bad';
      fill(result, icon('circle-alert'), words.linkNotCopied);
    }
  };
  return h(
    'div',
    { class: 'invite-made' },
    code ? h('div', { class: 'qr-box' }, qrSvg(code, words.inviteQr(url))) : null,
    h(
      'div',
      { class: 'invite-link' },
      h('p', { class: 'faint invite-note' }, here ? words.inviteShownOnceHere : words.inviteShownOnce),
      link,
      h('div', { class: 'line' }, copy, h('span', { class: 'grow' })),
      result,
      ...notes.map((note) => h('p', { class: 'faint invite-note' }, note)),
      here
        ? h(
            'p',
            { class: 'invite-here', 'data-note': 'here-only' },
            icon('monitor'),
            h('span', null, words.inviteHereOnly),
          )
        : null,
    ),
  );
}

// The key that makes a link, once one is shown: quiet, saying it makes another. Copy, beside the link shown, is the
// main key then: with both filled, the step done was as loud as the next one, and a second press made a second link.
function another(key: HTMLButtonElement, name: IconName): void {
  key.classList.remove('primary');
  fill(key, icon(name), t().inviteMakeAnother);
}

// A row of choices where one is on (the link's length, a friend's rights), named for screen readers.
function choices<T extends string | number>(
  options: [T, string][],
  current: T,
  name: string,
  choose: (value: T) => void,
): HTMLElement {
  const box = h('div', { class: 'seg', role: 'group', 'aria-label': name });
  for (const [value, label] of options) {
    const button = h('button', { type: 'button', 'aria-pressed': String(value === current) }, label);
    button.onclick = () => {
      for (const other of box.children) other.setAttribute('aria-pressed', String(other === button));
      choose(value);
    };
    box.append(button);
  }
  return box;
}

/** The Invite dialog: listening links for guests, and for the host a login link for a friend. */
export function inviteDialog(): void {
  const words = t();
  const guild = state.guild;
  if (!guild) return;
  // A friend's login link is the host's own to make (jukecord makes them for the host principal only).
  const host = state.me?.kind === 'host';
  const body = h('div', { class: 'invite' });
  showDialog(words.invite, body);

  // Guests: a listening link to this server, and the ones that still work.
  const guests = h('div', { class: 'invite-pane', 'data-pane': 'guests' });
  const list = h('ul', { class: 'list invite-links' });
  const guestResult = h('div');
  let days: 1 | 7 | 30 = 7;
  // The link made last in this dialog, marked in the list (the rows were alike, and it is the one just shown above).
  let fresh: number | null = null;
  const makeGuest = h(
    'button',
    { class: 'key primary', type: 'button', 'data-act': 'invite-make' },
    icon('user-plus'),
    words.inviteMake,
  );
  makeGuest.onclick = async () => {
    const created = await act(makeGuest, () => api['listen-link-create'](guild.id, days));
    if (!created) return;
    fresh = created.link.id;
    fill(guestResult, made(reachable(created.url), [words.inviteUntil(when(created.link.expiresAt))]));
    another(makeGuest, 'user-plus');
    void drawLinks();
  };
  // The links that still work: the person's own, or every one for people who can manage the server.
  const drawLinks = async () => {
    let links: ListenLink[];
    try {
      links = await api['listen-links'](guild.id);
    } catch (error) {
      problem(error);
      return;
    }
    if (links.length === 0) {
      fill(list, h('li', { class: 'empty' }, icon('user-plus'), words.inviteNoLinks));
      return;
    }
    fill(
      list,
      ...links.map((link) => {
        // A small key with its face, its word in the colour of what cannot be undone (bare, it read as a label).
        const revoke = h(
          'button',
          {
            class: 'key sm bad',
            type: 'button',
            dataset: { key: 'revoke' },
            // Which link, for screen readers: the key's word alone would not say.
            'aria-label': `${words.revoke}: ${when(link.expiresAt)}`,
          },
          words.revoke,
        );
        revoke.onclick = async () => {
          // The Invite dialog steps aside while the question is open: the question says which link, as its row does.
          const ok = await confirmDialog({
            title: words.inviteRevokeTitle,
            text: words.inviteRevokeLink(when(link.expiresAt)),
            ok: words.revoke,
            danger: true,
          });
          if (ok && (await act(null, () => api['listen-link-revoke'](guild.id, link.id))) !== undefined) {
            void drawLinks();
          }
        };
        // Who made it and when: the host as the queue's rows say it ("호스트가", no honorific on a role), anyone else
        // by name; when, as the history says when a track played ("3 min ago").
        const madeAgo = ago(link.createdAt);
        const by = link.createdBy
          ? words.inviteMadeBy(link.createdByName ?? link.createdBy, madeAgo)
          : words.inviteMadeByHost(madeAgo);
        return h(
          'li',
          { class: 'channel', dataset: { id: String(link.id) } },
          h(
            'span',
            { class: 'name' },
            h('b', null, words.inviteLinkUntil(when(link.expiresAt))),
            // The rest on one line under it, as a queue row's line: its parts apart by a dot that never starts or ends
            // a line (style.css), the last cut short when the row is narrow (whole in the line's title).
            subLine(
              // A label, plain: the sky blue it wore is a track getting ready's.
              link.id === fresh ? h('span', { class: 'badge' }, words.inviteNew) : null,
              h('span', null, words.inviteGuestsIn(link.guests, link.maxGuests)),
              // Who made it and when: a line of its own on a phone, in every row alike (style.css).
              h('span', { class: 'made' }, by),
            ),
          ),
          revoke,
        );
      }),
    );
  };
  fill(
    guests,
    h('p', { class: 'faint invite-hint' }, words.inviteGuestsHint(guild.name, GUESTS)),
    h(
      'div',
      { class: 'line invite-form' },
      choices<1 | 7 | 30>(
        [
          [1, words.inviteDays(1)],
          [7, words.inviteDays(7)],
          [30, words.inviteDays(30)],
        ],
        days,
        words.inviteLength,
        (value) => {
          days = value;
        },
      ),
      h('span', { class: 'grow' }),
      makeGuest,
    ),
    guestResult,
    h('h3', null, words.inviteLinks),
    list,
  );

  // A friend (the host only): a one-time login link to view or to control.
  const friend = h('div', { class: 'invite-pane', 'data-pane': 'friend', hidden: true });
  const friendResult = h('div');
  let scope: 'read' | 'control' = 'read';
  const makeFriend = h(
    'button',
    { class: 'key primary', type: 'button', 'data-act': 'invite-friend' },
    icon('key-round'),
    words.inviteMake,
  );
  makeFriend.onclick = async () => {
    const created = await act(makeFriend, () => api['login-link'](scope));
    if (!created) return;
    fill(friendResult, made(reachable(created.url), [words.inviteOnce(when(created.expiresAt, true))]));
    another(makeFriend, 'key-round');
  };
  fill(
    friend,
    h('p', { class: 'faint invite-hint' }, words.inviteFriendHint),
    h(
      'div',
      { class: 'line invite-form' },
      choices<'read' | 'control'>(
        [
          ['read', words.scopeRead],
          ['control', words.scopeControl],
        ],
        scope,
        words.tokenAccess,
        (value) => {
          scope = value;
        },
      ),
      h('span', { class: 'grow' }),
      makeFriend,
    ),
    friendResult,
  );

  // Which of the two, for the host; anyone else has the guests' alone.
  const tabs = host
    ? choices<'guests' | 'friend'>(
        [
          ['guests', words.inviteGuests],
          ['friend', words.inviteFriend],
        ],
        'guests',
        words.invite,
        (value) => {
          guests.hidden = value !== 'guests';
          friend.hidden = value !== 'friend';
        },
      )
    : null;
  // Someone who may not make listening links here (the host always may) sees no guests' pane.
  if (!mayControl() && !host) guests.hidden = true;
  fill(body, tabs ? h('div', { class: 'invite-tabs' }, tabs) : null, guests, host ? friend : null);
  void drawLinks();
}

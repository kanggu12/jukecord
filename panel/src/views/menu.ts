/**
 * The two sheets that hang from the top bar: the servers to switch between (left), and the menu (right) with this
 * browser's choices (theme, language, motion), the server's DJ role, API tokens, the shortcuts and logging out.
 */
import { api, logOut, type Session, type Settings, type Token } from '../api.ts';
import { avatarUrl, face, fill, guildIconUrl, h, icon, keepingFocus } from '../dom.ts';
import { pickLang } from '../i18n.ts';
import { browserPlatform, commandKey, composing, moveKey } from '../ready.ts';
import { voteSwitch } from '../sharing.ts';
import { hostLike, isPerson, keep, state, t, update } from '../state.ts';
import { confirmDialog, menuDialog, missing, problem, sheet, showDialog, toast } from '../ui/layers.ts';
import { copyText, inviteDialog, mayInvite, when } from './invite.ts';
import { act, ago } from './player.ts';

/** The servers this login can open, in a dialog; picking one switches the panel to it. */
export function serversSheet(choose: (id: string) => void): void {
  const words = t();
  // A list of keys, the current server marked: arrow keys are not promised, so no menu role either.
  const list = h('div', { class: 'menu-list' });
  const dialog = menuDialog(words.servers, list);
  fill(
    list,
    ...state.guilds.map((guild) => {
      const iconUrl = guildIconUrl(guild.id, guild.icon);
      const button = h(
        'button',
        {
          class: 'choice',
          type: 'button',
          'aria-current': guild.id === state.guild?.id ? 'true' : 'false',
        },
        h('span', { class: 'guild-icon' }, iconUrl ? h('img', { src: iconUrl, alt: '' }) : guild.name.slice(0, 1)),
        h('span', { class: 'grow' }, guild.name),
        // What this login may do there, plain: no state of the music (in the pause colour it read as "paused", as the
        // bar's own "View only" did).
        guild.mayControl ? null : h('span', { class: 'badge' }, words.lookOnly),
        icon('check', 'check'),
      );
      button.onclick = () => {
        dialog.close();
        choose(guild.id);
      };
      return button;
    }),
  );
}

// A row of choices where one is on (theme, language), named for screen readers (two of them have an "Auto").
function segmented<T extends string>(
  options: [T, string][],
  current: T,
  choose: (value: T) => void,
  name: string,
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

// The page shown, by the address's first part ("/" is the player's).
function currentPage(): string {
  if (location.pathname.startsWith('/stats')) return '/stats';
  if (location.pathname.startsWith('/logs')) return '/logs';
  if (location.pathname.startsWith('/settings')) return '/settings';
  return '/';
}

// The bars' colour of each theme (their glass over the top of the field, style.css's --bar-glass over --bg-top), for
// the browser's own bar and an installed app's title bar.
const THEME_COLOURS = { dark: '#1b1b1d', light: '#f8f8f9' } as const;

/** Applies the theme and motion choices to the page. */
export function applyLook(): void {
  const root = document.documentElement;
  if (state.theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = state.theme;
  // The browser's bar follows a theme chosen in the menu; with the system's, each of the two follows its own.
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const own = meta.media.includes('light') ? THEME_COLOURS.light : THEME_COLOURS.dark;
    meta.content = state.theme === 'system' ? own : THEME_COLOURS[state.theme];
  }
  if (state.motion) delete root.dataset.motion;
  else root.dataset.motion = 'off';
  root.lang = state.lang;
}

/** The menu. */
/** What the menu tells the key that opens it: that it opened, and that it closed. */
export interface MenuHooks {
  opened(): void;
  closed(): void;
}

export function menuSheet(navigate: (path: string) => void, hooks?: MenuHooks, focusLanguage = false): void {
  const words = t();
  const me = state.me;
  if (!me) return;
  // The host has no Discord name: one line, "Host" in the panel's language; a friend and a guest the same, a guest with
  // until when its link works (not "as a guest" again under "Guest"). A Discord login and a member: the name, and how
  // they logged in (through SSO, a Discord user through SSO too).
  const host = me.kind === 'host';
  const named = host ? words.host : me.kind === 'friend' ? words.friend : me.kind === 'guest' ? words.guest : me.name;
  const how =
    me.member?.provider === 'oidc'
      ? words.ssoLogin
      : me.member?.provider === 'ldap'
        ? words.directoryLogin
        : me.kind === 'user'
          ? words.discordLogin
          : me.kind === 'guest' && me.guest
            ? words.guestCanListen(when(me.guest.expiresAt))
            : null;
  // Who is logged in: the sheet's head, in one band with its close key that stays while the menu scrolls.
  const who = h(
    'div',
    { class: 'line' },
    // A role (the host, a friend, a guest) has no account: a person in its face, as on the account key.
    face(named, avatarUrl(me.id, me.avatar), '', !isPerson()),
    h(
      'div',
      { class: 'grow' },
      // The name on one line, cut short when long (a Discord name can be 32 letters), whole in its title: the sheet's
      // head is as tall as its close key, and a name of two lines would stand below the key.
      h('b', { class: 'who-name', title: named, 'data-clip': 'ok' }, named),
      how ? h('div', { class: 'faint' }, how) : null,
    ),
  );
  const { body, close } = sheet({ label: words.menu, head: who, ...(hooks ? { onClose: hooks.closed } : {}) });
  hooks?.opened();
  // The pages, for narrow windows where the bar has no room for them.
  const pages = h(
    'div',
    { class: 'section pages' },
    ...[
      ['/', 'music-2', words.player],
      ['/stats', 'chart-column', words.stats],
      ...(hostLike() ? [['/logs', 'scroll-text', words.logs]] : []),
      // jukecord's own settings, the host's alone (a member at the admin level may not see them).
      ...(host ? [['/settings', 'settings', words.settings]] : []),
    ].map(([path, name, label]) => {
      // The page in use is marked, as the bar's links mark it on a wide window.
      const button = h(
        'button',
        { class: 'choice', type: 'button', 'aria-current': path === currentPage() ? 'page' : null },
        icon(name as 'music-2'),
        label,
      );
      button.onclick = () => {
        close();
        navigate(path as string);
      };
      return button;
    }),
  );
  const language = segmented(
    [
      ['auto', words.languageAuto],
      ['en', 'English'],
      ['ko', '한국어'],
    ],
    state.langChoice,
    (choice) => {
      keep('lang', choice);
      update({ langChoice: choice, lang: pickLang(choice === 'auto' ? null : choice) });
      applyLook();
      // The menu's own words follow at once (the key stays shown as holding it open), and the keyboard stays on the
      // language just chosen.
      close();
      menuSheet(navigate, hooks, true);
    },
    words.language,
  );
  const look = h(
    'div',
    { class: 'section' },
    h('h3', null, words.theme),
    segmented(
      [
        ['system', words.themeSystem],
        ['light', words.themeLight],
        ['dark', words.themeDark],
      ],
      state.theme,
      (theme) => {
        update({ theme });
        keep('theme', theme);
        applyLook();
      },
      words.theme,
    ),
    h('h3', null, words.language),
    language,
    h(
      'div',
      { class: 'line' },
      h('div', { class: 'grow' }, words.motion),
      (() => {
        const toggle = h('button', {
          class: 'switch',
          type: 'button',
          role: 'switch',
          'aria-checked': String(state.motion),
          'aria-label': words.motion,
        });
        toggle.onclick = () => {
          const on = !state.motion;
          toggle.setAttribute('aria-checked', String(on));
          update({ motion: on });
          keep('motion', on ? 'on' : 'off');
          applyLook();
        };
        return toggle;
      })(),
    ),
  );
  // The server's own settings, for people who can manage it: one group under the server's icon and name, so they read
  // as that server's (under "Server settings", beside the panel's own theme and tokens, whose they were was not said):
  // its DJ role, how its people share the music (the switches, under the role they go with), its alerts channel.
  const dj = h('div', { class: 'part' });
  const share = h('div', { class: 'part settings' });
  const alerts = h('div', { class: 'part' });
  const serverTitle = h('div', { class: 'server-title' });
  const server = h(
    'div',
    { class: 'section server-group', role: 'group', 'aria-labelledby': 'menu-server-h', hidden: true },
    serverTitle,
    dj,
    share,
    alerts,
  );
  const tokens = h('div', { class: 'section' });
  // Every browser logged in, for the host (and an admin member), who may end any of them.
  const logins = h('div', { class: 'section', hidden: true });
  const end = h('div', { class: 'section' });
  // Keyboard shortcuts mean nothing on a touch screen without a keyboard; style.css hides this item there.
  const shortcuts = h(
    'button',
    { class: 'choice', type: 'button', 'data-act': 'shortcuts' },
    icon('keyboard'),
    words.shortcuts,
  );
  shortcuts.onclick = () => {
    close();
    shortcutsDialog();
  };
  // A guest leaves (its place under the link is free again); anyone else logs out.
  const guest = me.kind === 'guest';
  const out = h('button', { class: 'choice', type: 'button' }, icon('log-out'), guest ? words.leave : words.logOut);
  out.onclick = async () => {
    // A login through SSO logs out at the provider too, when it offers that; it sends the browser back to the login page.
    location.assign((await logOut()) ?? '/login');
  };
  // Inviting someone to listen along, for whoever may make links (the key beside the listeners opens the same).
  const invite = h(
    'button',
    { class: 'choice', type: 'button', 'data-act': 'menu-invite' },
    icon('user-plus'),
    words.invite,
  );
  invite.onclick = () => {
    close();
    inviteDialog();
  };
  // A guest's menu: the look and leaving; it has no pages to move between, no shortcuts to press.
  pages.hidden = guest;
  shortcuts.hidden = guest;
  fill(end, mayInvite() ? invite : null, shortcuts, out);
  fill(body, pages, look, server, tokens, logins, end);
  // Opened again for a new language: the focus goes back to the language chosen (after the sheet's own first focus,
  // which runs in the same turn).
  if (focusLanguage) {
    queueMicrotask(() => language.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus());
  }

  // The DJ role, how the server's people share the music and the alerts channel, for people who can manage the server
  // (and only with Discord: browser-only has no roles, the host alone and no voice channel).
  const guild = state.guild;
  if (guild?.mayManage && state.status?.mode === 'discord')
    void drawSettings({ server, title: serverTitle, dj, share, alerts }, guild.id);
  void drawTokens(tokens);
  if (hostLike()) void drawLogins(logins);
}

// The server's settings, read once for all three of their parts (a failure is said once, not once per part), and read
// again after a choice of the DJ role or the alerts channel. The switches keep their own state as they are pressed
// (see switchLine), and are drawn again with the rest. The group shows once they are known, titled with the server.
async function drawSettings(
  parts: { server: HTMLElement; title: HTMLElement; dj: HTMLElement; share: HTMLElement; alerts: HTMLElement },
  guild: string,
): Promise<void> {
  let settings: Settings;
  try {
    settings = await api.settings(guild);
  } catch (error) {
    problem(error);
    return;
  }
  // Switched to another server meanwhile: its own sections are drawn by its own menu.
  const shown = state.guild;
  if (shown?.id !== guild) return;
  const again = () => void drawSettings(parts, guild);
  // The server's icon (its letter without one) and its name, whole in its title when cut short.
  const iconUrl = guildIconUrl(shown.id, shown.icon);
  fill(
    parts.title,
    h('span', { class: 'guild-icon' }, iconUrl ? h('img', { src: iconUrl, alt: '' }) : shown.name.slice(0, 1)),
    h('h3', { id: 'menu-server-h', title: shown.name, 'data-clip': 'ok' }, shown.name),
  );
  parts.server.hidden = false;
  keepingChoice(parts.dj, () => drawDj(parts.dj, guild, settings, again));
  drawShare(parts.share, guild, settings);
  keepingChoice(parts.alerts, () => drawAlerts(parts.alerts, guild, settings, again));
}

// Draws a section of choices again and gives the keyboard's focus back to the same choice (by its data-choice): the
// choice pressed is replaced by the drawing, and the focus fell to the page, the next Tab starting at the sheet's top.
function keepingChoice(box: HTMLElement, draw: () => void): void {
  const focused = document.activeElement instanceof HTMLElement && box.contains(document.activeElement);
  const choice = focused ? (document.activeElement as HTMLElement).dataset.choice : undefined;
  draw();
  if (choice === undefined) return;
  box.querySelector<HTMLElement>(`[data-choice="${CSS.escape(choice)}"]`)?.focus({ preventScroll: true });
}

// The DJ role choice: everyone, or one role.
function drawDj(box: HTMLElement, guild: string, settings: Settings, again: () => void): void {
  const words = t();
  const choose = (roleId: string | null) => async () => {
    // A list left from another server (the server was switched meanwhile) changes nothing.
    if (state.guild?.id !== guild) return;
    const saved = await act(null, () => api['dj-role'](guild, roleId));
    if (saved && state.guild?.id === guild) again();
  };
  const option = (id: string | null, name: string, color: number) => {
    const button = h(
      'button',
      // data-choice: the choice found again after a drawing (keepingChoice); "" for everyone.
      {
        class: 'choice',
        type: 'button',
        'aria-pressed': String(settings.djRoleId === id),
        dataset: { choice: id ?? '' },
      },
      // A role's dot in a slot as wide as an icon, so its name starts where Everyone's does beside its people icon (a
      // bare dot, 6 px narrower, put the names 6 px left of it).
      id
        ? h(
            'span',
            { class: 'swatch-slot' },
            h('span', {
              class: 'swatch',
              style: `background:${color ? `#${color.toString(16).padStart(6, '0')}` : 'var(--ink-3)'}`,
            }),
          )
        : icon('users'),
      h('span', { class: 'grow' }, name),
      icon('check', 'check'),
    );
    button.onclick = choose(id);
    return button;
  };
  box.hidden = false;
  fill(
    box,
    h('h3', null, words.djRole),
    h('p', { class: 'faint section-hint' }, words.djHint),
    option(null, words.everyone, 0),
    ...settings.roles.map((role) => option(role.id, role.name, role.color)),
  );
}

// The alerts channel: nowhere, or one of the text channels the bot may post in.
function drawAlerts(box: HTMLElement, guild: string, settings: Settings, again: () => void): void {
  const words = t();
  const choose = (channelId: string | null) => async () => {
    // A list left from another server (the server was switched meanwhile) changes nothing.
    if (state.guild?.id !== guild) return;
    const saved = await act(null, () => api['alerts-channel'](guild, channelId));
    if (saved && state.guild?.id === guild) again();
  };
  const option = (id: string | null, name: string) => {
    const button = h(
      'button',
      // data-choice: the choice found again after a drawing (keepingChoice); "" for nowhere.
      {
        class: 'choice',
        type: 'button',
        'aria-pressed': String(settings.alertsChannelId === id),
        dataset: { choice: id ?? '' },
      },
      icon(id ? 'hash' : 'bell-off'),
      h('span', { class: 'grow' }, name),
      icon('check', 'check'),
    );
    button.onclick = choose(id);
    return button;
  };
  box.hidden = false;
  fill(
    box,
    h('h3', null, words.alerts),
    h('p', { class: 'faint section-hint' }, words.alertsHint),
    option(null, words.alertsOff),
    ...settings.channels.map((channel) => option(channel.id, channel.name)),
  );
}

// How many settings' hints have been named, for each its own id.
let switchHints = 0;

// A setting that is on or off: its name and what it does, and its switch, saved at each press. A refusal puts the
// switch back and says why. One that can do nothing yet (`idle`: a vote to skip with no DJ role) is dimmed and takes no
// presses, its hint saying why, and shows what is in effect (off: see sharing.ts); the saved state stays, and works
// once the hint's condition is met.
function switchLine(
  name: string,
  hint: string,
  on: boolean,
  save: (on: boolean) => Promise<unknown>,
  idle = false,
): HTMLElement {
  // The hint, named so the switch can point at it: a screen reader says why it is dimmed with it.
  switchHints += 1;
  const hintId = `setting-hint-${switchHints}`;
  const toggle = h('button', {
    class: 'switch',
    type: 'button',
    role: 'switch',
    'aria-checked': String(on),
    'aria-label': name,
    'aria-describedby': idle ? hintId : null,
    disabled: idle,
  });
  toggle.onclick = async () => {
    const next = toggle.getAttribute('aria-checked') !== 'true';
    // Shown at once; not made busy (a disabled switch would drop the keyboard focus).
    toggle.setAttribute('aria-checked', String(next));
    if ((await act(null, () => save(next))) === undefined) toggle.setAttribute('aria-checked', String(!next));
  };
  return h(
    'div',
    { class: 'line' },
    h('div', { class: 'grow' }, h('div', null, name), h('div', { class: 'faint', id: hintId }, hint)),
    toggle,
  );
}

// The limit of tracks one person may have queued: a few choices in a row (none, 1, 2, 3, 5, 10), and the limit set by
// other means (the command line, say) among them when it is none of those. Saved at each press; a refusal puts the
// choice back and says why.
function limitLine(current: number, save: (tracks: number) => Promise<unknown>): HTMLElement {
  const words = t();
  // The words a choice shows.
  const label = (tracks: number) => (tracks === 0 ? words.noLimit : String(tracks));
  const choices = [...new Set([0, 1, 2, 3, 5, 10, current])].sort((a, b) => a - b);
  let chosen = current;
  const row = segmented(
    choices.map((tracks) => [String(tracks), label(tracks)] as [string, string]),
    String(current),
    async (value) => {
      const before = chosen;
      chosen = Number(value);
      if ((await act(null, () => save(chosen))) !== undefined) return;
      // Refused: the choice in use goes back to the one saved.
      chosen = before;
      for (const button of row.children)
        button.setAttribute('aria-pressed', String(button.textContent === label(before)));
    },
    words.personLimit,
  );
  return h(
    'div',
    { class: 'line limit' },
    h('div', { class: 'grow' }, h('div', null, words.personLimit), h('div', { class: 'faint' }, words.personLimitHint)),
    row,
  );
}

// How the server's people share the music: each setting saved as it is changed, for people who can manage the server.
function drawShare(box: HTMLElement, guild: string, settings: Settings): void {
  const words = t();
  // A vote needs a DJ role to stand against (the server counts none while everyone may skip): off, taking no presses,
  // its hint saying so until one is set (sharing.ts).
  const vote = voteSwitch(settings);
  fill(
    box,
    // Under the group's title and the DJ role they go with: votes first, the queue's two rules next, staying in voice
    // last.
    switchLine(
      words.voteSkip,
      vote.idle ? words.voteSkipNoRole : words.voteSkipHint,
      vote.on,
      (on) => api['vote-skip'](guild, on),
      vote.idle,
    ),
    switchLine(words.takeTurns, words.takeTurnsHint, settings.takeTurns, (on) => api['take-turns'](guild, on)),
    limitLine(settings.personLimit, (tracks) => api['person-limit'](guild, tracks)),
    switchLine(words.stay, words.stayHint, settings.stay, (on) => api.stay(guild, on)),
  );
}

// API tokens: the list, making one (shown once), revoking.
async function drawTokens(box: HTMLElement): Promise<void> {
  const words = t();
  // Tokens are made by the host and by Discord logins: a login through SSO or a directory makes none (a token would
  // outlast what its groups say at the next login), so it is not offered the section.
  if (state.me?.scope !== 'admin' || state.me.member) {
    box.hidden = true;
    return;
  }
  let list: Token[];
  try {
    list = await api.tokens();
  } catch (error) {
    problem(error);
    return;
  }
  // The field and the key are made anew at each drawing: their data-key lets the focus find them again.
  // Named by the label over it (tokenFields), which stays when it is filled (a placeholder alone went with the first
  // letter typed).
  const name = h('input', {
    type: 'text',
    maxlength: '100',
    id: 'token-name',
    dataset: { key: 'token-name' },
  });
  let scope: Token['scope'] = 'control';
  const make = h(
    'button',
    { class: 'key', type: 'button', dataset: { key: 'token-create' } },
    icon('plus'),
    words.create,
  );
  // What is missing, under the name, until something is typed there.
  const why = h('p', { class: 'add-failed', role: 'alert', hidden: true });
  name.oninput = () => {
    why.hidden = true;
  };
  // Enter in the name makes the token, as in every field that has one key.
  name.onkeydown = (event) => {
    if (event.key !== 'Enter' || composing(event)) return;
    event.preventDefault();
    make.click();
  };
  // A token being made: a second press meanwhile makes nothing more. The key is not disabled for it (a disabled key
  // drops the keyboard focus, and the focus is to come back to this key when the token's dialog closes).
  let making = false;
  make.onclick = async () => {
    const label = name.value.trim();
    if (!label) {
      missing(why, name);
      return;
    }
    if (making) return;
    making = true;
    make.setAttribute('aria-disabled', 'true');
    const created = await act(null, () => api['token-create'](label, scope));
    making = false;
    make.removeAttribute('aria-disabled');
    if (!created) return;
    const secret = h('div', { class: 'secret' }, created.token);
    // The result of Copy, said in the dialog itself (a message in the top bar would sit under the dialog's shade).
    const result = h('p', { class: 'copy-result', role: 'status' });
    const copy = h('button', { class: 'key primary', type: 'button' }, icon('copy'), words.copy);
    copy.onclick = async () => {
      // Copied (on plain http too, by the selection), or selected for copying by hand when no way worked.
      if (await copyText(created.token, secret)) {
        result.className = 'copy-result';
        fill(result, icon('check'), words.copied);
      } else {
        result.className = 'copy-result text-bad';
        fill(result, icon('circle-alert'), words.notCopied);
      }
    };
    // Titled with what happened and the token's name (its name alone, "Walk", said nothing of what the dialog is).
    showDialog(
      words.tokenMade(created.info.name),
      h('div', null, h('p', { class: 'faint dialog-note' }, words.shownOnce), secret, result),
      [copy],
    );
    void drawTokens(box);
  };
  // Drawn again after a token is made or revoked: the focus stays on the same key, or (its token revoked) moves to the
  // Revoke of the token now in its place, or to the name field when none is left.
  keepingFocus(
    box,
    () =>
      fillTokens(box, list, name, why, make, scope, (value) => {
        scope = value;
      }),
    () => name,
  );
}

// The panel's logins, each with whose it is, how it came in and when it was last used, and the key that ends it (its
// browser is logged out at once). Drawn again after one is ended; the focus moves to the End of the login now in its
// place, or to the section's title when none is left to end.
async function drawLogins(box: HTMLElement): Promise<void> {
  const words = t();
  let list: Session[];
  try {
    list = await api.sessions();
  } catch (error) {
    problem(error);
    return;
  }
  box.hidden = false;
  const title = h('h3', { tabindex: '-1' }, words.logins);
  const whose = (session: Session) =>
    session.kind === 'host' ? words.host : session.kind === 'friend' ? words.friend : (session.name ?? words.friend);
  const way = { link: words.loginLink, discord: words.discordLogin, oidc: words.ssoLogin, ldap: words.directoryLogin };
  const level = { read: words.scopeRead, control: words.scopeControl, admin: words.scopeAdmin };
  keepingFocus(
    box,
    () =>
      fill(
        box,
        title,
        h('p', { class: 'faint section-hint' }, words.loginsHint),
        ...list.map((session) => {
          // A member's, a linked login's and a friend's level is theirs to show; the host's and a Discord user's login
          // may do all their login may, which is no level.
          const shown = session.kind === 'member' || session.kind === 'friend' || session.way === 'oidc';
          const about = [
            way[session.way],
            ...(shown ? [level[session.scope]] : []),
            session.current ? words.thisBrowser : words.seenAgo(ago(session.seenAt)),
          ].join(' · ');
          // This browser's own login ends by logging out, below.
          let ender: HTMLButtonElement | null = null;
          if (!session.current) {
            // A small key with its face, its word in the colour of what cannot be undone: bare, beside the faced
            // Create, the word read as a label (style.css, .key.bad).
            const key = h(
              'button',
              {
                class: 'key sm bad',
                type: 'button',
                dataset: { key: 'login-end' },
                // Whose login, for screen readers: the key's word alone would not say.
                'aria-label': `${words.endLogin}: ${whose(session)}`,
              },
              words.endLogin,
            );
            key.onclick = async () => {
              const ok = await confirmDialog({
                title: words.endLoginTitle(whose(session)),
                text: words.endLoginText,
                ok: words.endLogin,
                danger: true,
              });
              if (ok && (await act(null, () => api['session-end'](session.id))) !== undefined) void drawLogins(box);
            };
            ender = key;
          }
          return h(
            'div',
            { class: 'line', dataset: { id: session.id } },
            h(
              'div',
              { class: 'grow' },
              h('div', null, whose(session)),
              h('div', { class: 'faint' }, about),
              // Its way in is not set up now (SSO, the directory turned off in Settings): listed, and inert until it is.
              session.wayOff ? h('div', { class: 'faint' }, words.loginWayOff) : null,
            ),
            ender,
          );
        }),
        endOthers(list, box),
      ),
    () => title,
  );
}

// Every login but this browser's, ended at once, where there are two or more of them (one by one, each was asked for
// and said Done in turn: a host who wants every other browser out, a lost phone's among them, ends them together).
function endOthers(list: Session[], box: HTMLElement): HTMLElement | null {
  const words = t();
  const others = list.filter((session) => !session.current).length;
  if (others < 2) return null;
  const key = h(
    'button',
    // A small key with its face, as each login's End is (bare, it read as a label).
    { class: 'key sm bad', type: 'button', dataset: { key: 'logins-end' } },
    words.endOthers,
  );
  key.onclick = async () => {
    const ok = await confirmDialog({
      title: words.endOthersTitle(others),
      text: words.endOthersText,
      ok: words.endOthers,
      danger: true,
    });
    if (!ok) return;
    const answer = await act(null, () => api['sessions-end']());
    if (answer === undefined) return;
    // How many jukecord ended (a login may have ended by itself in the meantime), then the list as it is now.
    toast(words.endedLogins(answer.ended));
    void drawLogins(box);
  };
  return h('div', { class: 'line' }, h('div', { class: 'grow faint' }, words.endOthersHint(others)), key);
}

// The tokens' section: the list, then the form for a new one.
function fillTokens(
  box: HTMLElement,
  list: Token[],
  name: HTMLInputElement,
  why: HTMLElement,
  make: HTMLButtonElement,
  scope: Token['scope'],
  setScope: (value: Token['scope']) => void,
): void {
  const words = t();
  fill(
    box,
    h('h3', null, words.tokens),
    h('p', { class: 'faint section-hint' }, words.tokensHint),
    ...(list.length === 0
      ? [h('p', { class: 'faint section-hint' }, words.noTokens)]
      : list.map((token) => {
          // A small key with its face beside the faced Create, its word in the colour of what cannot be undone.
          const revoke = h(
            'button',
            {
              class: 'key sm bad',
              type: 'button',
              dataset: { key: 'revoke' },
              // Which token, for screen readers: the key's word alone would not say.
              'aria-label': `${words.revoke}: ${token.name}`,
            },
            words.revoke,
          );
          revoke.onclick = async () => {
            const ok = await confirmDialog({
              title: words.revokeTitle(token.name),
              text: words.revokeText,
              ok: words.revoke,
              danger: true,
            });
            // Not made busy: a disabled key drops the keyboard focus, which the drawing after must pass on.
            if (ok && (await act(null, () => api['token-revoke'](token.id))) !== undefined) void drawTokens(box);
          };
          const scopeName = { read: words.scopeRead, control: words.scopeControl, admin: words.scopeAdmin }[
            token.scope
          ];
          // Its name and how it is used, beside its Revoke, as a listening link's row (a key's icon before the two
          // lines stood on their middle, 9.5 px under the name it marks).
          return h(
            'div',
            { class: 'line', dataset: { id: String(token.id) } },
            h(
              'div',
              { class: 'grow' },
              h('div', null, token.name),
              h(
                'div',
                { class: 'faint' },
                // "used 3 h ago", in the panel's language whatever the browser's.
                `${scopeName} · ${token.usedAt ? words.usedAgo(ago(token.usedAt)) : words.neverUsed}`,
              ),
            ),
            revoke,
          );
        })),
    // A new token: its name, then what it may do and the key that makes it, each under its name (the row of View,
    // Control and Manage had none on the page), the two apart (on a touch screen both are a finger's height, and the
    // field touched the choices under it).
    h(
      'div',
      { class: 'token-new' },
      h(
        'div',
        { class: 'labelled' },
        h('label', { class: 'field-label', for: 'token-name' }, words.tokenName),
        h('label', { class: 'field' }, name),
        why,
      ),
      h(
        'div',
        { class: 'labelled' },
        h('span', { class: 'field-label', id: 'token-access-h' }, words.tokenAccess),
        h(
          'div',
          { class: 'line' },
          segmented(
            [
              ['read', words.scopeRead],
              ['control', words.scopeControl],
              ['admin', words.scopeAdmin],
            ],
            scope,
            setScope,
            words.tokenAccess,
          ),
          h('span', { class: 'grow' }),
          make,
        ),
      ),
    ),
  );
}

/** The keyboard shortcuts. */
export function shortcutsDialog(): void {
  const words = t();
  // The keys that work anywhere on the player's page.
  const anywhere: [string[], string][] = [
    [['Space'], words.keyPlayPause],
    [['←', '→'], words.keySeek],
    [['N'], words.keyNext],
    [[moveKey(browserPlatform()), '↑', '↓'], words.keyMove],
    [['/'], words.keySearch],
    [['?'], words.keyHelp],
  ];
  // The add field's keys, after "/" (said on the card's keys too, in their titles): the line of them under a search's
  // results told everyone how to use the card. Under a line that says where they work: among the others, "Add it to
  // the queue" on Enter read as a key that works anywhere.
  const inAddField: [string[], string][] = [
    [['Enter'], words.keyAddEnd],
    [['Shift', 'Enter'], words.keyAddNext],
    // Cmd on a Mac, where Ctrl+Enter is not the key (ready.ts, commandKey).
    [[commandKey(browserPlatform()), 'Enter'], words.keyAddNow],
  ];
  const row = ([keys, label]: [string[], string]) =>
    h('div', { class: 'line' }, h('span', { class: 'grow' }, label), ...keys.map((key) => h('kbd', null, key)));
  showDialog(
    words.shortcuts,
    h(
      'div',
      null,
      ...anywhere.map(row),
      h('p', { class: 'faint section-hint keys-where' }, words.keysInAddField),
      ...inAddField.map(row),
    ),
  );
}

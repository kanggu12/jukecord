/**
 * The host's settings page. Its first view is a tile for each area of jukecord's settings (the server and its
 * address, the bot, the logins, the database, the cache and the bus, the certificate authorities, the media and its
 * limits, the backups, the log; a split's services first): the area's icon, its lamp where it has a state, one
 * sentence of what is in use, two or three facts, and one key that says what it does. Where each value comes from,
 * and every setting, is behind Details.
 *
 * A change is a few steps in a sheet at the window's edge (views/settings-sheet.ts): a big choice first where there
 * is one, a few fields with what holds now filled in (more behind "More settings"), the checks, which run by
 * themselves (the rules jukecord holds values to, and the real tests of an address or a way of logging in), what will
 * happen, and the save with its progress. The database moves through its own four steps (views/move.ts). A restart
 * that changes wait for is said under the title, with its key. The host's alone: the API refuses everyone else.
 */
import { sayError, translate } from '../../../src/core/say.ts';
import {
  ApiError,
  api,
  type BotTest,
  type HostSetting,
  type HostSettingsView,
  type LoginTest,
  type ServerTest,
  type SettingsChanged,
  type Status,
} from '../api.ts';
import { breakable, fill, h, held, icon } from '../dom.ts';
import { wholeEnd } from '../i18n.ts';
import type { IconName } from '../icons.ts';
import { composing } from '../ready.ts';
import { state, t, update, watch } from '../state.ts';
import { lengthText, rounded } from '../time.ts';
import { confirmDialog, foundText, messageOf, problem, toast } from '../ui/layers.ts';
import { moveFlow, waitForRestart } from './move.ts';
import { copyLine } from './settings-copy.ts';
import {
  clearDraft,
  type DraftStart,
  type KeptAuthorities,
  keepDraft,
  keptAuthorities,
  keptChange,
  readDraft,
  resumeAt,
  resumeAuthorities,
  resumeChange,
  sessionDraftStorage,
} from './settings-draft.ts';
import {
  type AreaId,
  areasOf,
  areaTitle,
  botIdOf,
  type ChangeFlow,
  type Check,
  type Choice,
  changeLines,
  commonName,
  defaultWords,
  draftText,
  type FieldsPage,
  fieldsTitle,
  flowOf,
  holdsValue,
  inviteAddress,
  itemsOf,
  lineParts,
  lockWords,
  type Named,
  nowWords,
  oauthPortal,
  oneSetting,
  placeholderOf,
  requiredChecks,
  ruleChecks,
  runningWords,
  savedUnderWords,
  setDraft,
  setNameOf,
  settingsOfArea,
  staleConflict,
  summaryOf,
  troubleSentence,
  turnsOff,
  valueWords,
} from './settings-model.ts';
import { type AreaSheet, addressField, areaSheet, footKey } from './settings-sheet.ts';

// The settings each way of logging in tests with the page's values (the Discord login's return address is made of
// the server's), and each test.
const LOGIN_VALUES: Readonly<Record<string, readonly string[]>> = {
  'discord-login': ['JUKECORD_PUBLIC_URL', 'JUKECORD_PUBLISHED_PORT'],
  sso: [],
  directory: [],
};
const LOGIN_TESTS: Readonly<
  Record<string, (values: Record<string, string>, name: string, ca: string | undefined) => Promise<LoginTest>>
> = {
  'discord-login': (values) => api['auth-test-discord'](values),
  sso: (values, _name, ca) => api['auth-test-oidc'](values, ca),
  directory: (values, name, ca) => api['auth-test-ldap'](values, name || undefined, ca),
};

// A finding that says jukecord does not trust the authority that signed a certificate: the check then offers a place
// to give that authority, which the check trusts at once and the save keeps.
const UNTRUSTED = /to trust the authority that signed it/;

// A refusal of a setting put back alone that names the set it goes back with (`names`: the set, the save's problems).
const TOGETHER = /^reset them together: /;

// The icons of the areas, for the sheet's head (the tiles take theirs from the summary).
const AREA_ICON: Readonly<Record<AreaId, IconName>> = {
  services: 'network',
  server: 'globe',
  discord: 'bot',
  logins: 'log-in',
  database: 'database',
  cache: 'layers',
  authorities: 'shield-check',
  media: 'sliders-horizontal',
  backups: 'archive',
  logging: 'activity',
};

/** One step of a change, as the sheet shows it. */
type Step =
  | { readonly kind: 'choose' }
  | { readonly kind: 'fields'; readonly page: FieldsPage }
  | { readonly kind: 'check' }
  | { readonly kind: 'invite' }
  | { readonly kind: 'finish' };

/** A change under way in the sheet: what was chosen, where it stands, and what is typed. */
interface Run {
  readonly area: AreaId;
  /** How it was started (the area's steps, one setting alone, straight to the check), for a reload to start it again. */
  readonly start: DraftStart;
  readonly flow: ChangeFlow;
  /** Where it was opened from: a tile (its first page cancels) or the details (its first page goes back to them). */
  readonly from: 'tile' | 'details';
  chosen: Choice | null;
  at: number;
  /** The changes typed: a setting's name and its new text (null: back to the default). */
  readonly draft: Map<string, string | null>;
  /** Each setting's problem from the save that refused it, said at its field. */
  readonly problems: Map<string, string>;
  /** The pages whose More settings are open. */
  readonly more: Set<string>;
  /** The authority given to a check (a certificate the test trusts, saved with the change). */
  authority: string;
  /** The name the directory's test looks up. */
  lookup: string;
  /** The save's answer, once saved. */
  saved: SettingsChanged | null;
  /** What was saved, in words, as the summary said it before the save. */
  lines: ReturnType<typeof changeLines>;
  /** The bot's ID, read from a token typed before it was saved (a saved secret never comes back). */
  botId: string | null;
  /**
   * The last save's refusal where no field holds it (an environment that sets the setting now, a set put back only
   * together): a failed check on the check's page, with the key that mends it there when there is one. Gone once the
   * change moves on.
   */
  refusal?: Refusal | null;
  /**
   * The secrets typed before a reload, which the tab never keeps: each field open and empty, marked to be typed again,
   * until it is typed, kept or removed.
   */
  readonly retype: Set<string>;
}

// A line's parts side by side, each a piece of its own that the line wraps between (style.css, .set-parts). The space
// between them is for a screen reader and a copy: the dot drawn there is neither's.
const partsLine = (parts: readonly string[]): HTMLElement =>
  h('span', { class: 'set-parts' }, ...lineParts(parts).flatMap((part) => [h('span', null, ...breakable(part)), ' ']));

/** A change started with nothing typed yet (or with `draft`, the values a key of the details puts in it). */
function newRun(
  area: AreaId,
  start: DraftStart,
  flow: ChangeFlow,
  from: 'tile' | 'details',
  draft = new Map<string, string | null>(),
): Run {
  return {
    area,
    start,
    flow,
    from,
    chosen: null,
    at: 0,
    draft,
    problems: new Map(),
    more: new Set(),
    authority: '',
    lookup: '',
    saved: null,
    lines: [],
    botId: null,
    retype: new Set(),
  };
}

/**
 * A save jukecord refused, as the check's page says it: its words, the name of its check (what it is about; "Save"
 * when none is given), and the key that mends it when there is one, with the changes that key leaves (what will
 * happen is said of them: it listed one setting beside a key that put three back).
 */
interface Refusal {
  readonly text: string;
  readonly name?: string;
  readonly mend?: {
    readonly words: string;
    readonly key: string;
    readonly run: () => void;
    readonly draft?: ReadonlyMap<string, string | null>;
  };
}

/** The host's settings page. */
export function settingsPage(): HTMLElement {
  // The settings as last read, a restart asked for and not answered yet, and the sheet open now.
  let view: HostSettingsView | null = null;
  let restarting = false;
  let open: { sheet: AreaSheet; area: AreaId } | null = null;

  const title = h('h1');
  // What waits for a restart: a line of its own under the title, not a box (the sheet would stand across a box as
  // wide as the page).
  const strip = h('div', { class: 'set-restart', hidden: true, role: 'status' });
  const grid = h('div', { class: 'set-areas' });
  const page = h('main', { class: 'page settings-page' }, h('div', { class: 'page-head' }, title), strip, grid);

  // A setting by its name, as last read.
  const named: Named = (name) => view?.settings.find((setting) => setting.name === name);

  // An area whose change the address asks for (/settings?change=discord, the player's "Set up the bot"): opened once
  // the settings are first read.
  let asked = new URLSearchParams(location.search).get('change');
  // A change this tab kept unsaved (a reload, a tab opened again, Back out of the panel and Forward again), looked for
  // once, when the settings are first read: see settings-draft.ts.
  let resume = true;

  // The settings read again, and the page drawn from them; a failure is said, and the page keeps what it showed.
  const load = async (): Promise<void> => {
    try {
      view = await api['host-settings']();
    } catch (error) {
      problem(error);
      return;
    }
    draw();
    // The player's card about the bot follows what is saved here.
    update({ botWaits: view.restart.pending.includes('JUKECORD_DISCORD_TOKEN') });
    // Once only: every later read (a sheet closed, a save, a restart) finds the open sheet's own draft, not one to
    // bring back. An area asked for by the address is opened instead, unless the draft is that area's own.
    if (resume) {
      resume = false;
      if (resumeKept(view)) asked = null;
    }
    if (asked !== null) {
      const area = areasOf(view).find((each) => each === asked);
      asked = null;
      // The page's own address again first, so the sheet's place in the history is its own (Back closes it).
      history.replaceState(history.state, '', location.pathname);
      if (area) {
        const summary = summaryOf(view, area, state.status, t(), state.lang);
        const token = named('JUKECORD_DISCORD_TOKEN');
        // The bot's token is saved and waits for a restart: what is left of its setup, not its first step again.
        openArea(area, summary.key?.opens === 'change' ? 'change' : 'details', undefined, Boolean(token?.pending));
      }
    }
  };

  // The tiles and the restart's line from the settings read.
  const draw = (): void => {
    title.textContent = t().settings;
    if (!view) return;
    const shown = view;
    // The key that has the keyboard, found again on its new tile (a redraw after a sheet closes keeps it there).
    const active = document.activeElement;
    const kept = active instanceof HTMLElement && grid.contains(active) ? active.dataset.key : undefined;
    fill(grid, ...areasOf(shown).map((area) => tile(shown, area)));
    if (kept) grid.querySelector<HTMLElement>(`[data-key="${CSS.escape(kept)}"]`)?.focus({ preventScroll: true });
    drawStrip();
  };

  // ---- the tiles ----

  // An area's tile: its icon in a well, its name and lamp, what is in use, its facts, and its key.
  const tile = (shown: HostSettingsView, area: AreaId): HTMLElement => {
    const words = t();
    const summary = summaryOf(shown, area, state.status, words, state.lang);
    const id = `set-${area}`;
    // A new jukecord's one thing to do next: its bot. The key that sets it up is the page's main key then (not where
    // the environment sets the token: that key shows the details), unless a restart waits: Restart is the page's one
    // main key then.
    const first =
      area === 'discord' &&
      !named('JUKECORD_DISCORD_TOKEN')?.set &&
      summary.key?.opens === 'change' &&
      shown.restart.pending.length === 0;
    // The key that changes the area, raised, where something can be changed here.
    const changes = summary.key?.opens === 'change';
    const key =
      summary.key && changes
        ? h(
            'button',
            { class: first ? 'key primary set-key' : 'key set-key', type: 'button', dataset: { key: `open-${area}` } },
            summary.key.words,
          )
        : null;
    if (key) key.onclick = () => openArea(area, 'change');
    // The details, quiet at the tile's end in every tile alike: beside the key that changes, or alone where nothing
    // can be changed here, with the words that say what it shows ("See each service"). A split's tiles had them as the
    // raised key on the left in some tiles and the quiet one on the right in others.
    const details = summary.key
      ? h(
          'button',
          {
            class: 'key quiet set-more',
            type: 'button',
            dataset: { key: changes ? `details-${area}` : `open-${area}` },
          },
          changes ? words.setDetails : summary.key.words,
          icon('chevron-right', 'set-more-icon'),
        )
      : null;
    if (details) details.onclick = () => openArea(area, 'details');
    return h(
      'section',
      {
        class: area === 'services' ? 'card set-area wide' : 'card set-area',
        id,
        'aria-labelledby': `${id}-h`,
        // Its state's colour for its icon's well (a lamp that is lit: in use, waiting, a problem); else, on the tile
        // whose key is the page's main one (a new jukecord's bot), the brand's blue of what to act on.
        dataset: {
          area,
          ...(summary.lamp && summary.lamp.tone !== 'idle'
            ? { tone: summary.lamp.tone }
            : first && summary.key
              ? { tone: 'next' }
              : {}),
        },
      },
      h(
        'div',
        { class: 'set-area-head' },
        h('span', { class: 'set-well', 'aria-hidden': 'true' }, icon(summary.icon, 'set-well-icon')),
        h('h2', { class: 'set-area-name', id: `${id}-h` }, summary.title),
        summary.lamp
          ? h(
              'span',
              { class: `pill set-lamp tone-${summary.lamp.tone}` },
              h('span', { class: 'dot' }),
              summary.lamp.word,
            )
          : null,
      ),
      h('p', { class: 'set-sentence' }, summary.sentence),
      summary.facts.length > 0
        ? h(
            'dl',
            { class: 'set-facts' },
            ...summary.facts.flatMap(([name, value]) => [
              h('dt', null, name),
              h('dd', { title: value, 'data-clip': 'ok' }, value),
            ]),
          )
        : null,
      area === 'services' ? servicesList(shown) : null,
      h('div', { class: 'set-area-keys' }, key, details),
    );
  };

  // The services of a split jukecord: the core and each edge, with its lamp, version, time up and readiness.
  const servicesList = (shown: HostSettingsView): HTMLElement | null => {
    if (shown.services.length === 0) return null;
    const words = t();
    return h(
      'ul',
      { class: 'set-services', 'aria-label': words.setServices },
      ...shown.services.map((service) =>
        h(
          'li',
          { class: 'set-service' },
          h('span', { class: `dot ${service.ready === false ? 'tone-bad' : 'tone-play'}`, 'aria-hidden': 'true' }),
          h('b', null, service.role === 'core' ? words.setCore : words.setEdge),
          h('span', { class: 'set-service-name', title: service.name, 'data-clip': 'ok' }, service.name),
          h('span', { class: 'faint' }, `v${service.version}`),
          service.startedAt
            ? h(
                'span',
                { class: 'faint' },
                words.setUp(lengthText(rounded(Date.now() - service.startedAt), state.lang)),
              )
            : null,
          h(
            'span',
            { class: service.ready === false ? 'text-bad' : 'muted' },
            service.ready === false ? words.setNotReady : words.setReady,
          ),
        ),
      ),
    );
  };

  // Where the sheet's left edge stands: in the middle of the gap before the grid's last column (it covers whole
  // tiles there, cutting across none), in the page's side when that has room for it, the whole width on a narrow
  // window (the stylesheet's own width there) or with one column of tiles.
  const edge = (): number | null => {
    if (matchMedia('(max-width: 900px)').matches) return null;
    const style = getComputedStyle(grid);
    const columns = style.gridTemplateColumns.split(' ').map(Number.parseFloat).filter(Number.isFinite);
    if (columns.length < 2) return null;
    const box = grid.getBoundingClientRect();
    const gap = Number.parseFloat(style.columnGap) || 0;
    const side = document.documentElement.clientWidth - box.right - gap / 2;
    if (side >= 400) return box.right + gap / 2;
    return box.right - (columns.at(-1) ?? 0) - gap / 2;
  };

  // ---- the restart ----

  // The line under the title: how many changes wait for a restart, a key to each (its area's details), and Restart.
  const drawStrip = (): void => {
    const words = t();
    const pending = view?.restart.pending ?? [];
    strip.hidden = pending.length === 0 && !restarting;
    if (strip.hidden || !view) return;
    const shown = view;
    const names = pending
      .map((name) => named(name))
      .filter((setting): setting is HostSetting => Boolean(setting))
      .map((setting) => {
        const area = areaOf(setting);
        const section = areaTitle(shown, area, state.lang);
        const label = setting.label[state.lang];
        // Its area and its name, once when they are the same words (the authorities' one setting).
        const go = h(
          'button',
          { class: 'key sm', type: 'button' },
          section === label ? label : words.setSectionOf(section, label),
        );
        go.onclick = () => openArea(area, 'details', setting.name);
        return go;
      });
    const key = h(
      'button',
      { class: 'key primary', type: 'button', dataset: { key: 'restart' } },
      icon(restarting ? 'loader-circle' : 'rotate-ccw', restarting ? 'spin' : ''),
      restarting ? words.setRestarting : words.setRestart,
    );
    key.disabled = restarting;
    key.hidden = shown.restart.refusal !== null;
    key.onclick = () => void restartFromPage();
    fill(
      strip,
      // The icon, the words and Restart on one line (a key's height, centred), what waits under the words.
      icon('rotate-ccw', 'set-restart-mark'),
      h('b', { class: 'set-restart-title' }, words.setWaiting(pending.length)),
      key,
      // Why nothing would start jukecord again, in words; else the keys to what waits.
      shown.restart.refusal
        ? h('p', { class: 'set-restart-why faint' }, held(wholeEnd(sayError(shown.restart.refusal, state.lang))))
        : h('div', { class: 'set-restart-keys' }, ...names),
    );
  };

  // The area a setting is shown in.
  const areaOf = (setting: HostSetting): AreaId => setting.group as AreaId;

  // A restart from the page's line, after the question: the line says so until jukecord answers again.
  const restartFromPage = async (): Promise<void> => {
    const words = t();
    const who = view ? (words.supervisors[view.restart.supervisor] ?? view.restart.supervisor) : '';
    if (!(await confirmDialog({ title: words.setRestartTitle, text: words.setRestartText(who), ok: words.setRestart })))
      return;
    const asked = Date.now();
    try {
      await api.restart();
    } catch (error) {
      problem(error);
      return;
    }
    restarting = true;
    drawStrip();
    const back = await waitForRestart(asked, () => page.isConnected);
    restarting = false;
    if (!page.isConnected) return;
    if (back) {
      toast(words.setRestarted);
      await load();
    } else {
      drawStrip();
      toast(words.setStillDown, 'bad', 'circle-alert');
    }
  };

  // ---- the sheet ----

  // Opens an area's sheet: its details, or the steps of a change; `focus` is a setting to bring into sight, `saved` a
  // change of the bot whose token is saved already.
  const openArea = (area: AreaId, start: 'change' | 'details', focus?: string, saved = false): void => {
    const shown = view;
    if (!shown) return;
    const box = sheetOf(shown, area);
    if (start === 'details') showDetails(box, area, focus);
    else startChange(box, area, 'tile', saved);
  };

  // An area's sheet, empty, in place of the one open before. Once it closes, however that happened (saved, cancelled,
  // discarded, done), nothing of it is kept for a reload, and the tiles are read again.
  const sheetOf = (shown: HostSettingsView, area: AreaId): AreaSheet => {
    open?.sheet.close();
    // Whether the page has a scrollbar that takes room (not one drawn over the page, as a phone's or a Mac's), read
    // before the sheet holds the page still: its room is kept meanwhile (style.css), so nothing under the scrim moves
    // sideways and the sheet's edge stays in its gap.
    const root = document.documentElement;
    root.classList.toggle('still-gutter', innerWidth > root.clientWidth);
    const box = areaSheet(areaTitle(shown, area, state.lang), edge, () => {
      if (open?.sheet === box) open = null;
      // What it kept is its own, and it is gone: a reload brings nothing back now.
      clearDraft(sessionDraftStorage());
      // The tiles read again once it closes: a copy goes on after its sheet closes, a test may have changed nothing,
      // a save everything (the tile's key keeps the keyboard: the layer gives it back by its data-key).
      if (page.isConnected) void load();
    });
    open = { sheet: box, area };
    return box;
  };

  // ---- a change kept unsaved through a reload ----

  // The change this tab kept unsaved, opened again where it stood (its sheet, its choice, its step), its values back
  // in their fields, with a quiet line that says so; the secrets typed before are empty, each marked to be typed again.
  // Values changed elsewhere since are not put back over the new ones. True when a sheet opened.
  const resumeKept = (shown: HostSettingsView): boolean => {
    const storage = sessionDraftStorage();
    const kept = readDraft(storage);
    if (kept === null) return false;
    const area: AreaId = kept.sheet === 'change' ? kept.area : 'authorities';
    // Another area asked for by the address comes first, and what was kept goes (it is that sheet's no more).
    if (asked !== null && asked !== area) {
      clearDraft(storage);
      return false;
    }
    // The area asked for is the one kept: the page's own address again before its sheet opens, as an ask is met (a
    // reload after the sheet closed would open its change once more).
    if (asked !== null) history.replaceState(history.state, '', location.pathname);
    const words = t();
    if (kept.sheet === 'authorities') {
      const back = resumeAuthorities(kept, shown);
      if (back === null) {
        clearDraft(storage);
        // Changed meanwhile elsewhere: said, as a save that met the change would say it.
        toast(words.setChangedElsewhere);
        return false;
      }
      const box = sheetOf(shown, 'authorities');
      authoritiesFlow(box, shown, back.from, back);
      sayResumed(box, 0);
      return true;
    }
    const { resumed, dropped } = resumeChange(kept, shown, words, state.lang);
    if (resumed === null) {
      clearDraft(storage);
      if (dropped > 0) toast(words.setChangedElsewhere);
      return false;
    }
    const box = sheetOf(shown, resumed.area);
    const change = newRun(resumed.area, resumed.start, resumed.flow, resumed.from, resumed.draft);
    change.chosen = resumed.chosen;
    change.lookup = resumed.lookup;
    change.authority = resumed.authority;
    for (const step of resumed.more) change.more.add(step);
    // Each secret typed before: its field open and empty, marked to be typed again (the mark goes once it is).
    for (const name of resumed.retype) {
      change.retype.add(name);
      change.problems.set(name, words.draftRetype);
    }
    box.changes = () => change.draft.size;
    change.at = resumeAt(stepsOf(change), resumed.at, change.retype);
    showStep(box, change);
    sayResumed(box, dropped);
    // The line put at the top moved the fields down.
    showProblem(box);
    // The step put the keyboard where it is needed first (a secret to type again); the sheet, a moment after it opens,
    // gives it to its first field, and it is given back after that.
    const first = document.activeElement;
    queueMicrotask(() => {
      if (first instanceof HTMLElement && first.isConnected && box.isOpen()) first.focus({ preventScroll: true });
    });
    return true;
  };

  // The quiet line at the top of a sheet opened again from what the tab kept: its values are back (and, where some
  // changed elsewhere since, that those show their new values). It goes with the page once the change moves on.
  const sayResumed = (box: AreaSheet, dropped: number): void => {
    const words = t();
    box.page.prepend(
      h(
        'p',
        { class: 'set-note set-resumed', role: 'status' },
        icon('history'),
        h('span', null, dropped > 0 ? words.draftBackMoved : words.draftBack),
      ),
    );
  };

  // What a change holds, kept for a reload as it moves (settings-draft.ts): taken away once it holds nothing to keep.
  const keepChange = (change: Run): void => {
    keepDraft(
      sessionDraftStorage(),
      keptChange(
        {
          area: change.area,
          start: change.start,
          from: change.from,
          chosen: change.chosen?.id ?? null,
          at: change.at,
          draft: change.draft,
          retype: change.retype,
          more: change.more,
          lookup: change.lookup,
          authority: change.authority,
        },
        named,
      ),
    );
  };

  // A change of an area by its own steps: the database's move, the authorities' file, or the steps of its flow.
  const startChange = (box: AreaSheet, area: AreaId, from: 'tile' | 'details', saved = false): void => {
    const shown = view;
    if (!shown) return;
    const words = t();
    if (area === 'database') {
      moveFlow(box, shown, {
        icon: AREA_ICON.database,
        title: areaTitle(shown, 'database', state.lang),
        back: from === 'details' ? () => showDetails(box, 'database') : null,
        finished: () => void load(),
      });
      return;
    }
    if (area === 'authorities') {
      authoritiesFlow(box, shown, from);
      return;
    }
    // The bot jukecord is connected as: its application is the one a Discord login usually takes too.
    const flow = flowOf(shown, area, words, state.lang, state.me?.bot?.id ?? null);
    if (!flow) {
      showDetails(box, area);
      return;
    }
    run(box, newRun(area, { kind: 'area' }, flow, from), false, saved);
  };

  // ---- the details ----

  // An area's details: every setting, its value in words and where it comes from; a setting that can be changed
  // here opens a change of it alone. Its foot: Close, and the area's change.
  const showDetails = (box: AreaSheet, area: AreaId, focus?: string): void => {
    const shown = view;
    if (!shown) return;
    const words = t();
    box.changes = () => 0;
    // A change left for the details was dropped (asked first when it held something): nothing of it is kept now.
    clearDraft(sessionDraftStorage());
    box.head(AREA_ICON[area], areaTitle(shown, area, state.lang), null, 0);
    const settings = settingsOfArea(shown, area);
    // The rows, in parts for the logins.
    const rows: Node[] = [];
    if (area === 'services') {
      const list = servicesList(shown);
      if (list) rows.push(list);
    }
    if (area === 'database') rows.push(...databaseRows(shown));
    if (area === 'authorities') rows.push(...authorityRows(shown));
    const parts = shown.groups.find((group) => group.id === area)?.parts ?? [];
    if (parts.length > 0) {
      for (const part of parts) {
        rows.push(h('h3', { class: 'set-part' }, part.label[state.lang]));
        rows.push(
          rowList(
            box,
            area,
            settings.filter((setting) => setting.part === part.id),
          ),
        );
      }
    } else {
      // The database's address is its own row above, the authorities' file theirs.
      const listed = settings.filter(
        (setting) => setting.name !== 'JUKECORD_DATABASE_URL' && setting.name !== 'JUKECORD_CA_FILE',
      );
      if (listed.length > 0) rows.push(rowList(box, area, listed));
    }
    // Back to every default: the saved settings of the area that can change here, and the values saved under the
    // environment's own (they would come back once it no longer sets them), put back in one change.
    const saved = settings.filter(
      (setting) =>
        ((setting.locked === null && setting.source === 'saved') || Boolean(setting.savedUnder)) &&
        setting.name !== 'JUKECORD_DATABASE_URL' &&
        setting.name !== 'JUKECORD_CA_FILE',
    );
    if (saved.length > 0) {
      const back = h(
        'button',
        { class: 'key quiet set-defaults', type: 'button', dataset: { key: 'all-defaults' } },
        icon('rotate-ccw'),
        words.setAllDefaults,
      );
      back.onclick = () => {
        const all = new Map<string, string | null>(saved.map((setting) => [setting.name, null]));
        run(
          box,
          newRun(area, { kind: 'review' }, { area, step: null, question: null, choices: [] }, 'details', all),
          true,
        );
      };
      rows.push(h('div', { class: 'set-defaults-row' }, back));
    }
    box.show(...rows);
    // Its foot: Close, and the change its tile's key starts.
    const close = footKey(words.close);
    close.onclick = () => box.close();
    const summary = summaryOf(shown, area, state.status, words, state.lang);
    const main = summary.key?.opens === 'change' ? footKey(summary.key.words, true, `change-${area}`) : null;
    if (main) main.onclick = () => startChange(box, area, 'details');
    box.keys(close, main);
    // A setting asked for (from the restart's line): its row in sight, marked.
    if (focus) {
      const row = box.page.querySelector<HTMLElement>(`[data-name="${CSS.escape(focus)}"]`);
      row?.classList.add('set-row-asked');
      row?.scrollIntoView({ block: 'center' });
      row?.focus({ preventScroll: true });
    } else (main ?? close).focus({ preventScroll: true });
  };

  // The rows of some settings: each a key when it can be changed here (its change alone opens), else words.
  const rowList = (box: AreaSheet, area: AreaId, settings: readonly HostSetting[]): HTMLElement =>
    h('div', { class: 'set-rows' }, ...settings.map((setting) => detailRow(box, area, setting)));

  // The end of a row that does not open, in the column the chevrons of the others stand in (so every value ends on one
  // line): the lock of a value set elsewhere, or nothing.
  const rowEnd = (locked: boolean): Element =>
    locked ? icon('lock', 'set-row-go') : h('span', { class: 'set-row-go', 'aria-hidden': 'true' });

  // One setting in the details: its name and where its value comes from, its value in words, and a chevron when it
  // opens.
  const detailRow = (box: AreaSheet, area: AreaId, setting: HostSetting): HTMLElement => {
    const words = t();
    const lang = state.lang;
    const value = nowWords(setting, words, lang, named);
    const origin = originLine(setting);
    const locked = setting.locked !== null;
    const parts = [
      h(
        'span',
        { class: 'set-row-text' },
        h('span', { class: 'set-row-name' }, setting.label[lang]),
        origin,
        // The bus can be tried at another address before the environment changes it.
        setting.name === 'JUKECORD_BUS_URL' || (setting.name === 'JUKECORD_CACHE_URL' && locked)
          ? tryAddress(setting)
          : null,
        // A value saved here under the environment's: the key that takes it away (what is in use stays).
        locked && setting.savedUnder ? removeSaved(box, area, setting) : null,
      ),
      h('span', { class: 'set-row-value', title: value, 'data-clip': 'ok' }, value),
    ];
    if (locked) return h('div', { class: 'set-row', dataset: { name: setting.name } }, ...parts, rowEnd(true));
    const row = h(
      'button',
      { class: 'set-row', type: 'button', dataset: { name: setting.name } },
      ...parts,
      icon('chevron-right', 'set-row-go'),
    );
    row.onclick = () =>
      run(box, newRun(area, { kind: 'one', name: setting.name }, oneSetting(area, setting.name, words), 'details'));
    return row;
  };

  // The key that takes away a value saved under the environment's own: the change of it alone, at its check (what
  // will happen: the saved value goes, at once; the environment's stays in use).
  const removeSaved = (box: AreaSheet, area: AreaId, setting: HostSetting): HTMLElement => {
    const key = h(
      'button',
      { class: 'key sm set-try', type: 'button', dataset: { key: 'remove-saved' } },
      t().setRemoveSaved,
    );
    key.onclick = (event) => {
      event.stopPropagation();
      run(
        box,
        newRun(
          area,
          { kind: 'review' },
          { area, step: null, question: null, choices: [] },
          'details',
          new Map([[setting.name, null]]),
        ),
        true,
      );
    };
    return h('span', { class: 'set-try-box' }, key);
  };

  // Where a setting's value comes from and when a change applies, in a line: the default or saved here (a locked one
  // with why, and a value saved under it), waiting for a restart with the value in use until then, or refused at the
  // start.
  const originLine = (setting: HostSetting): HTMLElement => {
    const words = t();
    const lang = state.lang;
    const parts: string[] = [];
    let mark: IconName | null = null;
    let tone = '';
    // A locked value: why, in words (its lock stands at the row's end, where a row that opens has its chevron), and a
    // value saved here that it hides.
    if (setting.locked) parts.push(lockWords(setting, words, view?.edge ?? null));
    else parts.push(setting.source === 'saved' ? words.setSavedHere : words.setDefault);
    const under = savedUnderWords(setting, words, lang);
    if (under) parts.push(under);
    // A saved value says what its default is (what going back would give): every kind, and a secret whose default is
    // a value of its own (the shared cache's, in memory), not a secret that is simply not set without one.
    if (!setting.locked && setting.source === 'saved' && (!setting.secret || setting.default !== null))
      parts.push(words.setDefaultIs(defaultWords(setting, words, lang, named)));
    // A value the environment sets changes there, which jukecord reads at its start.
    const atOnce = setting.applies === 'now' && !setting.pending && !setting.locked;
    parts.push(atOnce ? words.setNow : words.setAfterRestart);
    if (setting.pending) {
      tone = 'tone-pause';
      mark = 'rotate-ccw';
      const running = setting.secret ? null : runningWords(setting, setting.running, words, lang);
      if (running !== null) parts.push(words.setInUse(running));
    }
    if (setting.refused) {
      tone = 'tone-bad';
      mark = 'circle-alert';
      parts.unshift(words.setRefused(labelled(foundText(setting.refused))));
    }
    return h(
      'span',
      { class: `set-origin ${tone} ${setting.source === 'saved' && !setting.locked ? 'saved' : ''}`.trim() },
      mark ? icon(mark) : null,
      partsLine(parts),
    );
  };

  // The database's own rows: the database in use (or the move under way), and the last switch that did not finish.
  const databaseRows = (shown: HostSettingsView): Node[] => {
    const words = t();
    const setting = named('JUKECORD_DATABASE_URL');
    if (!setting) return [];
    const move = shown.move.state;
    const failure = shown.move.lastFailure;
    const rows: Node[] = [
      h(
        'div',
        { class: 'set-rows' },
        h(
          'div',
          { class: 'set-row', dataset: { name: setting.name } },
          h(
            'span',
            { class: 'set-row-text' },
            h('span', { class: 'set-row-name' }, setting.label[state.lang]),
            setting.locked
              ? originLine(setting)
              : h(
                  'span',
                  { class: 'set-origin' },
                  move ? `${words.moveUnderWay} · ${foundText(move.where)}` : words.setDatabaseNow,
                ),
          ),
          h(
            'span',
            { class: 'set-row-value', title: foundText(setting.shown ?? ''), 'data-clip': 'ok' },
            foundText(setting.shown ?? ''),
          ),
          // Changed by the move (the sheet's main key), not by this row.
          rowEnd(setting.locked !== null),
        ),
      ),
    ];
    // The last switch that did not finish, under them.
    if (failure)
      rows.push(
        h(
          'p',
          { class: 'set-problem' },
          icon('circle-alert'),
          h('span', null, words.moveLastFailed(failure.where, foundText(failure.reason))),
        ),
      );
    return rows;
  };

  // The authorities' rows: where they come from (one name, its state as the value: built in only, saved here, or the
  // environment's file), and each certificate, all laid out alike.
  const authorityRows = (shown: HostSettingsView): Node[] => {
    const words = t();
    const authorities = shown.authorities;
    const setting = named('JUKECORD_CA_FILE');
    if (!setting) return [];
    // The value is what is trusted besides the built-in authorities (where they come from is the line under the name):
    // so many certificates, or the built-in ones only; the environment's file whose certificates could not be read
    // says whose it is (its problem is said under it).
    const count = authorities.certificates.length;
    const value =
      count > 0
        ? words.caCertificates(count)
        : authorities.source === 'environment'
          ? words.caFromEnvironment
          : words.caBuiltIn;
    const nodes: Node[] = [
      h(
        'div',
        { class: 'set-rows' },
        h(
          'div',
          { class: 'set-row', dataset: { name: setting.name } },
          h(
            'span',
            { class: 'set-row-text' },
            h('span', { class: 'set-row-name' }, setting.label[state.lang]),
            authorityOrigin(shown),
            // The environment's file is the host's own: its place is said (a file the page keeps is not: its name is
            // a hash that means nothing).
            authorities.source === 'environment' && authorities.file
              ? h('span', { class: 'set-origin mono', title: authorities.file, 'data-clip': 'ok' }, authorities.file)
              : null,
          ),
          h('span', { class: 'set-row-value', title: value, 'data-clip': 'ok' }, value),
          // Changed by the sheet's main key, not by this row.
          rowEnd(authorities.locked !== null),
        ),
      ),
    ];
    if (authorities.problem)
      nodes.push(
        h(
          'p',
          { class: 'set-problem' },
          icon('circle-alert'),
          h('span', null, held(wholeEnd(problemText('JUKECORD_CA_FILE', authorities.problem, true)))),
        ),
      );
    if (authorities.certificates.length > 0) nodes.push(certificateList(authorities.certificates));
    return nodes;
  };

  // Where the authorities come from and whether a restart applies them, as every row's line says it.
  const authorityOrigin = (shown: HostSettingsView): HTMLElement => {
    const words = t();
    const authorities = shown.authorities;
    const parts = [
      authorities.locked === 'environment'
        ? words.setByEnv(authorities.variable ?? 'JUKECORD_CA_FILE')
        : authorities.locked === 'split'
          ? words.setBySplit
          : authorities.source === 'saved'
            ? words.setSavedHere
            : words.setDefault,
      words.setAfterRestart,
      ...(authorities.pending && authorities.inUse > 0 ? [words.caInUse(authorities.inUse)] : []),
    ];
    return h(
      'span',
      { class: `set-origin ${authorities.pending ? 'tone-pause' : ''}`.trim() },
      // A lock stands at the row's end (rowEnd); a restart waited for, here.
      authorities.pending ? icon('rotate-ccw') : null,
      partsLine(parts),
    );
  };

  // ---- a change, step by step ----

  // Runs a change in the sheet: its steps from what is chosen, each page drawn as it is reached. `review` starts at
  // the check (every default put back, from the details).
  const run = (box: AreaSheet, change: Run, review = false, saved = false): void => {
    if (!view) return;
    box.changes = () => change.draft.size;
    // What is in use now is chosen already; a change of one setting, or with one way, has its one choice.
    change.chosen =
      change.flow.choices.find((each) => each.current) ??
      (change.flow.step === null ? (change.flow.choices[0] ?? null) : null);
    if (change.chosen) applyChoice(change, null, change.chosen);
    // At the check for a change that is made already (`review`), at the bot's invitation for one that is saved.
    const start = review ? 'check' : saved ? 'invite' : null;
    change.at = Math.max(
      0,
      stepsOf(change).findIndex((step) => step.kind === start),
    );
    showStep(box, change);
  };

  // The steps of a change as chosen so far: the choice, each page of fields, the check, and the end (the bot's adds
  // its invitation before it).
  const stepsOf = (change: Run): Step[] => {
    const steps: Step[] = [];
    if (change.flow.step !== null) steps.push({ kind: 'choose' });
    for (const page of change.chosen?.pages ?? []) steps.push({ kind: 'fields', page });
    steps.push({ kind: 'check' });
    if (change.area === 'discord' && change.chosen?.id === 'bot') steps.push({ kind: 'invite' });
    steps.push({ kind: 'finish' });
    return steps;
  };

  // The step of the page of fields that holds a setting, by its place among the steps (-1: no page holds it).
  const pageOf = (change: Run, name: string): number =>
    stepsOf(change).findIndex(
      (step) => step.kind === 'fields' && [...step.page.fields, ...step.page.more].includes(name),
    );

  // The names of the steps, for the head's step bar.
  const stepNames = (change: Run): string[] => {
    const words = t();
    return stepsOf(change).map((step) =>
      step.kind === 'choose'
        ? (change.flow.step ?? '')
        : step.kind === 'fields'
          ? step.page.step
          : step.kind === 'check'
            ? words.stepCheck
            : step.kind === 'invite'
              ? words.stepInvite
              : change.area === 'discord'
                ? words.stepRestart
                : words.stepSave,
    );
  };

  // A choice made: the values the last one set are taken back, and the new one's are put in.
  const applyChoice = (change: Run, before: Choice | null, after: Choice): void => {
    for (const name of Object.keys(before?.sets ?? {})) if (!(name in after.sets)) change.draft.delete(name);
    for (const [name, value] of Object.entries(after.sets)) {
      const setting = named(name);
      if (setting) setDraft(change.draft, setting, value);
    }
  };

  // The step a change stands at, drawn: its head, its page and its keys.
  const showStep = (box: AreaSheet, change: Run): void => {
    const shown = view;
    if (!shown) return;
    const steps = stepsOf(change);
    const step = steps[change.at] ?? steps[0];
    if (!step) return;
    // Where it stands now kept for a reload, with what it holds (nothing once saved: the draft is empty then).
    keepChange(change);
    // A save's refusal is the check page's: moved on from it, the change is another (its values may change).
    if (step.kind !== 'check') change.refusal = null;
    // One setting alone has no steps to show beside its own page's name.
    const names = stepNames(change);
    box.head(AREA_ICON[change.area], areaTitle(shown, change.area, state.lang), names, change.at);
    if (step.kind === 'choose') choosePage(box, change);
    else if (step.kind === 'fields') fieldsPage(box, change, step.page);
    else if (step.kind === 'check') checkPage(box, change);
    else if (step.kind === 'invite') invitePage(box, change);
    else finishPage(box, change);
  };

  // The key that goes back a step (from the first: to the details, or out of the sheet).
  const backKey = (box: AreaSheet, change: Run): HTMLButtonElement => {
    const words = t();
    const first = change.at === 0;
    const key = footKey(first && change.from === 'tile' ? words.cancel : words.wizardBack);
    key.onclick = () => {
      if (!first) {
        change.at -= 1;
        showStep(box, change);
      } else if (change.from === 'details') {
        // Back to the details asks first, as leaving does, when something is typed.
        void (async () => {
          if (change.draft.size > 0 && !(await askToDrop(box))) return;
          showDetails(box, change.area);
        })();
      } else void box.leave();
    };
    return key;
  };

  // Asks the sheet's question without leaving it (back from a change to the details): true to drop what is typed.
  const askToDrop = (box: AreaSheet): Promise<boolean> => box.confirm();

  // The key that goes on to the next step.
  const nextKey = (box: AreaSheet, change: Run, words = t().wizardNext): HTMLButtonElement => {
    const key = footKey(words, true, 'next');
    key.onclick = () => {
      change.at += 1;
      showStep(box, change);
    };
    return key;
  };

  // The first page: the question and its big choices, the one in use chosen, each with what it is and its state.
  const choosePage = (box: AreaSheet, change: Run): void => {
    const words = t();
    const next = nextKey(box, change);
    next.disabled = change.chosen === null;
    const cards = h('div', { class: 'set-choices', role: 'radiogroup', 'aria-label': change.flow.question ?? '' });
    for (const option of change.flow.choices) {
      const card = h(
        'button',
        {
          class: 'set-choice',
          type: 'button',
          role: 'radio',
          'aria-checked': String(change.chosen?.id === option.id),
          dataset: { choice: option.id },
        },
        h(
          'span',
          { class: 'set-choice-text' },
          h('span', { class: 'set-choice-name' }, option.name),
          h('span', { class: 'set-choice-hint' }, option.locked ?? option.hint),
        ),
        option.state
          ? h(
              'span',
              { class: `pill set-choice-state ${option.state === words.stateOn ? 'tone-play' : 'tone-idle'}` },
              h('span', { class: 'dot' }),
              option.state,
            )
          : null,
        h('span', { class: 'set-choice-check', 'aria-hidden': 'true' }, icon('check', 'set-check-icon')),
      );
      if (option.locked) {
        card.disabled = true;
        card.setAttribute('aria-disabled', 'true');
      }
      card.onclick = () => {
        const before = change.chosen;
        if (before?.id !== option.id) {
          change.chosen = option;
          applyChoice(change, before, option);
          // The choice and the values it sets kept for a reload.
          keepChange(change);
        }
        for (const other of cards.children) other.setAttribute('aria-checked', String(other === card));
        next.disabled = false;
        // The step bar follows the choice (its pages of fields are its own).
        const shown = view;
        if (shown)
          box.head(AREA_ICON[change.area], areaTitle(shown, change.area, state.lang), stepNames(change), change.at);
      };
      cards.append(card);
    }
    box.show(h('h3', { class: 'set-question' }, change.flow.question ?? ''), cards);
    box.keys(backKey(box, change), next);
    (
      cards.querySelector<HTMLElement>('[aria-checked="true"]') ??
      cards.querySelector<HTMLElement>('.set-choice:not(:disabled)')
    )?.focus({
      preventScroll: true,
    });
  };

  // A page of fields: each setting's name, its field with what holds now in it, what it is, and where its value comes
  // from; the seldom changed ones behind More settings; a way of logging in that is on, its key to turn it off.
  const fieldsPage = (box: AreaSheet, change: Run, fieldsOf: FieldsPage): void => {
    const words = t();
    const shown = view;
    if (!shown) return;
    const settingsOn = (names: readonly string[]) =>
      names.map((name) => named(name)).filter((setting): setting is HostSetting => Boolean(setting));
    const mainSettings = settingsOn(fieldsOf.fields);
    const main = mainSettings.map((setting) => field(change, setting));
    const extra = settingsOn(fieldsOf.more);
    const content: (Node | null)[] = [];
    // The choice made, as the page's title (what these fields are for), unless its first field has its name ("Public
    // address" over a field "Public address" said it twice in a row).
    const title = fieldsTitle(change.chosen, change.flow.step, mainSettings[0], state.lang);
    if (title !== null) content.push(h('h3', { class: 'set-question' }, title));
    // The Discord login's application: after its ID and secret, the address it must list (see returnField).
    const returning =
      change.chosen?.test === 'discord-login' || fieldsOf.fields.includes('JUKECORD_OIDC_CLIENT_ID')
        ? returnField(change)
        : null;
    const fields = h('div', { class: 'set-fields' }, ...main, returning?.box ?? null);
    // The portal's link follows the ID as it is typed: the application's own page once it reads as one.
    if (returning) fields.addEventListener('input', returning.follow);
    content.push(fields);
    if (extra.length > 0) {
      const opened = change.more.has(fieldsOf.step) || extra.some((setting) => change.problems.has(setting.name));
      const list = h('div', { class: 'set-fields set-fields-more' }, ...extra.map((setting) => field(change, setting)));
      list.hidden = !opened;
      const toggle = h(
        'button',
        { class: 'key quiet set-toggle', type: 'button', 'aria-expanded': String(opened) },
        icon('chevron-down', 'set-toggle-icon'),
        h('span', null, opened ? words.flowLess : words.flowMore(extra.length)),
      );
      toggle.onclick = () => {
        const now = list.hidden;
        list.hidden = !now;
        if (now) change.more.add(fieldsOf.step);
        else change.more.delete(fieldsOf.step);
        // Open or closed as it was after a reload too.
        keepChange(change);
        toggle.setAttribute('aria-expanded', String(now));
        fill(
          toggle,
          icon('chevron-down', 'set-toggle-icon'),
          h('span', null, now ? words.flowLess : words.flowMore(extra.length)),
        );
      };
      content.push(toggle, list);
    }
    // A way of logging in that is on: its key to turn it off, which goes straight to the check.
    const off = change.chosen?.offSets;
    if (off && change.chosen) {
      // The way's own name where the card's alone would read as something else (the Discord login, not the bot).
      const name = change.chosen.offName ?? change.chosen.name;
      const turn = h(
        'button',
        { class: 'key quiet set-turn-off', type: 'button' },
        icon('circle-minus'),
        words.flowTurnOff(name),
      );
      turn.onclick = () => {
        for (const [key, value] of Object.entries(off)) {
          const setting = named(key);
          if (setting) setDraft(change.draft, setting, value);
        }
        change.at = stepsOf(change).findIndex((step) => step.kind === 'check');
        showStep(box, change);
      };
      content.push(h('div', { class: 'set-turn-row' }, turn));
    }
    box.show(...content);
    // Next goes on once what the choice needs on this page holds a value: an empty one is said at its field, and the
    // step stays where it is (its mark in the step bar not done). Past an empty token, the step was marked done and the
    // check failed beside a key that closed the sheet.
    const next = nextKey(box, change);
    next.onclick = () => {
      const here = new Set([...fieldsOf.fields, ...fieldsOf.more]);
      const missing = requiredChecks(change.chosen, change.draft, words, state.lang, named).filter(
        (check) => check.setting !== undefined && here.has(check.setting),
      );
      if (missing.length > 0) {
        for (const check of missing) if (check.setting) change.problems.set(check.setting, check.detail);
        showStep(box, change);
        return;
      }
      change.at += 1;
      showStep(box, change);
    };
    box.keys(backKey(box, change), next);
    // The first field with a problem, else the first field, under the keyboard: an address's field too (a textarea,
    // whose words wrap), which was passed over for the field after it.
    const problemField = box.page.querySelector<HTMLElement>(
      '.set-field[data-problem] :is(input, textarea, button):not(:disabled)',
    );
    (
      problemField ??
      box.page.querySelector<HTMLElement>('.set-field :is(input, textarea):not(:disabled), .set-field button')
    )?.focus({
      preventScroll: true,
    });
    showProblem(box);
  };

  // The first field with a problem, brought into sight whole, its reason under it too: on a phone the field stood at the
  // sheet's foot and what was wrong with it below the fold. Where it is in sight already nothing moves.
  const showProblem = (box: AreaSheet): void =>
    box.page.querySelector('.set-field[data-problem]')?.scrollIntoView({ block: 'nearest' });

  // A login's return address, Discord's or the identity provider's (its client must list it as Discord's application
  // must), as jukecord says it (its public address's /auth/callback): Discord sends people
  // back only to an address the application's OAuth2 redirects list, which the host learnt only from the check, once
  // it had failed. Laid out as a field: its name, the address with its Copy key, what it is for, and the Developer
  // Portal's page where the redirects are listed (the application's own once its ID reads as one, as the bot's token
  // has its portal link). None from a jukecord that does not say it.
  const returnField = (change: Run): { box: HTMLElement; follow: () => void } | null => {
    const words = t();
    const sso = change.chosen?.test !== 'discord-login';
    const address = sso ? view?.ssoRedirect : view?.discordRedirect;
    if (!address) return null;
    // The application's ID as the page holds it now: typed, filled in from the bot's, or saved.
    const idNow = () => {
      const setting = named('JUKECORD_DISCORD_CLIENT_ID');
      return setting ? draftText(setting, change.draft) : null;
    };
    const portal = h(
      'a',
      {
        class: 'set-link',
        href: oauthPortal(idNow()),
        target: '_blank',
        rel: 'noopener noreferrer',
        dataset: { key: 'oauth-portal' },
      },
      words.botPortal,
      icon('external-link'),
    );
    const box = h(
      'div',
      { class: 'set-field set-return', role: 'group', 'aria-labelledby': 'set-return-name' },
      h('span', { class: 'set-field-name', id: 'set-return-name' }, words.loginReturn),
      copyLine(address, 'copy-return'),
      h('p', { class: 'set-field-help' }, sso ? words.ssoReturnHelp : words.loginReturnHelp),
      // The identity provider's own page is nowhere jukecord knows.
      sso ? null : portal,
    );
    return { box, follow: () => portal.setAttribute('href', oauthPortal(idNow())) };
  };

  // One setting's field: its name, its control, what it is, its state, a key back to its default when it is saved
  // here, and its problem. A locked one shows its value and why it is locked.
  const field = (change: Run, setting: HostSetting): HTMLElement => {
    const words = t();
    const lang = state.lang;
    const id = `field-${setting.name}`;
    const problemLine = h('p', { class: 'set-problem', hidden: true });
    const stateLine = h('span', { class: 'set-origin' });
    // The state's line and the key back to the default, under the field (none for a secret not set and not changed).
    const foot = h('div', { class: 'set-field-foot' });
    const box = h('div', { class: 'set-field', dataset: { name: setting.name } });
    if (setting.locked) {
      fill(
        box,
        h('span', { class: 'set-field-name' }, setting.label[lang]),
        h(
          'span',
          { class: 'set-locked-value', title: nowWords(setting, words, lang, named), 'data-clip': 'ok' },
          nowWords(setting, words, lang, named),
        ),
        h(
          'span',
          { class: 'set-origin' },
          icon('lock'),
          h('span', null, held(lockWords(setting, words, view?.edge ?? null))),
        ),
      );
      box.classList.add('locked');
      return box;
    }
    // A value saved here goes back to its default in one press, which says what the default is (made below).
    let back: HTMLButtonElement | null = null;
    // The state under the field, only where its value is not the default: changed here (back to the default, removed,
    // typed and not saved), or saved here. A default untouched says nothing: a lone "Default" stood under every field
    // not set yet.
    const drawState = () => {
      const changed = change.draft.has(setting.name);
      const next = change.draft.get(setting.name);
      // A field the choice needs that holds nothing yet says no state of its own: "Default" stood right over "Type it
      // to go on", a default it does not have.
      const neededEmpty =
        !setting.secret && Boolean(change.chosen?.required.includes(setting.name)) && !draftText(setting, change.draft);
      // A secret not set says so beside its key already ("Not set" twice, two lines apart): its line waits for a change.
      const stateWords = neededEmpty
        ? ''
        : changed
          ? next === null
            ? setting.secret && setting.default === null
              ? words.setRemoved
              : words.setToDefault
            : words.setUnsaved
          : setting.source === 'saved' && (!setting.secret || setting.set)
            ? words.setSavedHere
            : '';
      fill(stateLine, stateWords ? h('span', null, stateWords) : null);
      stateLine.classList.toggle('changed', changed);
      box.toggleAttribute('data-changed', changed);
      // Its problem: the save's refusal, or a value it must hold.
      const said = change.problems.get(setting.name);
      problemLine.hidden = !said;
      box.toggleAttribute('data-problem', Boolean(said));
      fill(problemLine, said ? icon('circle-alert') : null, said ? h('span', null, held(wholeEnd(said))) : null);
      for (const input of box.querySelectorAll('input, textarea')) {
        if (said) input.setAttribute('aria-invalid', 'true');
        else input.removeAttribute('aria-invalid');
      }
      if (back) back.hidden = !(setting.source === 'saved' && !setting.secret && next !== null);
      foot.hidden = !stateWords && (back === null || back.hidden);
    };
    const changed = (value: string | null | undefined) => {
      setDraft(change.draft, setting, value);
      change.problems.delete(setting.name);
      // A secret marked to be typed again is typed, kept or removed now: marked no more.
      change.retype.delete(setting.name);
      // Kept for a reload as it is typed (a secret by its name alone: settings-draft.ts).
      keepChange(change);
      drawState();
    };
    const control = controlOf(change, setting, id, changed);
    if (setting.source === 'saved' && !setting.secret) {
      const key = h(
        'button',
        { class: 'key quiet sm set-back', type: 'button', dataset: { key: 'use-default' } },
        icon('rotate-ccw'),
        words.useDefault(defaultWords(setting, words, lang, named)),
      );
      key.onclick = () => {
        control.reset(null);
        changed(null);
      };
      back = key;
    }
    // Its name: the label of its field (a row of choices is named by it too, through its id).
    const labelled = control.labelled
      ? h('label', { class: 'set-field-name', for: id, id: `${id}-name` }, setting.label[lang])
      : h('span', { class: 'set-field-name', id: `${id}-name` }, setting.label[lang]);
    fill(foot, stateLine, back);
    fill(
      box,
      h(
        'div',
        { class: control.inline ? 'set-field-line inline' : 'set-field-line' },
        labelled,
        control.inline ? control.element : null,
      ),
      control.inline ? null : control.element,
      // Its help as the settings' table says it (the API's words: their last ones kept together here, as the panel's own
      // are in i18n.ts).
      h('p', { class: 'set-field-help' }, held(wholeEnd(setting.help[lang]))),
      foot,
      problemLine,
    );
    if (control.portal) box.querySelector('.set-field-help')?.after(control.portal);
    drawState();
    return box;
  };

  // ---- the controls ----

  /** A setting's control: its element, whether a label names it, whether it stands on its name's line, and a reset. */
  interface Control {
    readonly element: HTMLElement;
    readonly labelled: boolean;
    readonly inline: boolean;
    /** Puts the control back to a value (null: the default), as the field shows it. */
    reset(value: string | null): void;
    /** Something shown under the field's words (the bot's token: where it comes from). */
    readonly portal?: HTMLElement;
  }

  // The control of a setting, by its kind.
  const controlOf = (
    change: Run,
    setting: HostSetting,
    id: string,
    changed: (value: string | null | undefined) => void,
  ): Control => {
    if (setting.secret) return secretControl(change, setting, id, changed);
    if (setting.name === 'JUKECORD_TRUST_PROXY') return proxyControl(change, setting, id, changed);
    switch (setting.kind) {
      case 'boolean':
        return switchControl(change, setting, id, changed);
      case 'choice':
        return choiceControl(change, setting, id, changed);
      case 'duration':
      case 'size':
        return amountControl(change, setting, id, changed);
      case 'list':
        return setting.choices ? chipsControl(change, setting, id, changed) : textControl(change, setting, id, changed);
      default:
        return textControl(change, setting, id, changed);
    }
  };

  // Words, an address, a number, a time of day, or a list typed with its separator: what holds now in the field (its
  // default, filled in), emptied for a default that is made from something else.
  const textControl = (
    change: Run,
    setting: HostSetting,
    id: string,
    changed: (value: string | null | undefined) => void,
  ): Control => {
    const words = t();
    const now = draftText(setting, change.draft) ?? '';
    // An empty field's default in words where it is made from something else, else an example of its form (never
    // "None", which read as a value typed).
    const placeholder = placeholderOf(setting, words, state.lang, named);
    // Emptied: back to the default; anything else is the value typed.
    const typed = (text: string) => changed(text.trim() === '' ? null : text.trim());
    // An address in a field whose words wrap (an identity provider's can be long), read whole at every width.
    if (setting.kind === 'url') {
      const address = addressField({
        id,
        placeholder,
        ...(setting.maxLength ? { maxlength: String(setting.maxLength) } : {}),
      });
      address.input.value = now;
      address.input.oninput = () => typed(address.input.value);
      return {
        element: address.box,
        labelled: true,
        inline: false,
        reset: (value) => {
          address.input.value = value ?? setting.default ?? '';
          address.fit();
        },
      };
    }
    const input = h('input', {
      type: 'text',
      id,
      autocomplete: 'off',
      spellcheck: 'false',
      value: now,
      placeholder,
      ...(setting.kind === 'integer' || setting.kind === 'time' ? { inputmode: 'numeric' } : {}),
      ...(setting.maxLength ? { maxlength: String(setting.maxLength) } : {}),
    });
    input.oninput = () => typed(input.value);
    return {
      element: h('span', { class: 'field set-input' }, input),
      labelled: true,
      inline: false,
      reset: (value) => {
        input.value = value ?? setting.default ?? '';
      },
    };
  };

  // Yes or no, on its name's line.
  const switchControl = (
    change: Run,
    setting: HostSetting,
    id: string,
    changed: (value: string | null | undefined) => void,
  ): Control => {
    const [yes = 'true', no = 'false'] = setting.words ?? [];
    const isOn = (text: string | null) => (text ?? setting.default ?? no).toLowerCase() === yes.toLowerCase();
    const toggle = h('button', {
      class: 'switch',
      type: 'button',
      role: 'switch',
      id,
      'aria-label': setting.label[state.lang],
    });
    const show = (on: boolean) => toggle.setAttribute('aria-checked', String(on));
    toggle.onclick = () => {
      const on = toggle.getAttribute('aria-checked') !== 'true';
      show(on);
      changed(on ? yes : no);
    };
    show(isOn(draftText(setting, change.draft)));
    return { element: toggle, labelled: true, inline: true, reset: (value) => show(isOn(value)) };
  };

  // One of a few words, as a row of choices.
  const choiceControl = (
    change: Run,
    setting: HostSetting,
    id: string,
    changed: (value: string | null | undefined) => void,
  ): Control => {
    const words = t();
    const row = h('div', { class: 'seg set-seg', role: 'group', id, 'aria-labelledby': `${id}-name` });
    const show = (chosen: string) => {
      for (const button of row.children)
        button.setAttribute('aria-pressed', String((button as HTMLElement).dataset.word === chosen));
    };
    for (const word of setting.choices ?? []) {
      const button = h('button', { type: 'button', dataset: { word } }, words.choiceNames[word] ?? word);
      button.onclick = () => {
        show(word);
        changed(word);
      };
      row.append(button);
    }
    show(draftText(setting, change.draft) ?? '');
    return { element: row, labelled: false, inline: false, reset: (value) => show(value ?? setting.default ?? '') };
  };

  // Some of a few words (the link services): chips, each on or off; none on is the list's off word.
  const chipsControl = (
    change: Run,
    setting: HostSetting,
    id: string,
    changed: (value: string | null | undefined) => void,
  ): Control => {
    const words = t();
    const separator = setting.separator ?? ', ';
    const row = h('div', { class: 'seg chips set-seg', role: 'group', id, 'aria-labelledby': `${id}-name` });
    const show = (items: readonly string[]) => {
      for (const button of row.children)
        button.setAttribute('aria-pressed', String(items.includes((button as HTMLElement).dataset.word ?? '')));
    };
    for (const word of setting.choices ?? []) {
      const button = h('button', { type: 'button', dataset: { word } }, words.choiceNames[word] ?? word);
      button.onclick = () => {
        const chosen = [...row.children]
          .filter((item) => (item === button) !== (item.getAttribute('aria-pressed') === 'true'))
          .map((item) => (item as HTMLElement).dataset.word ?? '');
        show(chosen);
        changed(chosen.length === 0 ? (setting.off ?? '') : chosen.join(separator));
      };
      row.append(button);
    }
    show(itemsOf(setting, draftText(setting, change.draft)));
    return {
      element: row,
      labelled: false,
      inline: false,
      reset: (value) => show(itemsOf(setting, value ?? setting.default)),
    };
  };

  // A duration or a size: its number, its unit beside it, and Off where the setting can be off.
  const amountControl = (
    change: Run,
    setting: HostSetting,
    id: string,
    changed: (value: string | null | undefined) => void,
  ): Control => {
    const words = t();
    const size = setting.kind === 'size';
    // The units offered: a size's by its smallest value, a duration's seconds to hours.
    const units = size ? (/kib|kb/i.test(setting.min ?? '') ? ['KiB', 'MiB'] : ['MiB', 'GiB']) : ['s', 'm', 'h'];
    const parse = (text: string) => {
      const match = /^\s*(\d+(?:\.\d+)?)\s*([a-z]*)\s*$/i.exec(text);
      if (!match) return { amount: text, unit: units[0] ?? '' };
      return { amount: match[1] ?? '', unit: match[2] || (size ? 'B' : 's') };
    };
    const isOff = (text: string) => setting.off !== null && text === setting.off;
    const now = draftText(setting, change.draft) ?? '';
    const start = parse(now);
    // A unit the value has besides (a size in bytes, a duration in minutes written "min").
    if (!units.some((unit) => unit.toLowerCase() === start.unit.toLowerCase())) units.push(start.unit);
    let off = isOff(now);
    let unit = off
      ? (units[1] ?? units[0] ?? '')
      : (units.find((item) => item.toLowerCase() === start.unit.toLowerCase()) ?? start.unit);
    const input = h('input', {
      type: 'text',
      id,
      inputmode: 'decimal',
      autocomplete: 'off',
      value: off ? '' : start.amount,
    });
    const row = h('div', { class: 'seg unit-seg set-seg', role: 'group', 'aria-labelledby': `${id}-name` });
    const label = (word: string) => (size ? word : (words.setUnits[word] ?? word));
    const show = () => {
      for (const button of row.children) {
        const word = (button as HTMLElement).dataset.unit ?? '';
        button.setAttribute('aria-pressed', String(off ? word === '' : word === unit));
      }
      input.disabled = off;
    };
    const tell = () => {
      const amount = input.value.trim();
      changed(off ? (setting.off ?? '') : amount === '' ? null : `${amount}${unit}`);
    };
    for (const choice of [...(setting.off !== null ? [null] : []), ...units]) {
      const button = h(
        'button',
        { type: 'button', dataset: { unit: choice ?? '' } },
        choice === null ? words.setOff : label(choice),
      );
      button.onclick = () => {
        off = choice === null;
        if (choice !== null) unit = choice;
        show();
        tell();
      };
      row.append(button);
    }
    input.oninput = tell;
    show();
    return {
      element: h('div', { class: 'set-amount' }, h('span', { class: 'field set-input amount' }, input), row),
      labelled: true,
      inline: false,
      reset: (value) => {
        const text = value ?? setting.default ?? '';
        off = isOff(text);
        const parsed = parse(text);
        input.value = off ? '' : parsed.amount;
        if (!off) unit = units.find((item) => item.toLowerCase() === parsed.unit.toLowerCase()) ?? parsed.unit;
        show();
      },
    };
  };

  // A secret: set or not, a key to set it (a new one, when it is set) and one to remove a saved one; its field opens
  // at once while it is not set and the change asks for it (a new bot's token).
  const secretControl = (
    change: Run,
    setting: HostSetting,
    id: string,
    changed: (value: string | null | undefined) => void,
  ): Control => {
    const words = t();
    const element = h('div', { class: 'set-secret' });
    // Where a bot's token comes from: Discord's own page for applications.
    const portal =
      setting.name === 'JUKECORD_DISCORD_TOKEN'
        ? h(
            'a',
            {
              class: 'set-link',
              href: 'https://discord.com/developers/applications',
              target: '_blank',
              rel: 'noopener noreferrer',
            },
            words.botPortal,
            icon('external-link'),
          )
        : null;
    const closed = () => {
      const shownValue =
        setting.shown === null ? null : (valueWords(setting, setting.shown, words, state.lang) ?? setting.shown);
      const removed = change.draft.get(setting.name) === null;
      const status = h(
        'span',
        { class: 'set-secret-state', id, title: shownValue ?? '', 'data-clip': 'ok' },
        removed ? words.setNotSet : (shownValue ?? (setting.set ? words.setIsSet : words.setNotSet)),
      );
      // "Set" while there is none, "Change" for a new one.
      const set = h(
        'button',
        { class: 'key', type: 'button', dataset: { key: 'secret-set' } },
        setting.set && !removed ? words.setChange : words.setSet,
      );
      set.onclick = () => opened(true);
      // A secret whose default is a value of its own (the shared cache's: in memory) goes back to it, and its key says
      // so as every other setting's does; any other is removed.
      const remove = h(
        'button',
        { class: 'key', type: 'button' },
        setting.default === null ? words.setRemove : words.useDefault(defaultWords(setting, words, state.lang, named)),
      );
      remove.hidden = !(setting.set && setting.source === 'saved') || removed;
      remove.onclick = () => {
        changed(null);
        closed();
      };
      fill(element, status, set, remove);
    };
    const opened = (focus: boolean) => {
      // An address with a password in it is read as it is typed, in a field whose words wrap (it is long); a password
      // or a token is not shown.
      const address = setting.kind === 'url' ? addressField({ id, placeholder: setting.default ?? '' }) : null;
      const input =
        address?.input ??
        h('input', { type: 'password', id, autocomplete: 'off', spellcheck: 'false', placeholder: '' });
      input.value = change.draft.get(setting.name) ?? '';
      input.oninput = () => changed(input.value.trim() === '' ? undefined : input.value.trim());
      // Keep: the saved one stays (only where there is one to keep).
      const keep = setting.set ? h('button', { class: 'key', type: 'button' }, words.setKeep) : null;
      if (keep)
        keep.onclick = () => {
          changed(undefined);
          closed();
        };
      fill(element, address?.box ?? h('span', { class: 'field set-input' }, input), keep);
      if (focus) input.focus();
    };
    // Typed already (back on this page), needed and not there yet (no token, a cache in memory where a server's
    // address is asked for), or typed before a reload and to be typed again: the field itself.
    if (change.draft.has(setting.name) && change.draft.get(setting.name) !== null) opened(false);
    else if (!holdsValue(setting) && change.chosen?.required.includes(setting.name)) opened(false);
    else if (change.retype.has(setting.name)) opened(false);
    else closed();
    return {
      element,
      labelled: true,
      inline: false,
      reset: () => closed(),
      ...(portal ? { portal } : {}),
    };
  };

  // The reverse proxies in front of jukecord: how many, or their addresses (every one only where it is set so
  // already), with one field for the number or the addresses.
  const proxyControl = (
    change: Run,
    setting: HostSetting,
    id: string,
    changed: (value: string | null | undefined) => void,
  ): Control => {
    const words = t();
    const current = (draftText(setting, change.draft) ?? '1').trim();
    type Kind = 'count' | 'addresses' | 'all';
    const kindOf = (text: string): Kind =>
      /^true$/i.test(text) ? 'all' : /^\d+$/.test(text) || /^(false)?$/i.test(text) ? 'count' : 'addresses';
    const start = kindOf(current);
    let kind: Kind = start;
    const kinds: Kind[] = ['count', 'addresses', ...(start === 'all' ? (['all'] as const) : [])];
    const names: Record<Kind, string> = {
      count: words.proxyCount,
      addresses: words.proxyAddresses,
      all: words.proxyAll,
    };
    const typedAt = (at: Kind) =>
      at === start && at !== 'all' && !/^(false)?$/i.test(current) ? current : at === 'count' ? '1' : '';
    const input = h('input', { type: 'text', id, autocomplete: 'off', spellcheck: 'false', value: typedAt(start) });
    const fieldBox = h('span', { class: 'field set-input' }, input);
    const row = h('div', { class: 'seg set-seg', role: 'group', 'aria-labelledby': `${id}-name` });
    const show = () => {
      for (const button of row.children)
        button.setAttribute('aria-pressed', String((button as HTMLElement).dataset.word === kind));
      fieldBox.hidden = kind === 'all';
      input.inputMode = kind === 'count' ? 'numeric' : 'text';
      input.placeholder = kind === 'count' ? '1' : '10.0.0.0/8, 172.16.0.0/12';
      input.setAttribute('aria-label', kind === 'count' ? words.proxyCountLabel : words.proxyAddressesLabel);
    };
    const tell = () => {
      const typed = input.value.trim();
      changed(kind === 'all' ? 'true' : kind === 'count' ? typed || '1' : typed || undefined);
    };
    for (const each of kinds) {
      const button = h('button', { type: 'button', dataset: { word: each } }, names[each]);
      button.onclick = () => {
        if (each !== kind) input.value = typedAt(each);
        kind = each;
        show();
        tell();
        if (!fieldBox.hidden) input.focus();
      };
      row.append(button);
    }
    input.oninput = tell;
    show();
    return {
      element: h('div', { class: 'set-proxy' }, row, fieldBox),
      labelled: false,
      inline: false,
      // The value given (null: the default, no proxy in front, said by an empty count), not the one it opened with.
      reset: (value) => {
        const text = (value ?? setting.default ?? 'false').trim();
        kind = kindOf(text);
        input.value = kind === 'all' || /^(false)?$/i.test(text) ? '' : text;
        show();
      },
    };
  };

  // ---- the check ----

  // The check: the rules every value changed is held to, what must hold a value, and the real test of the area (an
  // address of the cache, a way of logging in, the bot's token at Discord), which run by themselves; under them, what
  // will happen. Save is the main key while nothing fails that the start would refuse; a failed check never stands
  // beside a key that would close the sheet as if it were done.
  const checkPage = (box: AreaSheet, change: Run): void => {
    const words = t();
    const lang = state.lang;
    const shown = view;
    if (!shown) return;
    const settings = shown.settings;
    const verdict = h('p', { class: 'set-verdict', 'aria-live': 'polite' });
    const list = h('ul', { class: 'set-checks', 'aria-label': words.flowChecks });
    const testBox = h('div', { class: 'set-test' });
    const happens = h('div', { class: 'set-happens' });
    const save = footKey(words.save, true, 'save');
    save.onclick = () => void saveChange(box, change, save, refuse);
    // The rules and what must be there, at once.
    // (The bot's token has checks of its own below: its rule's "a new value" would say it twice.)
    const rules: Check[] = ruleChecks(settings, change.draft, words, lang, named).filter(
      (check) => !(check.setting === 'JUKECORD_DISCORD_TOKEN' && check.status === 'ok'),
    );
    // What the choice needs to hold a value (none of a way being turned off: settings-model.ts requiredChecks).
    const required = requiredChecks(change.chosen, change.draft, words, lang, named);
    rules.push(...required);
    // The bot's token typed: one not written as a bot's token is said here, and nothing goes to Discord; one that is,
    // Discord itself says whether it takes it (the test below), not its shape alone.
    const token = change.draft.get('JUKECORD_DISCORD_TOKEN');
    const typedToken = change.area === 'discord' && typeof token === 'string' ? token : null;
    if (typedToken !== null && !botIdOf(typedToken))
      rules.push({
        name: words.factToken,
        status: 'fail',
        detail: words.botNotShape,
        setting: 'JUKECORD_DISCORD_TOKEN',
      });
    const botToken = typedToken !== null && botIdOf(typedToken) ? typedToken : null;
    let tested: Check[] = [];
    let testing = false;
    // The main key shown in the foot (Save, Done, or the key that mends a refusal), put there again only when it is
    // another key: a key drawn anew under the pointer could lose the press.
    let mainKey: HTMLButtonElement | null = null;
    let mendKey: HTMLButtonElement | null = null;
    const back = backKey(box, change);
    const draw = () => {
      const refused = change.refusal ?? null;
      const all = [
        ...rules,
        ...(refused ? [{ name: refused.name ?? words.save, status: 'fail' as const, detail: refused.text }] : []),
        ...tested,
      ];
      // What keeps Save off: a rule the start would refuse, the save's own refusal, and a token Discord did not take
      // (a test that could not reach Discord says so, and leaves the save to the host).
      const failed =
        rules.some((check) => check.status === 'fail') ||
        refused !== null ||
        tested.some((check) => check.name === 'bot' && check.status === 'fail');
      // The step bar again, the steps whose values a check refused marked so: the done check stood beside a failed
      // check of the token's own step. A failure names its setting's page; a test of the way as a whole (its
      // connection, its application) names none, and is each of its pages'.
      const steps = stepsOf(change);
      const failedSteps = new Set<number>();
      for (const check of [...rules, ...tested]) {
        if (check.status !== 'fail') continue;
        const at = check.setting ? pageOf(change, check.setting) : -1;
        if (at >= 0) failedSteps.add(at);
        else if (!check.setting)
          for (const [index, step] of steps.entries()) if (step.kind === 'fields') failedSteps.add(index);
      }
      box.head(AREA_ICON[change.area], areaTitle(shown, change.area, lang), stepNames(change), change.at, failedSteps);
      const anyFailed = all.some((check) => check.status === 'fail');
      verdict.className = `set-verdict ${anyFailed ? 'tone-bad' : testing ? '' : 'tone-play'}`.trim();
      fill(
        verdict,
        icon(testing ? 'loader-circle' : anyFailed ? 'circle-alert' : 'circle-check', testing ? 'spin' : ''),
        h(
          'b',
          null,
          testing
            ? words.setTesting
            : anyFailed
              ? words.setChecksFailed(all.filter((check) => check.status === 'fail').length)
              : all.length === 0
                ? words.flowNothing
                : words.setChecksOk,
        ),
      );
      fill(list, ...all.map((check) => checkLine(box, change, check)));
      list.hidden = all.length === 0;
      // What will happen: each change in words, and when it applies; while a refusal's key mends the change, the
      // changes as that key leaves them (every one of a set that goes back together, as its key says).
      const lines = changeLines(settings, refused?.mend?.draft ?? change.draft, words, lang, named);
      fill(
        happens,
        lines.length > 0 ? h('h3', { class: 'set-subtitle' }, words.flowHappens) : null,
        lines.length > 0 ? happenList(lines) : null,
        change.authority.trim()
          ? h('p', { class: 'set-note' }, icon('shield-check'), h('span', null, words.caHappens))
          : null,
      );
      const nothing = lines.length === 0 && !change.authority.trim();
      let main: HTMLButtonElement = save;
      if (refused?.mend) {
        // A refusal with its mend (the whole set put back together): that key is the main one until it is used.
        const mend = refused.mend;
        if (mendKey?.dataset.key !== mend.key) {
          mendKey = footKey(mend.words, true, mend.key);
          mendKey.onclick = () => {
            change.refusal = null;
            mend.run();
          };
        }
        main = mendKey;
      } else if (nothing && !anyFailed && change.area === 'discord' && change.chosen?.id === 'bot') {
        // The bot as it is: on to adding it to a server and to what waits for a restart. The key closed here, and once
        // the token was saved the two steps after it could not be reached any more.
        fill(save, words.wizardNext);
        save.onclick = () => {
          change.at += 1;
          showStep(box, change);
        };
        save.disabled = false;
      } else if (nothing && !anyFailed) {
        // Nothing changed and nothing failed: the key closes.
        fill(save, words.done);
        save.onclick = () => void box.close();
        save.disabled = false;
      } else {
        // Something to save, or a check failed: Save, off while a rule fails that the start would refuse (and with
        // nothing to save at all; never a Done beside a failed check, which closed the sheet as if the job were done).
        fill(save, nothing ? words.save : words.setSaveCount(lines.length || 1));
        save.onclick = () => void saveChange(box, change, save, refuse);
        save.disabled = failed || testing || nothing;
      }
      if (main !== mainKey) {
        mainKey = main;
        box.keys(back, main);
      }
    };
    // A save refused where no field holds what it says: a failed check here, its mend the main key (see Refusal).
    const refuse = (refusal: Refusal): void => {
      change.refusal = refusal;
      draw();
      // The keyboard on the mend where there is one, else on Back (Save is off now: a key turned off drops it).
      (mainKey && !mainKey.disabled ? mainKey : back).focus({ preventScroll: true });
    };
    // The real test of the area, with what is typed (and an authority given to it); none of a way being turned off,
    // which there is nothing left to test of, and none while what it needs is empty (its "not set" said the missing
    // value a second time).
    const test = turnsOff(change.chosen, change.draft, named) ? null : (change.chosen?.test ?? null);
    const runTest = async () => {
      if ((!test && !botToken) || required.length > 0) return;
      testing = true;
      tested = [];
      draw();
      try {
        tested = botToken
          ? botChecks(change, await api['settings-test-bot'](botToken))
          : test
            ? await testOf(change, test)
            : [];
      } catch (error) {
        tested = [{ name: words.flowChecks, status: 'fail', detail: messageOf(error) }];
      }
      testing = false;
      draw();
      drawTestTools();
    };
    // Under a test: the directory's name to look up, and the authority a finding asks for, each with Check again.
    const drawTestTools = () => {
      const tools: Node[] = [];
      if (test === 'directory') {
        const name = h('input', {
          type: 'text',
          id: 'set-lookup',
          autocomplete: 'off',
          spellcheck: 'false',
          value: change.lookup,
        });
        name.oninput = () => {
          change.lookup = name.value.trim();
          // Kept with the change for a reload (the check looks it up again then).
          keepChange(change);
        };
        const again = footKey(words.flowCheckAgain);
        again.onclick = () => void runTest();
        // Enter here looks the name up again (it is no save: the sheet's own Enter is kept from it).
        name.onkeydown = (press) => {
          if (press.key !== 'Enter' || composing(press)) return;
          press.preventDefault();
          press.stopPropagation();
          again.click();
        };
        tools.push(
          h(
            'div',
            { class: 'set-field' },
            h('label', { class: 'set-field-name', for: 'set-lookup' }, words.setTestName),
            h('div', { class: 'set-inline' }, h('span', { class: 'field set-input' }, name), again),
          ),
        );
      }
      if (tested.some((check) => UNTRUSTED.test(check.detail)) || change.authority.trim())
        tools.push(trustPlace(change, () => void runTest()));
      fill(testBox, ...tools);
    };
    box.show(h('h3', { class: 'set-subtitle' }, words.flowChecks), verdict, list, testBox, happens);
    draw();
    drawTestTools();
    void runTest();
    (mainKey ?? save).focus({ preventScroll: true });
  };

  // The bot's token as Discord answered for it: its checks (taken, refused, or Discord not reached), and the bot it is,
  // whose ID the invitation's link takes from now on (read from Discord, not from the token).
  const botChecks = (change: Run, found: BotTest): Check[] => {
    if (found.bot) change.botId = found.bot.id;
    return found.checks.map((check) => ({
      name: check.name,
      status: check.status,
      detail: check.detail,
      // A token Discord refuses is the token field's to change.
      ...(check.name === 'bot' && check.status === 'fail' ? { setting: 'JUKECORD_DISCORD_TOKEN' } : {}),
    }));
  };

  // A check's line: its mark by how it went, its name, what it found; a failure at a field, a key back to that field.
  const checkLine = (box: AreaSheet, change: Run, check: Check): HTMLElement => {
    const words = t();
    const at = check.setting;
    // The page that holds the setting a failure is about.
    const page = at ? pageOf(change, at) : -1;
    const fix =
      check.status === 'fail' && page >= 0
        ? h('button', { class: 'key sm set-fix', type: 'button' }, words.setChange)
        : null;
    if (fix && at)
      fix.onclick = () => {
        change.problems.set(at, check.detail);
        change.at = page;
        showStep(box, change);
      };
    return h(
      'li',
      { class: check.status === 'fail' ? 'tone-bad' : check.status === 'warn' ? 'tone-pause' : 'tone-play' },
      icon(check.status === 'ok' ? 'circle-check' : 'circle-alert', 'set-check-mark'),
      h(
        'span',
        null,
        h('b', { class: 'set-check-name' }, words.checkNames[check.name] ?? check.name),
        ' ',
        held(wholeEnd(labelled(foundText(check.detail)))),
        // The key back to its field, under the words (style.css .set-fix).
        fix,
      ),
    );
  };

  // What will happen: each change, what it was and becomes, and when it applies (after a restart in the pause tone).
  const happenList = (lines: ReturnType<typeof changeLines>): HTMLElement => {
    const words = t();
    return h(
      'ul',
      { class: 'set-changes' },
      ...lines.map((line) =>
        h(
          'li',
          { dataset: { name: line.name } },
          h(
            'span',
            { class: 'set-change-text' },
            h('b', null, line.label),
            h('span', { class: 'set-change-to' }, `${line.from} → ${line.to}`),
          ),
          h(
            'span',
            { class: `set-when ${line.when === 'restart' ? 'tone-pause' : 'tone-play'}` },
            line.when === 'restart' ? words.setSaveLater : words.setSaveNow,
          ),
        ),
      ),
    );
  };

  // The place a check offers when a certificate's authority is not trusted: its certificate pasted or read from a
  // file, which the next check trusts and the save keeps with the change.
  const trustPlace = (change: Run, again: () => void): HTMLElement => {
    const words = t();
    const paste = h('textarea', {
      class: 'paste',
      rows: '5',
      id: 'set-trust',
      spellcheck: 'false',
      placeholder: words.caPlaceholder,
    });
    paste.value = change.authority;
    paste.oninput = () => {
      change.authority = paste.value;
      // Kept with the change for a reload (never with a private key in it: settings-draft.ts).
      keepChange(change);
    };
    const picker = h('input', { type: 'file', accept: '.pem,.crt,.cer,.txt', hidden: true });
    const choose = h('button', { class: 'key', type: 'button' }, icon('folder-open'), words.chooseFile);
    choose.onclick = () => picker.click();
    picker.onchange = async () => {
      const file = picker.files?.[0];
      if (!file || file.size > 1024 * 1024) return;
      paste.value = await file.text();
      change.authority = paste.value;
      keepChange(change);
    };
    const check = h('button', { class: 'key', type: 'button' }, words.flowCheckAgain);
    check.onclick = again;
    return h(
      'div',
      { class: 'set-field set-trust' },
      h('label', { class: 'set-field-name', for: 'set-trust' }, words.caTrustLabel),
      paste,
      h('div', { class: 'set-inline end' }, choose, check),
      picker,
    );
  };

  // The real test of an area with what is typed: the shared cache's address, or a way of logging in.
  const testOf = async (change: Run, test: NonNullable<Choice['test']>): Promise<Check[]> => {
    const ca = change.authority.trim() || undefined;
    if (test === 'cache') {
      const typed = change.draft.get('JUKECORD_CACHE_URL');
      const address = typeof typed === 'string' ? typed : null;
      if (!address) return [];
      return [serverCheck(await api['settings-test-cache'](address, ca))];
    }
    // A way of logging in: its part's values as typed (saved or not), and the ones its return address is made of.
    const values: Record<string, string> = {};
    for (const setting of view?.settings ?? []) {
      if (setting.part !== test && !(LOGIN_VALUES[test] ?? []).includes(setting.name)) continue;
      const edit = change.draft.get(setting.name);
      if (edit !== undefined) values[setting.name] = edit ?? '';
    }
    const result = await (LOGIN_TESTS[test] ?? LOGIN_TESTS.sso)?.(values, change.lookup, ca);
    return (result?.checks ?? []).map((check) => ({ name: check.name, status: check.status, detail: check.detail }));
  };

  // A server's test as a check's line: what answered and how fast, or why it cannot be used.
  const serverCheck = (result: ServerTest): Check => {
    const words = t();
    return result.ok
      ? {
          name: words.setTestAnother,
          status: 'ok',
          detail:
            result.where === 'memory'
              ? words.setTestedMemory
              : words.setTestedServer(result.server ?? result.where, result.roundTripMs ?? 0),
        }
      : { name: words.setTestAnother, status: 'fail', detail: result.problem ?? '' };
  };

  // A field of the details that tries an address of the cache or the bus, which is never saved.
  const tryAddress = (setting: HostSetting): HTMLElement => {
    const words = t();
    // The bus's own test for the bus, the cache's for the cache.
    const test = (address: string) =>
      setting.name === 'JUKECORD_BUS_URL' ? api['settings-test-bus'](address) : api['settings-test-cache'](address);
    const key = h('button', { class: 'key sm set-try', type: 'button' }, words.setTestAnother);
    const holder = h('span', { class: 'set-try-box' }, key);
    key.onclick = (event) => {
      event.stopPropagation();
      const input = h('input', {
        type: 'text',
        autocomplete: 'off',
        spellcheck: 'false',
        placeholder: setting.default && setting.default !== 'memory' ? setting.default : 'redis://valkey:6379',
        'aria-label': `${setting.label[state.lang]}: ${words.setTestAnother}`,
      });
      const go = h('button', { class: 'key', type: 'button' }, words.setTest);
      const found = h('span', { class: 'set-origin', 'aria-live': 'polite' });
      go.onclick = async () => {
        const address = input.value.trim();
        if (!address) return;
        go.disabled = true;
        try {
          const check = serverCheck(await test(address));
          found.className = `set-origin ${check.status === 'ok' ? 'tone-play' : 'tone-bad'}`;
          fill(
            found,
            icon(check.status === 'ok' ? 'circle-check' : 'circle-alert'),
            h('span', null, held(wholeEnd(labelled(foundText(check.detail))))),
          );
        } catch (error) {
          found.className = 'set-origin tone-bad';
          fill(found, icon('circle-alert'), h('span', null, held(wholeEnd(messageOf(error)))));
        } finally {
          go.disabled = false;
        }
      };
      // Enter tries the address (the sheet's own Enter, which would start a change, is kept from it).
      input.onkeydown = (press) => {
        if (press.key !== 'Enter' || composing(press)) return;
        press.preventDefault();
        press.stopPropagation();
        go.click();
      };
      fill(holder, h('span', { class: 'set-inline' }, h('span', { class: 'field set-input' }, input), go), found);
      input.focus();
    };
    return holder;
  };

  // ---- the save ----

  // Saves a change: all of it or none, the authority given to its test first. Saved, the end's page; refused, each
  // problem at its field, on the page that holds it, and one no field holds as a failed check of the check's page
  // (`refuse`), with its mend where there is one: said above "Every check passed" and a Save that would only be
  // refused again, it read as the opposite.
  const saveChange = async (
    box: AreaSheet,
    change: Run,
    key: HTMLButtonElement,
    refuse: (refusal: Refusal) => void,
  ): Promise<void> => {
    const words = t();
    const shown = view;
    if (!shown) return;
    const settings = shown.settings.filter((setting) => change.draft.has(setting.name));
    const values = Object.fromEntries(
      settings.map((setting) => [setting.name, change.draft.get(setting.name) ?? null]),
    );
    const revisions = Object.fromEntries(settings.map((setting) => [setting.name, setting.revision]));
    key.disabled = true;
    fill(key, icon('loader-circle', 'spin'), words.setSaving);
    try {
      // The authority the test was given, kept first: the settings that need it are refused without it.
      if (change.authority.trim()) {
        const answer = await api['settings-authorities-import'](change.authority);
        view = answer.view;
        change.authority = '';
      }
      const answer =
        settings.length > 0
          ? await api['host-settings-change'](values, revisions)
          : { changed: [], view: view ?? shown };
      view = answer.view;
      change.saved = answer;
      // What was saved, in the words the summary said it, and the bot a token typed names.
      change.lines = changeLines(shown.settings, change.draft, words, state.lang, named);
      const token = change.draft.get('JUKECORD_DISCORD_TOKEN');
      change.botId = typeof token === 'string' ? botIdOf(token) : null;
      change.draft.clear();
      draw();
      change.at = stepsOf(change).findIndex((step) => step.kind === 'invite' || step.kind === 'finish');
      showStep(box, change);
    } catch (error) {
      key.disabled = false;
      if (error instanceof ApiError && error.code === 'conflict' && staleConflict(error.message)) {
        // Changed meanwhile elsewhere: the page reads it again, and the change starts again from it.
        await load();
        // What is typed now stands over the settings just read: the page is drawn again from them (it said "the new
        // values" over a line that still went from the old one), and kept with their revisions for a reload.
        change.problems.clear();
        showStep(box, change);
        sayInSheet(box, words.setChangedElsewhere);
        return;
      }
      if (error instanceof ApiError && error.code === 'conflict') {
        // Any other conflict is said in jukecord's own words (in the page's language, settings by their labels): a
        // setting the environment sets now was told as someone else's change, and its reason never said.
        refuse({ text: labelled(messageOf(error)) });
        return;
      }
      // Settings that go back to their defaults together or not at all (an identity provider's address and its
      // client: one put back alone leaves the other refused at the start): said once on this page, with the key that
      // puts the whole set back in this change.
      const together =
        error instanceof ApiError
          ? error.problems.find((found) => TOGETHER.test(found.message) && found.names.length > 1)
          : undefined;
      if (together) {
        offerTogether(box, change, together.names, refuse);
        return;
      }
      if (error instanceof ApiError && error.problems.length > 0) {
        // Each problem at its setting, on the first page of fields that holds one.
        change.problems.clear();
        const here = new Set(settings.map((setting) => setting.name));
        const elsewhere: string[] = [];
        for (const found of error.problems) {
          const at = found.names.filter((name) => here.has(name));
          for (const name of at) change.problems.set(name, problemText(name, found.message, true));
          if (at.length === 0) elsewhere.push(labelled(translate(found.message, state.lang)));
        }
        const steps = stepsOf(change);
        const page = steps.findIndex(
          (step) =>
            step.kind === 'fields' &&
            [...step.page.fields, ...step.page.more].some((name) => change.problems.has(name)),
        );
        if (page >= 0) {
          change.at = page;
          showStep(box, change);
          if (elsewhere.length > 0) sayInSheet(box, elsewhere.join(' '));
          return;
        }
        refuse({ text: [...change.problems.values(), ...elsewhere].join(' ') });
        return;
      }
      // jukecord's own refusal of another kind is a failed check too; no answer, or one that says "not now" (busy, a
      // proxy's page while it restarts), is said at the top with Save to press again.
      if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429) {
        refuse({ text: labelled(messageOf(error)) });
        return;
      }
      fill(key, words.save);
      sayInSheet(box, messageOf(error));
    }
  };

  // A problem said at the top of the sheet's page (a toast would stand over the sheet on a phone), with the key that
  // mends it where there is one.
  const sayInSheet = (box: AreaSheet, text: string, mend: HTMLElement | null = null): void => {
    box.page.querySelector('.set-sheet-error')?.remove();
    box.page.prepend(
      h(
        'div',
        { class: 'set-sheet-error', role: 'alert' },
        h('p', { class: 'set-problem' }, icon('circle-alert'), h('span', null, held(wholeEnd(text)))),
        mend,
      ),
    );
    box.page.scrollTop = 0;
  };

  // Settings the save puts back only together: the set named, as a failed check, and the key that puts every one of
  // it back in this change (those of them saved here) as the page's main key until it is used: the check runs again
  // over all of them.
  const offerTogether = (
    box: AreaSheet,
    change: Run,
    names: readonly string[],
    refuse: (refusal: Refusal) => void,
  ): void => {
    const words = t();
    const settings = names.map((name) => named(name)).filter((setting): setting is HostSetting => Boolean(setting));
    // The change as the key leaves it: every one of the set back to its default, as its run below puts them.
    const after = new Map(change.draft);
    for (const setting of settings) setDraft(after, setting, null);
    // Its check named after the set (its part, "SSO (OIDC)"), not after the save that found it.
    const name = view ? setNameOf(view, names, state.lang) : null;
    refuse({
      text: words.togetherSaid(settings.map((setting) => setting.label[state.lang]).join(', ')),
      ...(name ? { name } : {}),
      mend: {
        words: words.togetherKey(settings.length),
        key: 'reset-together',
        draft: after,
        run: () => {
          for (const setting of settings) setDraft(change.draft, setting, null);
          change.problems.clear();
          change.at = Math.max(
            0,
            stepsOf(change).findIndex((step) => step.kind === 'check'),
          );
          showStep(box, change);
        },
      },
    });
  };

  // The bot's invitation: the link that adds it to a server (its ID read from its token), and what Discord asks.
  const invitePage = (box: AreaSheet, change: Run): void => {
    const words = t();
    const typed = change.saved !== null;
    // The bot's ID: read from the token typed, else from the one saved (by jukecord: a saved secret never comes back),
    // else the bot jukecord is connected as.
    const id = change.botId ?? view?.discordBot ?? state.me?.bot?.id ?? null;
    const link = id
      ? h(
          'a',
          { class: 'key primary set-invite', href: inviteAddress(id), target: '_blank', rel: 'noopener noreferrer' },
          icon('external-link'),
          words.inviteKey,
        )
      : null;
    box.show(
      typed ? savedNote() : null,
      h('h3', { class: 'set-question' }, words.inviteTitle),
      h('p', { class: 'set-note' }, words.inviteText),
      link ? h('div', { class: 'set-invite-row' }, link) : null,
    );
    const next = nextKey(box, change);
    // Opening Discord is what this page is for: its key is the main one until it was pressed, then Next is.
    if (link) {
      next.classList.remove('primary');
      link.onclick = () => {
        link.classList.remove('primary');
        next.classList.add('primary');
      };
    }
    box.keys(null, next);
    (link ?? next).focus({ preventScroll: true });
  };

  // "Saved", at the top of the page after a save.
  const savedNote = (): HTMLElement =>
    h('p', { class: 'set-verdict tone-play' }, icon('circle-check'), h('b', null, t().flowSaved));

  // The end: what was saved and when each applies; what waits for a restart, with the restart itself, which the
  // sheet follows until jukecord answers again (and, for the bot, until it is connected to Discord).
  const finishPage = (box: AreaSheet, change: Run): void => {
    const words = t();
    const shown = view;
    if (!shown) return;
    const saved = change.saved;
    // What waits for a restart: a change that applies after one, and which jukecord says waits (one that leaves the
    // value in use as it was, a value saved under the environment's taken away, waits for nothing).
    const later = (saved?.changed ?? []).filter(
      (each) => each.applies === 'restart' && shown.restart.pending.includes(each.name),
    ).length;
    const waiting = shown.restart.pending.length > 0;
    const progress = h('div', { class: 'set-progress', 'aria-live': 'polite' });
    const done = footKey(words.done, true, 'done');
    done.onclick = () => box.close();
    const content: (Node | null)[] = [];
    // What was saved, each change as the summary said it, and when it applies (said already on the bot's invitation,
    // when this change had one).
    const invited = stepsOf(change).some((step) => step.kind === 'invite');
    if (saved && !invited) {
      content.push(savedNote());
      if (change.lines.length > 0) content.push(happenList(change.lines));
    }
    // A restart that changes wait for: what it does, and its key (or why nothing here restarts jukecord).
    if (later > 0 || (change.area === 'discord' && waiting)) {
      const who = words.supervisors[shown.restart.supervisor] ?? shown.restart.supervisor;
      // What waits, in the pause colour of a change waiting, as the page's line under its title says it, and what the
      // restart does: both give their place to the restart's progress and its result once it is asked for.
      const waitingLine = h(
        'p',
        { class: 'set-verdict tone-pause' },
        icon('rotate-ccw'),
        h('b', null, words.setWaiting(shown.restart.pending.length || later)),
      );
      const waitingNote = h(
        'p',
        { class: 'set-note' },
        shown.restart.refusal
          ? h('span', null, held(wholeEnd(sayError(shown.restart.refusal, state.lang))))
          : words.setRestartText(who),
      );
      content.push(waitingLine, waitingNote, progress);
      if (shown.restart.refusal === null) {
        const now = footKey(words.restartNow, true, 'restart-now');
        const notNow = footKey(words.restartLater);
        notNow.onclick = () => box.close();
        now.onclick = () =>
          void restartInSheet(
            box,
            change,
            { progress, waiting: [waitingLine, waitingNote], finished: () => stepDone(box, change) },
            now,
            notNow,
            done,
          );
        box.show(...content);
        box.keys(notNow, now);
        now.focus({ preventScroll: true });
        return;
      }
    }
    // The bot's steps gone through with nothing to save and nothing waiting: how it stands, or the page was empty.
    if (content.length === 0 && change.area === 'discord') content.push(botLine(state.status));
    box.show(...content);
    box.keys(null, done);
    done.focus({ preventScroll: true });
  };

  // Whether the bot is connected to Discord, as a line; not, why where jukecord knows (the token refused, Discord out of
  // reach), where the line sent the host to the log for it.
  const botLine = (status: Status | null): HTMLElement => {
    const words = t();
    const why = status?.discordTrouble ? troubleSentence(status.discordTrouble, words) : words.botNotYet;
    return h(
      'p',
      { class: `set-verdict ${status?.discord ? 'tone-play' : 'tone-bad'}` },
      icon(status?.discord ? 'circle-check' : 'circle-alert'),
      h('b', null, status?.discord ? words.botConnected : held(wholeEnd(why))),
    );
  };

  // The restart from the sheet: its progress, then whether jukecord answers again, and for the bot whether it is
  // connected to Discord. The lines that said a change waits for it go once it is asked for (left, "A change waits for
  // a restart" stood over "The bot is connected to Discord"), and its step is marked done once it all went well.
  const restartInSheet = async (
    box: AreaSheet,
    change: Run,
    lines: {
      readonly progress: HTMLElement;
      readonly waiting: readonly HTMLElement[];
      /** Marks the change's last step done in the head (its steps are the flow's own). */
      readonly finished?: () => void;
    },
    now: HTMLButtonElement,
    notNow: HTMLButtonElement,
    done: HTMLButtonElement,
  ): Promise<void> => {
    const words = t();
    const progress = lines.progress;
    const line = (name: IconName, text: string, tone = '', spin = false) =>
      fill(
        progress,
        h(
          'p',
          { class: `set-verdict ${tone}`.trim() },
          icon(name, spin ? 'spin' : ''),
          h('b', null, held(wholeEnd(text))),
        ),
      );
    now.disabled = true;
    notNow.hidden = true;
    const asked = Date.now();
    try {
      await api.restart();
    } catch (error) {
      now.disabled = false;
      notNow.hidden = false;
      line('circle-alert', messageOf(error), 'tone-bad');
      return;
    }
    restarting = true;
    drawStrip();
    // Asked for: what waited is under way now, said by the progress alone.
    for (const waiting of lines.waiting) waiting.remove();
    line('loader-circle', words.setRestarting, '', true);
    const back = await waitForRestart(asked, () => box.isOpen() || page.isConnected);
    restarting = false;
    if (!page.isConnected) return;
    await load();
    if (!back) {
      line('circle-alert', words.setStillDown, 'tone-bad');
    } else if (change.area === 'discord') {
      // The bot connects a moment after the start: its status asked again for a while.
      line('loader-circle', words.botConnecting, '', true);
      let connected = false;
      let trouble: Status['discordTrouble'] = null;
      // Until it is connected, or jukecord says why it is not (a login that failed is tried again by itself).
      for (let tries = 0; tries < 15 && box.isOpen() && !connected && !trouble; tries += 1) {
        try {
          const status = await api.status();
          connected = status.discord;
          trouble = status.discordTrouble ?? null;
          update({ status });
        } catch {
          // Not answering for a moment: asked again.
        }
        if (!connected && !trouble) await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if (connected) {
        line('circle-check', words.botConnected, 'tone-play');
        lines.finished?.();
      } else {
        line('circle-alert', trouble ? troubleSentence(trouble, words) : words.botNotYet, 'tone-bad');
        // The log only where jukecord has not said why.
        if (!trouble)
          progress.append(h('a', { class: 'set-link', href: '/logs', 'data-route': 'logs' }, words.openLog));
      }
    } else {
      line('circle-check', words.setRestarted, 'tone-play');
      lines.finished?.();
    }
    box.keys(null, done);
    done.focus({ preventScroll: true });
  };

  // The change's last step marked done in the step bar, as the steps before it are (the restart went well).
  const stepDone = (box: AreaSheet, change: Run): void => {
    const shown = view;
    if (!shown) return;
    const names = stepNames(change);
    box.head(AREA_ICON[change.area], areaTitle(shown, change.area, state.lang), names, names.length);
  };

  // ---- the authorities ----

  // The authorities' change: what to do with the saved ones (where there are some), the certificates pasted or read
  // from a file, their check (how many, no private key, not too large) with what will happen, and the save. `resumed`:
  // what this tab kept of it before a reload, which it starts from (where it stood, the certificates back).
  const authoritiesFlow = (
    box: AreaSheet,
    shown: HostSettingsView,
    from: 'tile' | 'details',
    resumed: KeptAuthorities | null = null,
  ): void => {
    const words = t();
    const saved = shown.authorities.source === 'saved';
    let mode: 'replace' | 'remove' = resumed?.mode ?? 'replace';
    let pem = resumed?.pem ?? '';
    let refused: string | null = null;
    let answer: SettingsChanged | null = null;
    const steps = () => [
      ...(saved ? [words.stepWhat] : []),
      ...(mode === 'replace' ? [words.stepCertificates] : []),
      words.stepCheck,
      words.stepSave,
    ];
    // Where a change kept before a reload stood, no further than its check (a draft never stands past the save).
    let at = resumed ? Math.min(resumed.at, steps().indexOf(words.stepCheck)) : 0;
    box.changes = () => (mode === 'remove' && at > 0 && !answer ? 1 : pem.trim() !== '' && !answer ? 1 : 0);
    // What it holds, kept for a reload as it moves (nothing once saved, nor a private key ever: settings-draft.ts).
    const keep = () =>
      keepDraft(
        sessionDraftStorage(),
        answer ? null : keptAuthorities({ from, mode, at, pem }, shown.authorities.revision),
      );
    const head = () => box.head(AREA_ICON.authorities, areaTitle(shown, 'authorities', state.lang), steps(), at);
    const back = () => {
      const key = footKey(at === 0 && from === 'tile' ? words.cancel : words.wizardBack);
      key.onclick = () => {
        if (at > 0) {
          at -= 1;
          show();
        } else if (from === 'details')
          // Back to the details asks first, as every change does, when certificates are pasted (they were dropped
          // without a word).
          void (async () => {
            if (box.changes() > 0 && !(await box.confirm())) return;
            showDetails(box, 'authorities');
          })();
        else void box.leave();
      };
      return key;
    };
    const pageOf = () => steps()[at];
    const show = () => {
      head();
      // Each step drawn kept where it stands.
      keep();
      const name = pageOf();
      if (name === words.stepWhat) {
        const next = footKey(words.wizardNext, true, 'next');
        next.onclick = () => {
          at += 1;
          show();
        };
        const cards = h('div', { class: 'set-choices', role: 'radiogroup', 'aria-label': words.askCa });
        for (const [id, title, hint] of [
          ['replace', words.chooseCaReplace, words.chooseCaReplaceHint],
          ['remove', words.chooseCaRemove, words.chooseCaRemoveHint],
        ] as const) {
          const card = h(
            'button',
            {
              class: 'set-choice',
              type: 'button',
              role: 'radio',
              'aria-checked': String(mode === id),
              dataset: { choice: id },
            },
            h(
              'span',
              { class: 'set-choice-text' },
              h('span', { class: 'set-choice-name' }, title),
              h('span', { class: 'set-choice-hint' }, hint),
            ),
            h('span', { class: 'set-choice-check', 'aria-hidden': 'true' }, icon('check', 'set-check-icon')),
          );
          card.onclick = () => {
            mode = id;
            for (const other of cards.children) other.setAttribute('aria-checked', String(other === card));
            head();
            keep();
          };
          cards.append(card);
        }
        box.show(h('h3', { class: 'set-question' }, words.askCa), cards);
        box.keys(back(), next);
        cards.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
      } else if (name === words.stepCertificates) {
        const paste = h('textarea', {
          class: 'paste',
          rows: '8',
          id: 'ca-paste',
          spellcheck: 'false',
          placeholder: words.caPlaceholder,
        });
        paste.value = pem;
        const problemLine = h(
          'p',
          { class: 'set-problem', hidden: refused === null },
          icon('circle-alert'),
          h('span', null, held(wholeEnd(refused ?? ''))),
        );
        paste.oninput = () => {
          pem = paste.value;
          refused = null;
          problemLine.hidden = true;
          // Kept for a reload as it is pasted.
          keep();
        };
        const picker = h('input', { type: 'file', accept: '.pem,.crt,.cer,.txt', hidden: true });
        const choose = h('button', { class: 'key', type: 'button' }, icon('folder-open'), words.chooseFile);
        choose.onclick = () => picker.click();
        picker.onchange = async () => {
          const file = picker.files?.[0];
          if (!file) return;
          if (file.size > 1024 * 1024) {
            refused = words.fileTooLarge;
            problemLine.hidden = false;
            fill(problemLine, icon('circle-alert'), h('span', null, refused));
            return;
          }
          paste.value = await file.text();
          pem = paste.value;
          keep();
        };
        const next = footKey(words.wizardNext, true, 'next');
        next.onclick = () => {
          if (!pem.trim()) {
            paste.focus();
            return;
          }
          at += 1;
          show();
        };
        box.show(
          h(
            'div',
            { class: `set-field ${refused ? '' : ''}`.trim(), ...(refused ? { 'data-problem': '' } : {}) },
            h('label', { class: 'set-field-name', for: 'ca-paste' }, words.caPasteHere),
            paste,
            h('div', { class: 'set-inline end' }, choose),
            problemLine,
            picker,
          ),
        );
        box.keys(back(), next);
        paste.focus({ preventScroll: true });
      } else if (name === words.stepCheck) {
        const checks: Check[] =
          mode === 'remove'
            ? []
            : [
                (() => {
                  const count = (pem.match(/-----BEGIN CERTIFICATE-----/g) ?? []).length;
                  return count > 0
                    ? ({ name: words.caPasteHere, status: 'ok', detail: words.caCount(count) } as Check)
                    : ({ name: words.caPasteHere, status: 'fail', detail: words.caNoCertificate } as Check);
                })(),
                /PRIVATE KEY-----/.test(pem)
                  ? { name: words.caPasteHere, status: 'fail', detail: words.caPrivateKey }
                  : { name: words.caPasteHere, status: 'ok', detail: words.caKeyFree },
              ];
        const failed = checks.some((check) => check.status === 'fail');
        const save = footKey(mode === 'remove' ? words.setRemove : words.save, true, 'save');
        save.disabled = failed;
        save.onclick = async () => {
          save.disabled = true;
          fill(save, icon('loader-circle', 'spin'), words.setSaving);
          try {
            answer =
              mode === 'remove'
                ? await api['settings-authorities-remove']()
                : await api['settings-authorities-import'](pem);
            view = answer.view;
            draw();
            at += 1;
            show();
          } catch (error) {
            const problemFound = error instanceof ApiError ? error.problems[0] : undefined;
            refused = problemFound
              ? problemText(problemFound.names[0] ?? 'JUKECORD_CA_FILE', problemFound.message, true)
              : messageOf(error);
            // Refused: back to the certificates, the reason under them.
            at = steps().indexOf(words.stepCertificates);
            if (at < 0) at = 0;
            show();
          }
        };
        box.show(
          h('h3', { class: 'set-subtitle' }, words.flowChecks),
          checks.length > 0
            ? h('ul', { class: 'set-checks' }, ...checks.map((check) => checkLine(box, emptyRun('authorities'), check)))
            : null,
          h('h3', { class: 'set-subtitle' }, words.flowHappens),
          h(
            'ul',
            { class: 'set-changes' },
            h(
              'li',
              null,
              h(
                'span',
                { class: 'set-change-text' },
                h('b', null, named('JUKECORD_CA_FILE')?.label[state.lang] ?? ''),
                h('span', { class: 'set-change-to' }, mode === 'remove' ? words.caHappensRemove : words.caHappens),
              ),
              h('span', { class: 'set-when tone-pause' }, words.setSaveLater),
            ),
          ),
        );
        box.keys(back(), save);
        save.focus({ preventScroll: true });
      } else {
        // Saved: what is trusted now, certificate by certificate, and the restart that applies it.
        const now = view?.authorities;
        const restartRun = emptyRun('authorities');
        restartRun.saved = answer;
        box.show(
          savedNote(),
          now && now.certificates.length > 0
            ? certificateList(now.certificates)
            : h('p', { class: 'set-note' }, words.caHappensRemove),
        );
        // The restart offer, as every change's end has it; done, its step marked as the steps before it.
        finishRestart(box, restartRun, () =>
          box.head(AREA_ICON.authorities, areaTitle(shown, 'authorities', state.lang), steps(), steps().length),
        );
      }
    };
    show();
  };

  // The restart offer at the end of the authorities' change, under what was saved; `finished` marks its last step done
  // once the restart went well.
  const finishRestart = (box: AreaSheet, change: Run, finished: () => void): void => {
    const words = t();
    const shown = view;
    if (!shown) return;
    const done = footKey(words.done, true, 'done');
    done.onclick = () => box.close();
    if (shown.restart.pending.length === 0 || shown.restart.refusal !== null) {
      if (shown.restart.refusal)
        box.page.append(
          h('p', { class: 'set-note' }, h('span', null, held(wholeEnd(sayError(shown.restart.refusal, state.lang))))),
        );
      box.keys(null, done);
      return;
    }
    const who = words.supervisors[shown.restart.supervisor] ?? shown.restart.supervisor;
    const progress = h('div', { class: 'set-progress', 'aria-live': 'polite' });
    // What waits and what the restart does, which give their place to its progress once it is asked for.
    const waitingLine = h(
      'p',
      { class: 'set-verdict tone-pause' },
      icon('rotate-ccw'),
      h('b', null, words.setWaiting(shown.restart.pending.length)),
    );
    const waitingNote = h('p', { class: 'set-note' }, words.setRestartText(who));
    box.page.append(waitingLine, waitingNote, progress);
    const now = footKey(words.restartNow, true, 'restart-now');
    const notNow = footKey(words.restartLater);
    notNow.onclick = () => box.close();
    now.onclick = () =>
      void restartInSheet(box, change, { progress, waiting: [waitingLine, waitingNote], finished }, now, notNow, done);
    box.keys(notNow, now);
  };

  // A run with nothing in it (a page drawn outside a change's steps).
  const emptyRun = (area: AreaId): Run =>
    newRun(area, { kind: 'review' }, { area, step: null, question: null, choices: [] }, 'tile');

  // The certificates of a file: each one's name (whole, wrapping), who signed it and until when, on lines laid out
  // alike for every certificate.
  const certificateList = (certificates: HostSettingsView['authorities']['certificates']): HTMLElement => {
    const words = t();
    return h(
      'ul',
      { class: 'set-certs' },
      ...certificates.map((certificate) => {
        const until = new Date(certificate.validTo);
        const day = words.dayOf(until.getMonth() + 1, until.getDate(), String(until.getFullYear()));
        const expired = until.getTime() < Date.now();
        return h(
          'li',
          { class: 'set-cert' },
          icon('shield-check', expired ? 'set-cert-mark text-bad' : 'set-cert-mark'),
          h(
            'span',
            { class: 'set-cert-text' },
            h('b', { class: 'set-cert-name' }, commonName(certificate.subject)),
            h(
              'span',
              { class: 'set-cert-line' },
              [
                certificate.issuer === certificate.subject
                  ? words.caSelf
                  : words.caSignedBy(commonName(certificate.issuer)),
                ...(certificate.authority ? [] : [words.caNotAuthority]),
              ].join(' · '),
            ),
            h(
              'span',
              { class: `set-cert-line ${expired ? 'text-bad' : ''}`.trim() },
              expired ? words.caExpired(day) : words.caUntil(day),
            ),
          ),
        );
      }),
    );
  };

  // ---- words made from values ----

  // A setting's name in a line of words (a test's finding, a refusal): the page names settings by their labels.
  const labelled = (text: string): string =>
    text.replaceAll(/\bJUKECORD_[A-Z0-9_]+\b/g, (name) => {
      const setting = named(name.replace(/_FILE$/, '')) ?? named(name);
      return setting ? setting.label[state.lang] : name;
    });

  // A setting's problem as its field says it: its label first (bare: without it, under the field itself), a value
  // outside its limits with the limits in words, in the page's language.
  const problemText = (name: string, message: string, bare = false): string => {
    const words = t();
    const setting = named(name);
    const label = setting ? setting.label[state.lang] : name;
    const outside = /^(JUKECORD_\w+): (.+) is outside ([^\s-]+)-([^\s-]+)(?: \(.*\))?$/.exec(message);
    if (setting && outside && outside[1] === name) {
      const range = words.setRange(
        valueWords(setting, outside[3] ?? '', words, state.lang) ?? '',
        valueWords(setting, outside[4] ?? '', words, state.lang) ?? '',
      );
      const value = valueWords(setting, outside[2] ?? '', words, state.lang) ?? '';
      return bare ? words.ruleRange(range, value) : words.setOutside(label, range, value);
    }
    const said = translate(message, state.lang);
    const rest = labelled(said.startsWith(`${name}: `) ? said.slice(name.length + 2) : said);
    if (bare) return rest.charAt(0).toUpperCase() + rest.slice(1);
    return words.setProblemOf(label, rest);
  };

  draw();
  void load();
  // The page in the other language, and the bot's lamp as the status says it.
  watch(['lang', 'status'], () => draw());
  return page;
}

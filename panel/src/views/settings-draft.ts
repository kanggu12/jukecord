/**
 * What a settings sheet holds and has not saved, kept in the tab's session storage as it is typed. A reload (the
 * browser's own key, a phone's pull to refresh), a tab closed and opened again, or Back out of the panel and Forward
 * again lost it without a word, and a message box of the browser's is no way to ask first: every message the panel
 * shows is its own. The settings page opens the sheet again where it stood, with the values back in their fields, and
 * says so (views/settings.ts).
 *
 * What is kept: the area, how its change was started, where it stood (its choice and its step), each value typed with
 * the revision of the setting it was typed over, and the pages whose More settings were open. Never a secret's value
 * (a token, a password, a client secret, an address that may carry one): a secret typed is kept by its name alone, to
 * be typed again, and one removed is kept as the removal, which holds nothing of it. A sheet with nothing but secrets
 * typed keeps nothing. A value whose setting changed since it was typed (its revision moved: saved elsewhere
 * meanwhile) is not put back over the new one. The authorities' sheet keeps the certificates pasted, never a text with
 * a private key in it; the database's move keeps nothing, its address and its password being secrets.
 *
 * Plain data in and out, the storage handed in, so the unit tests hold every rule without a browser
 * (tests/unit/panel-settings-draft.test.ts).
 */
import type { HostSettingsView } from '../api.ts';
import type { Lang, Words } from '../i18n.ts';
import {
  type AreaId,
  areasOf,
  type ChangeFlow,
  type Choice,
  type FieldsPage,
  flowOf,
  type Named,
  oneSetting,
  setDraft,
} from './settings-model.ts';

/** Where the draft is kept in the tab's session storage (one sheet is open at a time, so one draft at a time). */
export const DRAFT_KEY = 'jukecord.settings-draft';

/** A storage a draft is kept in: the tab's session storage, or a stand-in of the tests'. */
export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The tab's session storage, or null where the browser gives none (storage turned off, a sandboxed frame). */
export function sessionDraftStorage(): DraftStorage | null {
  try {
    // Reading it can throw where site data is blocked: nothing is kept there, and the sheet works as before.
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** How a change was started, so a reload starts it again the same way. */
export type DraftStart =
  // The area's own steps: its tile's key, or the main key of its details.
  | { readonly kind: 'area' }
  // One setting alone, from its row in the details.
  | { readonly kind: 'one'; readonly name: string }
  // Straight to the check: every default put back, or a value saved under the environment's taken away.
  | { readonly kind: 'review' };

/** A change in the sheet as the page tells it: what the draft is made from. */
export interface ChangeState {
  readonly area: AreaId;
  readonly start: DraftStart;
  readonly from: 'tile' | 'details';
  /** The choice made (its id), or none. */
  readonly chosen: string | null;
  /** The step it stands at, counted from its first. */
  readonly at: number;
  /** The values typed: a setting's name and its text (null: back to its default). */
  readonly draft: ReadonlyMap<string, string | null>;
  /** Secrets marked to be typed again that are not typed yet (a sheet opened again from its draft). */
  readonly retype: ReadonlySet<string>;
  /** The pages (by their step's name) whose More settings are open. */
  readonly more: ReadonlySet<string>;
  /** The name the directory's test looks up. */
  readonly lookup: string;
  /** The authority given to a test (a certificate pasted on the check's page). */
  readonly authority: string;
}

/** The authorities' change in the sheet as the page tells it. */
export interface AuthoritiesState {
  readonly from: 'tile' | 'details';
  /** Whether the certificates pasted take the place of the saved ones, or the saved ones go. */
  readonly mode: 'replace' | 'remove';
  readonly at: number;
  /** The certificates pasted or read from a file. */
  readonly pem: string;
}

/** A value kept: its setting, its text (null: back to the default), and the setting's revision it was typed over. */
export interface KeptValue {
  readonly name: string;
  readonly value: string | null;
  readonly revision: number;
}

/** A secret typed, kept by its name alone (to be typed again), with the setting's revision it was typed over. */
export interface KeptSecret {
  readonly name: string;
  readonly revision: number;
}

/** A change's draft as the storage keeps it. */
export interface KeptChange {
  readonly v: 1;
  readonly sheet: 'change';
  readonly area: AreaId;
  readonly start: DraftStart;
  readonly from: 'tile' | 'details';
  readonly chosen: string | null;
  readonly at: number;
  readonly values: readonly KeptValue[];
  readonly retype: readonly KeptSecret[];
  readonly more: readonly string[];
  readonly lookup: string;
  readonly authority: string;
}

/** The authorities' draft as the storage keeps it, with the revision of the authorities it was pasted over. */
export interface KeptAuthorities {
  readonly v: 1;
  readonly sheet: 'authorities';
  readonly from: 'tile' | 'details';
  readonly mode: 'replace' | 'remove';
  readonly at: number;
  readonly pem: string;
  readonly revision: number;
}

/** A draft as the storage keeps it. */
export type KeptDraft = KeptChange | KeptAuthorities;

// A private key in pasted text: never kept (it is a secret, and the check refuses it anyway).
const PRIVATE_KEY = /PRIVATE KEY-----/;

// Pasted text kept only when it holds no private key; otherwise nothing of it.
function withoutKey(text: string): string {
  return PRIVATE_KEY.test(text) ? '' : text;
}

/**
 * What is kept of a change: each value typed with the revision of its setting now, a secret typed by its name alone (and
 * one marked to be typed again, until it is), and where the change stands. Null when it holds nothing a reload could
 * bring back: nothing changed, or nothing but secrets typed (their values are never kept, so nothing would be back).
 */
export function keptChange(state: ChangeState, named: Named): KeptChange | null {
  const values: KeptValue[] = [];
  const retype: KeptSecret[] = [];
  for (const [name, value] of state.draft) {
    const setting = named(name);
    // A setting the page no longer has is nothing to bring back.
    if (!setting) continue;
    // A secret typed: its name alone, never its value. A secret removed (null) holds nothing of it: kept as it is.
    if (setting.secret && value !== null) retype.push({ name, revision: setting.revision });
    else values.push({ name, value, revision: setting.revision });
  }
  // Secrets marked to be typed again and not typed yet stay marked through another reload.
  for (const name of state.retype) {
    const setting = named(name);
    if (setting?.secret && !state.draft.has(name)) retype.push({ name, revision: setting.revision });
  }
  if (values.length === 0) return null;
  return {
    v: 1,
    sheet: 'change',
    area: state.area,
    start: state.start,
    from: state.from,
    chosen: state.chosen,
    at: state.at,
    values,
    retype,
    more: [...state.more],
    lookup: state.lookup,
    authority: withoutKey(state.authority),
  };
}

/**
 * What is kept of the authorities' change: the certificates pasted (never with a private key in them) and where it
 * stands. Null when it holds nothing to bring back: nothing pasted to replace the saved ones (or only a key), and no
 * removal of them gone on with.
 */
export function keptAuthorities(state: AuthoritiesState, revision: number): KeptAuthorities | null {
  const pem = state.pem.trim() === '' ? '' : withoutKey(state.pem);
  // A removal is a change once it is chosen and gone on from (as the sheet counts it before leaving); a replacement
  // once certificates are pasted.
  const holds = state.mode === 'remove' ? state.at > 0 : pem !== '';
  if (!holds) return null;
  return { v: 1, sheet: 'authorities', from: state.from, mode: state.mode, at: state.at, pem, revision };
}

/**
 * Keeps a draft in the storage, or takes it away (null). Whatever the storage cannot take (full, turned off) is
 * skipped without a word: the draft without its long pasted text first, then nothing, and never an older draft left
 * standing in its place, which a reload would bring back over what was typed since.
 */
export function keepDraft(storage: DraftStorage | null, kept: KeptDraft | null): void {
  if (!storage) return;
  if (kept === null) {
    clearDraft(storage);
    return;
  }
  // Whole first; a change's authority (a certificate, perhaps long) is the one part it can do without.
  const tries: KeptDraft[] =
    kept.sheet === 'change' && kept.authority !== '' ? [kept, { ...kept, authority: '' }] : [kept];
  for (const each of tries) {
    try {
      storage.setItem(DRAFT_KEY, JSON.stringify(each));
      return;
    } catch {
      // Not taken: the next, smaller one.
    }
  }
  clearDraft(storage);
}

/** Takes the draft away: the sheet saved, cancelled, discarded or closed. */
export function clearDraft(storage: DraftStorage | null): void {
  try {
    storage?.removeItem(DRAFT_KEY);
  } catch {
    // A storage turned off meanwhile holds nothing this page could read back either.
  }
}

/** The draft kept in the storage: null when there is none, or none this panel could have written (taken away then). */
export function readDraft(storage: DraftStorage | null): KeptDraft | null {
  if (!storage) return null;
  let text: string | null;
  try {
    text = storage.getItem(DRAFT_KEY);
  } catch {
    return null;
  }
  if (text === null) return null;
  let found: unknown = null;
  try {
    found = JSON.parse(text);
  } catch {
    // Not a draft at all: taken away below.
  }
  const kept = draftOf(found);
  // Something the page cannot read (another version's, or damaged) is no draft: gone, so it is not read again.
  if (kept === null) clearDraft(storage);
  return kept;
}

// The areas a draft may name: every area of a jukecord, Services among them (a split's).
const AREAS: ReadonlySet<string> = new Set<AreaId>([
  'services',
  'server',
  'discord',
  'logins',
  'database',
  'cache',
  'authorities',
  'media',
  'backups',
  'logging',
]);

// Whether a value is a whole number of zero or more (a step, a revision).
function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

// Whether a value is a list of what `each` takes.
function listOf<T>(value: unknown, each: (item: unknown) => item is T): value is T[] {
  return Array.isArray(value) && value.every(each);
}

// A value kept, as written: a name, a text or null, and a revision.
function isValue(item: unknown): item is KeptValue {
  const value = item as Partial<KeptValue> | null;
  return (
    typeof value?.name === 'string' &&
    (typeof value.value === 'string' || value.value === null) &&
    count(value.revision)
  );
}

// A secret kept by its name, as written: a name and a revision, and no value of any kind beside them.
function isSecret(item: unknown): item is KeptSecret {
  const secret = item as Partial<KeptSecret> | null;
  return typeof secret?.name === 'string' && count(secret.revision) && !('value' in (secret as object));
}

// How a change was started, as written.
function isStart(item: unknown): item is DraftStart {
  const start = item as { kind?: unknown; name?: unknown } | null;
  if (start?.kind === 'area' || start?.kind === 'review') return true;
  return start?.kind === 'one' && typeof start.name === 'string';
}

// A draft read back, checked part by part: what this page writes, or null.
function draftOf(found: unknown): KeptDraft | null {
  const kept = found as Record<string, unknown> | null;
  if (!kept || typeof kept !== 'object' || kept.v !== 1) return null;
  const from = kept.from === 'tile' || kept.from === 'details' ? kept.from : null;
  if (from === null || !count(kept.at)) return null;
  if (kept.sheet === 'authorities') {
    const mode = kept.mode === 'replace' || kept.mode === 'remove' ? kept.mode : null;
    if (mode === null || typeof kept.pem !== 'string' || !count(kept.revision)) return null;
    return { v: 1, sheet: 'authorities', from, mode, at: kept.at, pem: kept.pem, revision: kept.revision };
  }
  if (kept.sheet !== 'change') return null;
  if (typeof kept.area !== 'string' || !AREAS.has(kept.area) || !isStart(kept.start)) return null;
  if (kept.chosen !== null && typeof kept.chosen !== 'string') return null;
  if (!listOf(kept.values, isValue) || !listOf(kept.retype, isSecret)) return null;
  if (!listOf(kept.more, (item): item is string => typeof item === 'string')) return null;
  if (typeof kept.lookup !== 'string' || typeof kept.authority !== 'string') return null;
  return {
    v: 1,
    sheet: 'change',
    area: kept.area as AreaId,
    start: kept.start,
    from,
    chosen: kept.chosen,
    at: kept.at,
    values: kept.values,
    retype: kept.retype,
    more: kept.more,
    lookup: kept.lookup,
    authority: kept.authority,
  };
}

/** A change made again from its draft, as the page starts it (views/settings.ts). */
export interface Resumed {
  readonly area: AreaId;
  readonly start: DraftStart;
  readonly flow: ChangeFlow;
  readonly from: 'tile' | 'details';
  readonly chosen: Choice | null;
  /** The step it stood at (the page holds it to the steps it has now: see resumeAt). */
  readonly at: number;
  /** The values back, as the page's draft holds them. */
  readonly draft: Map<string, string | null>;
  /** The secrets typed before, empty now: each to be typed again. */
  readonly retype: Set<string>;
  readonly more: Set<string>;
  readonly lookup: string;
  readonly authority: string;
}

/**
 * A change's draft made again over the settings as they read now. Not put back: a value whose setting changed since
 * (its revision moved), is gone, or is set by the environment now; a secret typed over a setting that changed since.
 * Each counts in `dropped`. Null in `resumed` when nothing is left to bring back, or the change cannot be started again
 * as it was (its area or its choice gone, or locked now).
 */
export function resumeChange(
  kept: KeptChange,
  view: HostSettingsView,
  words: Words,
  lang: Lang,
): { readonly resumed: Resumed | null; readonly dropped: number } {
  const named: Named = (name) => view.settings.find((setting) => setting.name === name);
  // The change as it was started: the area's own steps, one setting alone, or straight to the check.
  let flow: ChangeFlow | null = null;
  if (areasOf(view).includes(kept.area)) {
    if (kept.start.kind === 'area') flow = flowOf(view, kept.area, words, lang);
    else if (kept.start.kind === 'review') flow = { area: kept.area, step: null, question: null, choices: [] };
    else {
      const one = named(kept.start.name);
      // A setting the environment sets now has no change of its own here any more.
      if (one && one.locked === null) flow = oneSetting(kept.area, one.name, words);
    }
  }
  // The choice it was made with, which must still be there and open (a choice the environment locks now is not).
  const chosen = kept.chosen === null ? null : (flow?.choices.find((each) => each.id === kept.chosen) ?? null);
  const all = kept.values.length + kept.retype.length;
  if (!flow || (kept.chosen !== null && (!chosen || chosen.locked !== null))) return { resumed: null, dropped: all };
  // The draft as the choice makes it (what choosing it sets), then each value typed over it.
  const draft = new Map<string, string | null>();
  for (const [name, value] of Object.entries(chosen?.sets ?? {})) {
    const setting = named(name);
    if (setting) setDraft(draft, setting, value);
  }
  let dropped = 0;
  for (const value of kept.values) {
    const setting = named(value.name);
    // Changed since it was typed (saved elsewhere meanwhile), gone, or the environment's now: the new value stands.
    const moved =
      !setting ||
      setting.revision !== value.revision ||
      (setting.locked !== null && !(value.value === null && setting.savedUnder));
    if (moved) {
      dropped += 1;
      continue;
    }
    // A secret's value is never kept; a text for one here is not this page's: left out.
    if (setting.secret && value.value !== null) continue;
    setDraft(draft, setting, value.value);
  }
  // The secrets typed before, each to be typed again, unless its setting changed since or is not this page's now.
  const retype = new Set<string>();
  for (const secret of kept.retype) {
    const setting = named(secret.name);
    if (!setting?.secret || setting.locked !== null || setting.revision !== secret.revision) dropped += 1;
    else retype.add(secret.name);
  }
  // Nothing left to bring back: no sheet opens.
  if (draft.size === 0) return { resumed: null, dropped };
  // Its pages of fields whose More settings were open, and each that holds a value back or a secret to type again
  // (a value back behind closed More settings would be out of sight).
  const pages = chosen?.pages ?? flow.choices[0]?.pages ?? [];
  const more = new Set(kept.more.filter((step) => pages.some((page) => page.step === step)));
  for (const page of pages) if (page.more.some((name) => draft.has(name) || retype.has(name))) more.add(page.step);
  return {
    resumed: {
      area: kept.area,
      start: kept.start,
      flow,
      from: kept.from,
      chosen,
      at: kept.at,
      draft,
      retype,
      more,
      lookup: kept.lookup,
      authority: withoutKey(kept.authority),
    },
    dropped,
  };
}

/** One step of a change, as much as resumeAt reads of it: its kind, and a page of fields' settings. */
export interface StepShape {
  readonly kind: string;
  readonly page?: FieldsPage;
}

/**
 * The step a change made again opens at: the first page of fields with a secret to type again (its field is there,
 * empty and marked), else the step it stood at, no further than its check (a draft never stands past the save).
 */
export function resumeAt(steps: readonly StepShape[], at: number, retype: ReadonlySet<string>): number {
  const check = steps.findIndex((step) => step.kind === 'check');
  const last = check >= 0 ? check : Math.max(0, steps.length - 1);
  const secret = steps.findIndex(
    (step) =>
      step.kind === 'fields' &&
      [...(step.page?.fields ?? []), ...(step.page?.more ?? [])].some((name) => retype.has(name)),
  );
  if (secret >= 0) return secret;
  return Math.min(Math.max(0, at), last);
}

/**
 * The authorities' draft over the authorities as they read now: null when they changed since (saved, removed or set
 * elsewhere meanwhile: their revision moved), are not this page's to change now, or have nothing saved to remove.
 */
export function resumeAuthorities(kept: KeptAuthorities, view: HostSettingsView): KeptAuthorities | null {
  const now = view.authorities;
  if (now.revision !== kept.revision || now.locked !== null) return null;
  if (kept.mode === 'remove' && now.source !== 'saved') return null;
  return { ...kept, pem: withoutKey(kept.pem) };
}

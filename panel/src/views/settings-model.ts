/**
 * The settings page's reasoning, apart from the page: each area's summary (its lamp, its sentence, its facts and its
 * key), the steps a change of an area takes, a value in words, the summary of a change, the checks a value passes
 * before it is saved, and the two decisions the sheet makes about the keyboard and about leaving. Plain data in and
 * out, so the unit tests hold all of it without a browser (tests/unit/panel-settings.test.ts).
 */
import { inUseWords, writtenWords } from '../../../src/settings/words.ts';
import { parseDuration, parseSize } from '../../../src/util/units.ts';
import type { HostSetting, HostSettingsView, Status } from '../api.ts';
import type { Lang, Words } from '../i18n.ts';
import type { IconName } from '../icons.ts';

/** The page's areas, in its order (Services only in a split, and first there: whether the services are up). */
export type AreaId =
  | 'services'
  | 'server'
  | 'discord'
  | 'logins'
  | 'database'
  | 'cache'
  | 'authorities'
  | 'media'
  | 'backups'
  | 'logging';

// Each area's icon (Lucide's, as the panel draws them): what it is about, never a company's mark.
const ICON: Readonly<Record<AreaId, IconName>> = {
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

/** A setting by its name, as last read (the page's lookup). */
export type Named = (name: string) => HostSetting | undefined;

// ---- values in words ---------------------------------------------------------------------------------------------

/**
 * A setting's value as written, in words people read: On or Off (never "true" or "yes"), a choice by its name, the
 * items of a list one after another, a duration or a size in its unit, the off word of a duration or a time as Off.
 * Null for no value.
 */
export function valueWords(setting: HostSetting, text: string | null, words: Words, lang: Lang): string | null {
  if (text === null) return null;
  const trimmed = text.trim();
  // The reverse proxies in front: none, how many, every one, or their addresses.
  if (setting.name === 'JUKECORD_TRUST_PROXY') return proxyWords(trimmed, words);
  // Yes or no: the setting's own two words ("on" and "off", "yes" and "no", "true" and "false") as On and Off.
  if (setting.kind === 'boolean') {
    const [yes = 'true', no = 'false'] = setting.words ?? [];
    if (trimmed.toLowerCase() === yes.toLowerCase()) return words.stateOn;
    if (trimmed.toLowerCase() === no.toLowerCase()) return words.stateOff;
    return trimmed;
  }
  // A choice by its name ("Warnings" for warn); the shared cache's "memory" is one too, though it is an address.
  if (setting.kind === 'choice' || (setting.name === 'JUKECORD_CACHE_URL' && trimmed === 'memory'))
    return words.choiceNames[trimmed] ?? trimmed;
  // A list of a few words (the link services): their names, or Off when it holds none.
  if (setting.kind === 'list' && setting.choices) {
    const items = itemsOf(setting, trimmed);
    return items.length > 0 ? items.map((item) => words.choiceNames[item] ?? item).join(', ') : words.stateOff;
  }
  // A duration or a time that is off.
  if (setting.off !== null && trimmed === setting.off) return words.stateOff;
  // A duration or a size in its unit ("5 min", "2 GiB"); anything else as written.
  return writtenWords(setting, trimmed, lang);
}

/** The reverse proxies jukecord takes a browser's address from, in words: none, how many, every one, or which. */
export function proxyWords(text: string, words: Words): string {
  if (/^(false)?$/i.test(text)) return words.proxyNone;
  if (/^true$/i.test(text)) return words.proxyAll;
  if (/^\d+$/.test(text)) return words.proxyInFront(Number(text));
  return text;
}

/** The items of a list setting's text, without its off word. */
export function itemsOf(setting: HostSetting, text: string | null): string[] {
  // Written apart with a comma, a semicolon (a DN has commas) or spaces (the scopes), with or without spaces round it.
  const separator = (setting.separator ?? ',').trim();
  return (text ?? '')
    .split(separator === '' ? /\s+/ : separator)
    .map((item) => item.trim())
    .filter((item) => item !== '' && item !== setting.off);
}

/** A value in use (the API's `running`: a duration in milliseconds, a size in bytes, yes or no as true or false). */
export function runningWords(setting: HostSetting, raw: string | null, words: Words, lang: Lang): string | null {
  if (raw === null) return null;
  // The running jukecord holds yes or no as true or false, whatever words the setting is written with.
  if (setting.kind === 'boolean')
    return raw === 'true' ? words.stateOn : raw === 'false' ? words.stateOff : valueWords(setting, raw, words, lang);
  if (setting.kind === 'duration' || setting.kind === 'size') {
    // A duration that can be off is off at 0.
    if (setting.kind === 'duration' && setting.off !== null && Number(raw) === 0) return words.stateOff;
    return inUseWords(setting, raw, lang);
  }
  return valueWords(setting, raw, words, lang);
}

/** What a setting's default is, in words: its value, or what it is made from ("Same as the port (8795)"). */
export function defaultWords(setting: HostSetting, words: Words, lang: Lang, named: Named): string {
  // The published port is the port's own unless it says otherwise.
  if (setting.name === 'JUKECORD_PUBLISHED_PORT') {
    const port = named('JUKECORD_PORT');
    return words.setSamePort(port?.value ?? port?.default ?? '');
  }
  return valueWords(setting, setting.default, words, lang) ?? (setting.defaultNote?.[lang] || words.setNone);
}

// An example of what a setting with no default takes, in its own form (the guides' examples), for the placeholder of
// its empty field. A secret, and an ID that Discord or Spotify hands out, has none: nothing to copy from an example.
const EXAMPLES: Readonly<Record<string, string>> = {
  JUKECORD_PUBLIC_URL: 'https://music.example.com',
  JUKECORD_OIDC_ISSUER: 'https://sso.example.com/realms/home',
  JUKECORD_OIDC_CLIENT_ID: 'jukecord',
  JUKECORD_OIDC_ADMIN_GROUPS: 'jukecord-admins',
  JUKECORD_OIDC_CONTROL_GROUPS: 'jukecord-djs',
  JUKECORD_OIDC_READ_GROUPS: 'jukecord-listeners',
  JUKECORD_OIDC_DISCORD_CLAIM: 'discord_id',
  JUKECORD_LDAP_URL: 'ldaps://ldap.example.org',
  JUKECORD_LDAP_BASE_DN: 'ou=people,dc=example,dc=org',
  JUKECORD_LDAP_ADMIN_GROUPS: 'jukecord-admins',
  JUKECORD_LDAP_CONTROL_GROUPS: 'jukecord-djs',
  JUKECORD_LDAP_READ_GROUPS: 'jukecord-listeners',
  JUKECORD_BUS_URL: 'redis://valkey:6379',
  JUKECORD_YTDLP_COOKIES: '/data/cookies.txt',
  JUKECORD_CORE_URL: 'http://core:8795',
};

/**
 * The placeholder of a setting's empty field, said as what it is: where an empty field's default is made from
 * something else, that default ("Default: an anonymous search", "Default: Same as Port (8795)"); else an example of
 * the field's form, said as one ("e.g. ldaps://ldap.example.org"), or nothing. Bare, an example or a default in grey
 * read as a value typed (in a field marked as needing one, over the words that asked for it), and "None" showed
 * nothing of what to type. A field whose default is a value holds it.
 */
export function placeholderOf(setting: HostSetting, words: Words, lang: Lang, named: Named): string {
  if (setting.default !== null) return '';
  if (setting.defaultNote) return words.setDefaultHint(defaultWords(setting, words, lang, named));
  const example = EXAMPLES[setting.name];
  return example ? words.setExample(example) : '';
}

/**
 * What a setting holds now, in words: a secret as set or not (an address by where it is, never who), else its value,
 * else its default.
 */
export function nowWords(setting: HostSetting, words: Words, lang: Lang, named: Named): string {
  if (setting.secret) {
    if (setting.shown !== null) return valueWords(setting, setting.shown, words, lang) ?? setting.shown;
    return setting.set ? words.setIsSet : words.setNotSet;
  }
  if (setting.value !== null && setting.value !== '') return valueWords(setting, setting.value, words, lang) ?? '';
  return defaultWords(setting, words, lang, named);
}

/**
 * A value saved here that the environment's own hides, in words ("saved Warnings, hidden by the environment"; a
 * secret's never said), or null where nothing is saved under it.
 */
export function savedUnderWords(setting: HostSetting, words: Words, lang: Lang): string | null {
  const under = setting.savedUnder;
  if (!under) return null;
  if (under.value === null) return words.setSavedUnderSecret;
  return words.setSavedUnder(valueWords(setting, under.value, words, lang) ?? under.value);
}

/**
 * Parts said one after another ("Saved here · default 1000 · applies at once"), joined as every such line is (a dot
 * never starts a line: it keeps to the part before it). The last part stays whole where it is short, so the last line
 * of a wrapped one is never a word or two alone; a long one (a list in use until a restart) keeps its last two words
 * together, and wraps at its other spaces (made whole, it could only break inside a word: "Apple Mu / sic").
 */
export function partsLine(parts: readonly string[]): string {
  const space = String.fromCharCode(0xa0);
  const whole = parts.at(-1) ?? '';
  // The last two words of a long part, joined only where they are short together (a variable's name in brackets is
  // long already, and joined to the word before it would be a run too long for a phone's line again).
  const end = /\S+ \S+$/.exec(whole)?.[0] ?? '';
  const last =
    whole.length <= 24 ? whole.replaceAll(' ', space) : end.length <= 24 ? whole.replace(/ (?=\S+$)/, space) : whole;
  return [...parts.slice(0, -1), last].join(`${space}· `);
}

/** An address with its user and password left out (what may be said of a secret address). */
export function withoutSecret(address: string): string {
  try {
    const url = new URL(address);
    url.username = '';
    url.password = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    // Not an address at all: nothing of it is said.
    return '';
  }
}

// ---- a change in words -------------------------------------------------------------------------------------------

/** One change as the summary before saving says it: what it was, what it becomes, and when that applies. */
export interface ChangeLine {
  readonly name: string;
  readonly label: string;
  readonly from: string;
  readonly to: string;
  readonly when: 'now' | 'restart';
}

/** The changes a draft holds, in the settings' order, each in words. A secret says only that it is new or gone. */
export function changeLines(
  settings: readonly HostSetting[],
  draft: ReadonlyMap<string, string | null>,
  words: Words,
  lang: Lang,
  named: Named,
): ChangeLine[] {
  return settings
    .filter((setting) => draft.has(setting.name))
    .map((setting) => {
      const next = draft.get(setting.name) ?? null;
      // A value saved under the environment's taken away: the saved value goes, at once, and what is in use stays.
      if (setting.locked && setting.savedUnder && next === null) {
        const value = setting.savedUnder.value;
        return {
          name: setting.name,
          label: setting.label[lang],
          from: value === null ? words.setIsSet : words.setSavedValue(valueWords(setting, value, words, lang) ?? value),
          to: words.setRemovedWord,
          when: 'now' as const,
        };
      }
      const from = nowWords(setting, words, lang, named);
      let to: string;
      if (setting.secret) {
        // An address that is a secret says where it goes (no user, no password); any other secret only that it is
        // new, or gone; one whose default is a value of its own (the shared cache's) goes back to it, and says so.
        const where = next !== null && setting.kind === 'url' ? withoutSecret(next) : '';
        to =
          next === null
            ? setting.default === null
              ? words.setRemovedWord
              : words.toDefault(defaultWords(setting, words, lang, named))
            : where || (setting.set ? words.setNewValue : words.setIsSet);
      } else {
        // Back to the default says so, with what the default is.
        to =
          next === null
            ? words.toDefault(defaultWords(setting, words, lang, named))
            : (valueWords(setting, next, words, lang) ?? next);
      }
      return { name: setting.name, label: setting.label[lang], from, to, when: setting.applies };
    });
}

// ---- checks ------------------------------------------------------------------------------------------------------

/** One line of a check list: what was checked, how it went, what it found, and the setting it is about. */
export interface Check {
  readonly name: string;
  readonly status: 'ok' | 'warn' | 'fail';
  readonly detail: string;
  readonly setting?: string;
}

// The address schemes a setting takes, by its name (the start refuses any other).
const SCHEMES: Readonly<Record<string, readonly string[]>> = {
  JUKECORD_PUBLIC_URL: ['https', 'http'],
  JUKECORD_OIDC_ISSUER: ['https', 'http'],
  JUKECORD_LDAP_URL: ['ldaps', 'ldap'],
  JUKECORD_CACHE_URL: ['redis', 'rediss'],
  JUKECORD_BUS_URL: ['redis', 'rediss'],
  JUKECORD_CORE_URL: ['http', 'https'],
};

// The secrets whose way somewhere other settings say: when any of those changes, the secret must be typed again (a
// saved secret is never sent to a new place; the start refuses it).
export const SECRET_WAYS: readonly { readonly secret: string; readonly to: readonly string[] }[] = [
  {
    secret: 'JUKECORD_LDAP_BIND_PASSWORD',
    to: ['JUKECORD_LDAP_URL', 'JUKECORD_LDAP_STARTTLS', 'JUKECORD_LDAP_CA_FILE', 'JUKECORD_LDAP_BIND_DN'],
  },
  { secret: 'JUKECORD_OIDC_CLIENT_SECRET', to: ['JUKECORD_OIDC_ISSUER', 'JUKECORD_OIDC_CLIENT_ID'] },
];

/** The secrets a draft must have typed again, by the way it changes (see SECRET_WAYS). */
export function secretsToRetype(named: Named, draft: ReadonlyMap<string, string | null>): string[] {
  return SECRET_WAYS.filter(({ secret, to }) => {
    const setting = named(secret);
    // Only a saved secret of this page's, not typed again, whose way changes to somewhere (not back to none).
    if (!setting || setting.locked || !setting.set || draft.has(secret)) return false;
    return to.some((name) => {
      const edit = draft.get(name);
      return edit !== undefined && edit !== null;
    });
  }).map(({ secret }) => secret);
}

/** Whether a secret holds a value of its own (the shared cache's "memory" is a word, not a server's address). */
export function holdsValue(setting: HostSetting): boolean {
  return setting.set && !(setting.name === 'JUKECORD_CACHE_URL' && (setting.shown ?? 'memory') === 'memory');
}

/**
 * Whether a change turns its chosen way off (a way of logging in, by its key): something in the draft does it, and
 * each value its key clears is cleared, by the draft or already (a secret that holds none, a setting with no
 * value).
 */
export function turnsOff(chosen: Choice | null, draft: ReadonlyMap<string, string | null>, named: Named): boolean {
  const off = Object.entries(chosen?.offSets ?? {});
  if (off.length === 0 || !off.some(([name]) => draft.has(name))) return false;
  return off.every(([name, value]) => {
    if (draft.has(name)) return (draft.get(name) ?? null) === value;
    const setting = named(name);
    if (!setting || value !== null) return false;
    return setting.secret ? !holdsValue(setting) : !(setting.value ?? setting.default);
  });
}

/**
 * The title of a page of fields: the choice made (what its fields are for), or none where its first field has the
 * same name ("Public address" over a field "Public address" said it twice in a row). One setting changed alone (no
 * step to choose) has none.
 */
export function fieldsTitle(
  chosen: Choice | null,
  step: string | null,
  first: HostSetting | undefined,
  lang: Lang,
): string | null {
  if (!chosen || step === null) return null;
  const same = (one: string, other: string) => one.trim().toLocaleLowerCase() === other.trim().toLocaleLowerCase();
  return first && same(first.label[lang], chosen.name) ? null : chosen.name;
}

/**
 * What a choice needs to hold a value once it is chosen (a bot's token, a server's address): a failed check for each
 * that holds none, typed or kept. Nothing while the change turns that way off: a way being turned off needs nothing
 * typed (the check refused its own turning off, which emptied what it asks for).
 */
export function requiredChecks(
  chosen: Choice | null,
  draft: ReadonlyMap<string, string | null>,
  words: Words,
  lang: Lang,
  named: Named,
): Check[] {
  if (!chosen || turnsOff(chosen, draft, named)) return [];
  const checks: Check[] = [];
  for (const name of chosen.required) {
    const setting = named(name);
    // The environment's value is the environment's: nothing to type here.
    if (!setting || setting.locked) continue;
    // A secret holds one typed now, or one kept; anything else, its text as the page holds it now.
    const has = setting.secret
      ? (draft.get(name) ?? null) !== null || (holdsValue(setting) && !draft.has(name))
      : Boolean(draftText(setting, draft));
    if (!has) checks.push({ name: setting.label[lang], status: 'fail', detail: words.flowTypeIt, setting: name });
  }
  return checks;
}

/**
 * The checks a draft's values pass before they are saved, one per change, by the rules the start holds them to: a
 * whole number in its limits, a duration or a size in its unit and limits, a time of day, an address of the kind the
 * setting takes, the longest words it takes, and a secret typed again where its way changes. jukecord checks them
 * again when they are saved; these say it first, by the setting's name.
 */
export function ruleChecks(
  settings: readonly HostSetting[],
  draft: ReadonlyMap<string, string | null>,
  words: Words,
  lang: Lang,
  named: Named,
): Check[] {
  const checks: Check[] = [];
  for (const setting of settings) {
    if (!draft.has(setting.name)) continue;
    const next = draft.get(setting.name) ?? null;
    const label = setting.label[lang];
    const ok = (detail: string): Check => ({ name: label, status: 'ok', detail, setting: setting.name });
    const fail = (detail: string): Check => ({ name: label, status: 'fail', detail, setting: setting.name });
    // A value saved under the environment's taken away: what is in use stays (nothing else to check).
    if (next === null && setting.locked && setting.savedUnder) {
      checks.push(ok(words.ruleSavedGoes));
      continue;
    }
    // Back to its default: nothing to check.
    if (next === null) {
      checks.push(ok(words.ruleDefault(defaultWords(setting, words, lang, named))));
      continue;
    }
    checks.push(ruleOf(setting, next, words, lang, ok, fail));
  }
  // A secret whose way changes, not typed again: refused by the start, so said here at the secret.
  for (const name of secretsToRetype(named, draft)) {
    const setting = named(name);
    if (setting) checks.push({ name: setting.label[lang], status: 'fail', detail: words.setRetype, setting: name });
  }
  return checks;
}

// One value's check by its setting's kind.
function ruleOf(
  setting: HostSetting,
  text: string,
  words: Words,
  lang: Lang,
  ok: (detail: string) => Check,
  fail: (detail: string) => Check,
): Check {
  const said = valueWords(setting, text, words, lang) ?? text;
  // The limits in words ("1 to 65535", "10 s to 24 h"), for a value outside them.
  const range = () =>
    setting.min && setting.max
      ? words.setRange(
          valueWords(setting, setting.min, words, lang) ?? '',
          valueWords(setting, setting.max, words, lang) ?? '',
        )
      : words.setFrom(valueWords(setting, setting.min ?? '', words, lang) ?? '');
  switch (setting.kind) {
    case 'integer': {
      if (!/^\d+$/.test(text)) return fail(words.ruleNumber);
      const value = Number(text);
      const low = setting.min === null ? null : Number(setting.min);
      const high = setting.max === null ? null : Number(setting.max);
      if ((low !== null && value < low) || (high !== null && value > high)) return fail(words.ruleRange(range(), text));
      return ok(said);
    }
    case 'duration': {
      if (setting.off !== null && text === setting.off) return ok(said);
      let ms: number;
      try {
        ms = parseDuration(text);
      } catch {
        return fail(words.ruleDuration);
      }
      const low = setting.min ? parseDuration(setting.min) : null;
      const high = setting.max ? parseDuration(setting.max) : null;
      if ((low !== null && ms < low) || (high !== null && ms > high)) return fail(words.ruleRange(range(), said));
      return ok(said);
    }
    case 'size': {
      let bytes: number;
      try {
        bytes = parseSize(text);
      } catch {
        return fail(words.ruleSize);
      }
      const low = setting.min ? parseSize(setting.min) : null;
      const high = setting.max ? parseSize(setting.max) : null;
      if ((low !== null && bytes < low) || (high !== null && bytes > high)) return fail(words.ruleRange(range(), said));
      return ok(said);
    }
    case 'time': {
      if (setting.off !== null && text === setting.off) return ok(said);
      return /^([01]\d|2[0-3]):[0-5]\d$/.test(text) ? ok(said) : fail(words.ruleTime);
    }
    case 'url':
    case 'secret': {
      const schemes = SCHEMES[setting.name];
      // A secret that is no address (a token, a password): only that it is new.
      if (!schemes) return ok(setting.secret ? words.setNewValue : said);
      // The shared cache in memory is a word, not an address.
      if (setting.name === 'JUKECORD_CACHE_URL' && text === 'memory') return ok(said);
      let scheme = '';
      try {
        scheme = new URL(text).protocol.replace(/:$/, '');
      } catch {
        scheme = '';
      }
      if (!schemes.includes(scheme)) return fail(words.ruleAddress(schemes.map((each) => `${each}://`).join(', ')));
      // A secret address is said without its user and password.
      return ok(setting.secret ? withoutSecret(text) : text);
    }
    default: {
      if (setting.maxLength !== null && text.length > setting.maxLength)
        return fail(words.ruleLength(setting.maxLength));
      return ok(said);
    }
  }
}

/**
 * Whether a save's conflict is a value changed by someone else since the page read it (jukecord's "changed by someone
 * else meanwhile: ..."), which the page reads again; jukecord's other conflicts (a setting the environment sets now,
 * one set where jukecord starts, a restart or a switch under way) say their own reason, which the page says.
 */
export function staleConflict(message: string): boolean {
  return /^changed by someone else meanwhile\b/.test(message);
}

// ---- the sheet's two decisions -----------------------------------------------------------------------------------

/** A key pressed, as the sheet reads it. */
export interface Press {
  readonly key: string;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
}

/**
 * Whether a key pressed in the sheet presses its main key (Next, Save): Enter alone, in a field a line is typed into.
 * Not while an input method is still making a word (Korean ends a syllable with Enter), not with a modifier, and not
 * in a text area (a line break) or on a key (which presses itself). An address's field is a text area that holds one
 * line (`line`: its words wrap so the whole address is in sight), where Enter is the sheet's, as in any field.
 */
export function submitsOnEnter(
  press: Press,
  target: { readonly tagName: string; readonly type?: string; readonly line?: boolean },
): boolean {
  if (press.key !== 'Enter') return false;
  // An input method finishing a word: the word is the press's (229 is what browsers report while one composes).
  if (press.isComposing || press.keyCode === 229) return false;
  if (press.shiftKey || press.altKey || press.ctrlKey || press.metaKey) return false;
  // A text area of one line (an address) is a field like the others; any other text area takes the line break.
  if (target.tagName.toLowerCase() === 'textarea') return target.line === true;
  if (target.tagName.toLowerCase() !== 'input') return false;
  // The input kinds that are keys or pickers, not a line of words.
  return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].includes(
    (target.type ?? 'text').toLowerCase(),
  );
}

/**
 * What a way out of the sheet does (its close key, the scrim, Escape, Back, a page of the bar): close it when nothing
 * typed is unsaved; ask first when something is; and, asked already, keep it open and take the question back (a
 * second Escape or Back means "no, I stay").
 */
export function leaveAnswer(changes: number, asking: boolean): 'close' | 'ask' | 'keep' {
  if (changes === 0) return 'close';
  return asking ? 'keep' : 'ask';
}

// ---- the areas ---------------------------------------------------------------------------------------------------

/** A lamp and its word: what state an area is in, where it has one. */
export interface Lamp {
  readonly tone: 'play' | 'pause' | 'bad' | 'idle';
  readonly word: string;
}

/** What an area's tile says. */
export interface AreaSummary {
  readonly id: AreaId;
  readonly icon: IconName;
  readonly title: string;
  readonly lamp: Lamp | null;
  /** One sentence on what is in use. */
  readonly sentence: string;
  /** Two or three facts: a name and its value. */
  readonly facts: readonly (readonly [string, string])[];
  /** The one key: what it does, and whether it starts a change or shows the details. */
  readonly key: { readonly words: string; readonly opens: 'change' | 'details' } | null;
}

/** The areas the page has, in its order. */
export function areasOf(view: HostSettingsView): AreaId[] {
  const areas: AreaId[] = [
    'server',
    'discord',
    'logins',
    'database',
    'cache',
    'authorities',
    'media',
    'backups',
    'logging',
  ];
  // A split jukecord's services first: whether they are all up is the first thing its host wants to know.
  return view.role === 'all' ? areas : ['services', ...areas];
}

/** The settings of an area (a group of jukecord's table; the logins with their three parts). */
export function settingsOfArea(view: HostSettingsView, area: AreaId): HostSetting[] {
  return view.settings.filter((setting) => setting.group === area);
}

/** An area's name, as the groups of jukecord's table give it. */
export function areaTitle(view: HostSettingsView, area: AreaId, lang: Lang): string {
  return view.groups.find((group) => group.id === area)?.label[lang] ?? area;
}

/**
 * The name of a set of settings, for a check about them all (a set a save puts back only whole): the part of an area
 * they all belong to ("SSO (OIDC)"), else the area they all belong to ("Logins"), else null. Such a check was named
 * "Save", which said nothing of what failed.
 */
export function setNameOf(view: HostSettingsView, names: readonly string[], lang: Lang): string | null {
  const settings = names.map((name) => view.settings.find((setting) => setting.name === name));
  const first = settings[0];
  if (!first || settings.some((setting) => setting?.group !== first.group)) return null;
  const group = view.groups.find((each) => each.id === first.group);
  // One part of the area for every one of them, or none named.
  const part =
    first.part !== null && settings.every((setting) => setting?.part === first.part)
      ? group?.parts?.find((each) => each.id === first.part)
      : undefined;
  return part?.label[lang] ?? group?.label[lang] ?? null;
}

// Whether an address is a machine's own loopback, which nothing else reaches.
function loopback(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

// A host name out of an address, for a fact ("sso.example.com"), or the address as it is.
function hostOf(address: string): string {
  try {
    return new URL(address).host || address;
  } catch {
    return address;
  }
}

// What a value holds, by name, as written: its value, else its default (no words).
/** Why the bot is not logged in, after a login that failed, in the panel's words (the tile's, the bar's state). */
export function troubleSentence(trouble: NonNullable<Status['discordTrouble']>, words: Words): string {
  return trouble.kind === 'refused' ? words.discordRefused : words.discordUnreachable(trouble.why ?? '');
}

function textOf(named: Named, name: string): string | null {
  const setting = named(name);
  if (!setting) return null;
  return setting.value ?? setting.default;
}

// Whether a yes-or-no setting is yes, by its own words.
function isOn(setting: HostSetting | undefined): boolean {
  if (!setting) return false;
  const [yes = 'true'] = setting.words ?? [];
  return (setting.value ?? setting.default ?? '').toLowerCase() === yes.toLowerCase();
}

// The lamp every area has for its settings' own states: one refused at the start, else one waiting for a restart.
function settingsLamp(settings: readonly HostSetting[], words: Words): Lamp | null {
  if (settings.some((setting) => setting.refused)) return { tone: 'bad', word: words.lampRefused };
  if (settings.some((setting) => setting.pending)) return { tone: 'pause', word: words.lampWaits };
  return null;
}

/**
 * Each area's tile: its lamp (where it has a state), the sentence of what is in use, its facts and its key. `status`
 * says whether the bot is connected (the settings say only whether it has a token).
 */
export function summaryOf(
  view: HostSettingsView,
  area: AreaId,
  status: Status | null,
  words: Words,
  lang: Lang,
): AreaSummary {
  const named: Named = (name) => view.settings.find((setting) => setting.name === name);
  const said = (name: string) => {
    const setting = named(name);
    return setting ? nowWords(setting, words, lang, named) : '';
  };
  const settings = settingsOfArea(view, area);
  const lamp = settingsLamp(settings, words);
  const base = { id: area, icon: ICON[area], title: areaTitle(view, area, lang) };
  switch (area) {
    case 'server': {
      const host = textOf(named, 'JUKECORD_HOST') ?? '';
      const port = textOf(named, 'JUKECORD_PORT') ?? '';
      const published = textOf(named, 'JUKECORD_PUBLISHED_PORT') ?? port;
      const address = textOf(named, 'JUKECORD_PUBLIC_URL');
      const proxy = (textOf(named, 'JUKECORD_TRUST_PROXY') ?? 'false').trim();
      // Where it is reached on its machine: where Docker Compose publishes it (127.0.0.1 unless the host opens it
      // wider), else where it listens. Under Compose the tile said the container's own every network and port 8795.
      const reach = view.published
        ? { host: view.published.address, port: String(view.published.port) }
        : { host, port };
      // This machine's own loopback: nothing else reaches it there.
      const alone = loopback(reach.host);
      // Where it listens, in words: every network, this machine alone, or the address it was given.
      const listens =
        reach.host === '0.0.0.0' || reach.host === '::'
          ? words.listenAll(reach.port)
          : alone
            ? words.listenLocal(reach.port)
            : words.listenOn(reach.host, reach.port);
      // The reverse proxy in front: none, how many, every one, or their addresses.
      const proxies = proxyWords(proxy, words);
      return {
        ...base,
        lamp,
        // On this machine alone, people open it there and nowhere else ("at this machine's address" read as any).
        sentence: address
          ? words.areaServerAt(hostOf(address))
          : alone
            ? words.areaServerHere(published)
            : words.areaServerLocal(published),
        facts: [
          [words.factListens, listens],
          [words.factProxy, proxies],
          [words.factPanels, words.upTo(textOf(named, 'JUKECORD_LIVE_MAX') ?? '')],
        ],
        key: { words: words.keyServer, opens: 'change' },
      };
    }
    case 'discord': {
      const token = named('JUKECORD_DISCORD_TOKEN');
      const idle = named('JUKECORD_VOICE_IDLE');
      const off = idle && (textOf(named, 'JUKECORD_VOICE_IDLE') ?? '') === idle.off;
      // The bot's state: connected, no bot at all, or a token whose bot is not connected.
      const connected = Boolean(token?.set) && Boolean(status?.discord);
      const state: Lamp = connected
        ? { tone: 'play', word: words.lampConnected }
        : token?.set
          ? { tone: 'bad', word: words.lampNotConnected }
          : { tone: 'idle', word: words.browserOnly };
      // Not connected after a login that failed: why, in Discord's terms (out of reach, or the token refused), where
      // the tile said only that the bot was not connected.
      const down = status?.discordTrouble ? troubleSentence(status.discordTrouble, words) : words.areaDiscordDown;
      return {
        ...base,
        lamp: lamp ?? state,
        // A token saved and waiting for its restart is not a bot that cannot connect.
        sentence: connected
          ? words.areaDiscordOn
          : token?.set && token.pending
            ? words.botWaits
            : token?.set
              ? down
              : words.areaDiscordOff,
        facts: [
          [words.factToken, token?.set ? words.setIsSet : words.setNotSet],
          [words.factIdle, off ? words.idleStays : words.idleAfter(said('JUKECORD_VOICE_IDLE'))],
        ],
        // A token the environment sets (or each service's, in a split) is not set here: the key shows the details,
        // whose rows still change what can be (how long the bot stays alone), as the database's and the cache's do.
        key: token?.locked
          ? { words: words.setDetails, opens: 'details' }
          : { words: token?.set ? words.keyBotChange : words.keyBotSetUp, opens: 'change' },
      };
    }
    case 'logins': {
      const discord = Boolean(textOf(named, 'JUKECORD_DISCORD_CLIENT_ID'));
      const issuer = textOf(named, 'JUKECORD_OIDC_ISSUER');
      const directory = textOf(named, 'JUKECORD_LDAP_URL');
      const ways = [
        ...(discord ? [words.loginWayDiscord] : []),
        ...(issuer ? [words.loginWaySso] : []),
        ...(directory ? [words.loginWayDirectory] : []),
      ];
      return {
        ...base,
        lamp:
          lamp ?? (ways.length > 0 ? { tone: 'play', word: words.lampOn } : { tone: 'idle', word: words.lampHostOnly }),
        sentence: ways.length > 0 ? words.areaLoginsSome(ways) : words.areaLoginsNone,
        facts: [
          [words.factDiscordLogin, discord ? words.stateOn : words.stateOff],
          [words.factSso, issuer ? hostOf(issuer) : words.stateOff],
          [words.factDirectory, directory ? hostOf(directory) : words.stateOff],
        ],
        key: { words: ways.length > 0 ? words.keyLoginsChange : words.keyLoginsAdd, opens: 'change' },
      };
    }
    case 'database': {
      const setting = named('JUKECORD_DATABASE_URL');
      const shown = setting?.shown ?? '';
      // The database as it says itself: its kind first, where it is in brackets ("SQLite (/data/jukecord.db)").
      const kind = /^[^(]+/.exec(shown)?.[0]?.trim() ?? shown;
      const place = /\(([^,)]+)/.exec(shown)?.[1]?.trim() ?? '';
      const pool = textOf(named, 'JUKECORD_DATABASE_POOL') ?? '';
      const move = view.move.state;
      const failure = view.move.lastFailure;
      // The kind a move goes to, as the copy's place says it.
      const target = move ? (/^[^(]+/.exec(move.where)?.[0]?.trim() ?? move.where) : '';
      // A copy that failed is a problem, in its colour and its own words (it read "Moving", in the waiting colour).
      const failed = move?.phase === 'failed';
      // The SQLite file in use after its data went to another database to be used there (a note beside it): where,
      // and when, where the tile said it was in use as ever.
      const copied = view.copiedTo ?? null;
      const state: Lamp = failure
        ? { tone: 'bad', word: words.lampDidNotFinish }
        : failed
          ? { tone: 'bad', word: words.lampCopyFailed }
          : move
            ? { tone: 'pause', word: words.lampMoving }
            : copied
              ? { tone: 'bad', word: words.lampCopiedOut }
              : { tone: 'play', word: words.lampInUse };
      // The time in the page's language, to the minute.
      const when = (at: number) =>
        new Intl.DateTimeFormat(lang === 'ko' ? 'ko-KR' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(
          new Date(at),
        );
      return {
        ...base,
        lamp: failure || move || copied ? state : (lamp ?? state),
        sentence: failed
          ? words.areaDatabaseCopyFailed(target)
          : move
            ? words.areaDatabaseMoving(target)
            : copied
              ? words.areaDatabaseCopiedOut(copied.to, when(copied.at))
              : words.areaDatabase(kind),
        facts: [
          [words.factWhere, place || kind],
          [words.factConnections, /^SQLite\b/.test(shown) ? words.connectionsOne : words.upTo(pool)],
          ...(move
            ? ([
                [
                  words.factCopy,
                  move.phase === 'copied'
                    ? words.copyReady
                    : move.phase === 'failed'
                      ? words.copyFailedShort
                      : words.moveCopying(move.rows, move.total),
                ],
              ] as const)
            : // Where nothing would start jukecord again, a move is done by hand: said before one is begun (its sheet
              // says how), where the page let every row be copied and then could not switch.
              view.restart.refusal !== null && setting?.locked === null
              ? ([[words.factMove, words.moveByHandFact]] as const)
              : []),
        ],
        key:
          setting?.locked !== null && setting?.locked !== undefined
            ? { words: words.setDetails, opens: 'details' }
            : { words: move ? words.moveContinue : words.move, opens: 'change' },
      };
    }
    case 'cache': {
      const cache = named('JUKECORD_CACHE_URL');
      const bus = named('JUKECORD_BUS_URL');
      const where = cache?.shown ?? 'memory';
      const memory = where === 'memory';
      return {
        ...base,
        lamp,
        sentence: memory ? words.areaCacheMemory : words.areaCacheServer(hostOf(where)),
        // What it holds, in words (its key prefix, a word for servers, is in the details).
        facts: [
          [words.factHolds, words.cacheHolds],
          [words.factBus, bus?.set && bus.shown ? hostOf(bus.shown) : words.busNone],
        ],
        key: cache?.locked ? { words: words.setDetails, opens: 'details' } : { words: words.keyCache, opens: 'change' },
      };
    }
    case 'authorities': {
      const authorities = view.authorities;
      const count = authorities.certificates.length;
      const state: Lamp | null = authorities.problem
        ? { tone: 'bad', word: words.lampUnreadable }
        : authorities.pending
          ? { tone: 'pause', word: words.lampWaits }
          : null;
      // The first two certificates, each by its own name and until when it is good.
      const facts = authorities.certificates.slice(0, 2).map((certificate): readonly [string, string] => {
        const until = new Date(certificate.validTo);
        const day = words.dayOf(until.getMonth() + 1, until.getDate(), String(until.getFullYear()));
        return [
          commonName(certificate.subject),
          until.getTime() < Date.now() ? words.caExpired(day) : words.caUntil(day),
        ];
      });
      return {
        ...base,
        lamp: state,
        sentence:
          authorities.file === null || count === 0
            ? words.areaCaNone
            : authorities.source === 'environment'
              ? words.areaCaEnvironment(count)
              : words.areaCaSaved(count),
        // With none of the host's own: what the authorities are trusted for (the sentence says which are).
        facts: facts.length > 0 ? facts : [[words.factUsedFor, words.caUsedFor]],
        key:
          authorities.locked !== null
            ? { words: words.keyCaSee, opens: 'details' }
            : { words: authorities.source === 'saved' ? words.keyCaChange : words.caAdd, opens: 'change' },
      };
    }
    case 'media': {
      return {
        ...base,
        lamp,
        sentence: words.areaMedia(textOf(named, 'JUKECORD_QUEUE_MAX') ?? '', said('JUKECORD_TRACK_MAX')),
        facts: [
          [words.factMediaCache, said('JUKECORD_CACHE_MAX')],
          [words.factLyrics, isOn(named('JUKECORD_LYRICS')) ? words.stateOn : words.stateOff],
          [words.factLinks, said('JUKECORD_LINK_SERVICES')],
        ],
        key: { words: words.keyMedia, opens: 'change' },
      };
    }
    case 'backups': {
      const at = named('JUKECORD_BACKUP_AT');
      const time = textOf(named, 'JUKECORD_BACKUP_AT') ?? '';
      const on = Boolean(at) && time !== '' && time !== at?.off;
      const folder = `${(textOf(named, 'JUKECORD_DATA_DIR') ?? '').replace(/\/+$/, '')}/backups`;
      return {
        ...base,
        lamp: lamp ?? (on ? { tone: 'play', word: words.lampOn } : { tone: 'idle', word: words.lampOff }),
        sentence: on ? words.areaBackupsOn(time) : words.areaBackupsOff,
        facts: [
          [words.factKept, words.keptNewest(Number(textOf(named, 'JUKECORD_BACKUP_KEEP') ?? 0))],
          [words.factFolder, folder],
        ],
        key: { words: on ? words.keyBackupsChange : words.keyBackupsOn, opens: 'change' },
      };
    }
    case 'logging': {
      const level = textOf(named, 'JUKECORD_LOG_LEVEL') ?? 'info';
      const token = named('JUKECORD_METRICS_TOKEN');
      return {
        ...base,
        lamp,
        sentence: words.areaLogging[level] ?? words.areaLogging.info ?? '',
        facts: [
          [
            words.factLogFiles,
            words.logFiles(Number(textOf(named, 'JUKECORD_LOG_FILES') ?? 0), said('JUKECORD_LOG_MAX')),
          ],
          [words.factConsole, said('JUKECORD_LOG_FORMAT')],
          [words.factMetrics, token?.set ? words.metricsToken : words.metricsNearby],
        ],
        key: { words: words.keyLogging, opens: 'change' },
      };
    }
    case 'services': {
      const edges = view.services.filter((service) => service.role === 'edge').length;
      const down = view.services.filter((service) => service.ready === false).length;
      return {
        ...base,
        lamp:
          down > 0
            ? { tone: 'bad', word: words.lampNotReady(down) }
            : view.services.length > 0
              ? { tone: 'play', word: words.setReady }
              : null,
        sentence: words.areaServices(edges),
        facts: [],
        key: { words: words.keyServices, opens: 'details' },
      };
    }
  }
}

// ---- the bot -----------------------------------------------------------------------------------------------------

/**
 * The bot's ID a token carries, or null when it is not written as a bot's token. A bot's token is three parts with
 * dots between them, the first the bot's ID (its digits) in base 64, so it is read here without asking Discord.
 */
export function botIdOf(token: string): string | null {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts.some((part) => part === '')) return null;
  try {
    // Base 64 of the web's alphabet, padded as atob wants it.
    const first = parts[0] ?? '';
    const padded = first
      .replaceAll('-', '+')
      .replaceAll('_', '/')
      .padEnd(Math.ceil(first.length / 4) * 4, '=');
    const id = atob(padded);
    // A Discord ID: a snowflake of 17 to 20 digits.
    return /^\d{17,20}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

// What jukecord needs of a server, as Discord counts its permissions: View Channels, Connect and Speak.
const BOT_PERMISSIONS = 2 ** 10 + 2 ** 20 + 2 ** 21;

/** The address that adds the bot to a server: its ID, its scopes (the bot, its slash commands) and its permissions. */
export function inviteAddress(id: string): string {
  const query = new URLSearchParams({
    client_id: id,
    scope: 'bot applications.commands',
    permissions: String(BOT_PERMISSIONS),
  });
  return `https://discord.com/oauth2/authorize?${query}`;
}

/**
 * The Developer Portal's page where an application lists its OAuth2 redirects: the application's own while its ID
 * reads as one (a snowflake), else the list of the host's applications to choose it from.
 */
export function oauthPortal(id: string | null): string {
  const trimmed = id?.trim() ?? '';
  return /^\d{17,20}$/.test(trimmed)
    ? `https://discord.com/developers/applications/${trimmed}/oauth2`
    : 'https://discord.com/developers/applications';
}

/** A certificate's own name: its CN, else its whole subject. */
export function commonName(subject: string): string {
  return /(?:^|,\s*)CN=([^,]+)/.exec(subject)?.[1]?.trim() ?? subject;
}

// ---- the steps of a change ---------------------------------------------------------------------------------------

/** A page of fields: its step's name, the settings it asks for, and the ones behind "More settings". */
export interface FieldsPage {
  readonly step: string;
  readonly fields: readonly string[];
  readonly more: readonly string[];
}

/** One choice of a change's first page: a big card, and what follows it. */
export interface Choice {
  readonly id: string;
  readonly name: string;
  readonly hint: string;
  /** A word on the card of what it is now (On, Off, In use), or null. */
  readonly state: string | null;
  /** The values choosing it sets, as written (null: back to the default). */
  readonly sets: Readonly<Record<string, string | null>>;
  /** Its pages of fields (none: straight to the check). */
  readonly pages: readonly FieldsPage[];
  /** The test its check runs, besides the rules (the shared cache's, a way of logging in's). */
  readonly test: 'cache' | 'discord-login' | 'sso' | 'directory' | null;
  /** What turns it off, for a way of logging in that is on (its key on its page). */
  readonly offSets: Readonly<Record<string, string | null>> | null;
  /** The way's own name on that key, where the card's name alone would read as something else (null: the card's). */
  readonly offName: string | null;
  /** Settings that must hold a value once it is chosen (a bot's token, a server's address). */
  readonly required: readonly string[];
  /** Whether it is what is in use now (chosen already when the page opens). */
  readonly current: boolean;
  /** Why it cannot be chosen here (the environment sets what it would change), or null. */
  readonly locked: string | null;
}

/** A change of an area: its first page's question and choices (none: it starts at its fields). */
export interface ChangeFlow {
  readonly area: AreaId;
  readonly step: string | null;
  readonly question: string | null;
  readonly choices: readonly Choice[];
}

// A choice with what most have: no test, nothing required, nothing to turn off, not locked.
function choice(fields: Partial<Choice> & Pick<Choice, 'id' | 'name' | 'hint' | 'pages'>): Choice {
  return {
    state: null,
    sets: {},
    test: null,
    offSets: null,
    offName: null,
    required: [],
    current: false,
    locked: null,
    ...fields,
  };
}

/** The change of one setting alone (a row of the details): its field, then the check. */
export function oneSetting(area: AreaId, name: string, words: Words): ChangeFlow {
  return {
    area,
    step: null,
    question: null,
    choices: [choice({ id: 'one', name: '', hint: '', pages: [{ step: words.stepChange, fields: [name], more: [] }] })],
  };
}

/**
 * The steps of an area's change, from what is in use now. Null for an area whose changes take a flow of their own.
 * `bot`, the ID of the bot jukecord is connected as: the application a Discord login usually takes too.
 */
export function flowOf(
  view: HostSettingsView,
  area: AreaId,
  words: Words,
  lang: Lang,
  bot: string | null = null,
): ChangeFlow | null {
  const named: Named = (name) => view.settings.find((setting) => setting.name === name);
  // Why a choice cannot be made: a setting it changes that the environment sets to something else.
  const lockedBy = (sets: Readonly<Record<string, string | null>>): string | null => {
    for (const [name, value] of Object.entries(sets)) {
      const setting = named(name);
      if (!setting?.locked) continue;
      const now = setting.value ?? setting.default;
      if ((value ?? setting.default) !== now) return lockWords(setting, words);
    }
    return null;
  };
  const said = (name: string) => {
    const setting = named(name);
    return setting ? nowWords(setting, words, lang, named) : '';
  };
  // The fields of the server and the network that every way of reaching it shares, behind More settings.
  const network = ['JUKECORD_HOST', 'JUKECORD_PUBLISHED_PORT', 'JUKECORD_LIVE_MAX'];
  switch (area) {
    case 'server': {
      const address = textOf(named, 'JUKECORD_PUBLIC_URL');
      const proxy = (textOf(named, 'JUKECORD_TRUST_PROXY') ?? 'false').trim();
      const behind = !/^(false)?$/i.test(proxy);
      const alone = loopback(view.published?.address ?? textOf(named, 'JUKECORD_HOST') ?? '');
      const local = { JUKECORD_PUBLIC_URL: null, JUKECORD_TRUST_PROXY: 'false' };
      const open = { JUKECORD_TRUST_PROXY: 'false' };
      return {
        area,
        step: words.stepHow,
        question: words.askServer,
        choices: [
          choice({
            id: 'local',
            // Where Docker Compose publishes it on this machine alone (its default), it says so, and what opens it: no
            // setting of this page does.
            name: alone ? words.chooseHere : words.chooseLocal,
            hint: alone && view.published ? words.chooseHereHint : words.chooseLocalHint,
            sets: local,
            pages: [{ step: words.stepNetwork, fields: ['JUKECORD_PORT'], more: network }],
            current: !address && !behind,
            locked: lockedBy(local),
          }),
          choice({
            id: 'public',
            name: words.choosePublic,
            hint: words.choosePublicHint,
            sets: open,
            pages: [{ step: words.stepAddress, fields: ['JUKECORD_PUBLIC_URL', 'JUKECORD_PORT'], more: network }],
            required: ['JUKECORD_PUBLIC_URL'],
            current: Boolean(address) && !behind,
            locked: lockedBy(open),
          }),
          choice({
            id: 'proxy',
            name: words.chooseProxy,
            hint: words.chooseProxyHint,
            // One proxy in front, the usual, when there was none: the field says how many or which.
            sets: behind ? {} : { JUKECORD_TRUST_PROXY: '1' },
            pages: [
              {
                step: words.stepAddress,
                fields: ['JUKECORD_PUBLIC_URL', 'JUKECORD_TRUST_PROXY', 'JUKECORD_PORT'],
                more: network,
              },
            ],
            required: ['JUKECORD_PUBLIC_URL'],
            current: behind,
            locked: behind ? null : lockedBy({ JUKECORD_TRUST_PROXY: '1' }),
          }),
        ],
      };
    }
    case 'discord': {
      const token = named('JUKECORD_DISCORD_TOKEN');
      const browsers = { JUKECORD_DISCORD_TOKEN: null };
      const bot = choice({
        id: 'bot',
        name: words.chooseBot,
        hint: words.chooseBotHint,
        // The token first; how long the bot stays alone in a voice channel is seldom changed.
        pages: [{ step: words.stepToken, fields: ['JUKECORD_DISCORD_TOKEN'], more: ['JUKECORD_VOICE_IDLE'] }],
        required: ['JUKECORD_DISCORD_TOKEN'],
        current: Boolean(token?.set),
        locked: null,
      });
      // No bot yet (a new jukecord): straight to its token, the first thing a host sets up; nothing to choose.
      if (!token?.set) return { area, step: null, question: null, choices: [bot] };
      return {
        area,
        step: words.stepWhere,
        question: words.askDiscord,
        choices: [
          bot,
          choice({
            id: 'browsers',
            name: words.chooseBrowsers,
            hint: words.chooseBrowsersHint,
            sets: browsers,
            pages: [],
            locked: token.locked ? lockWords(token, words) : null,
          }),
        ],
      };
    }
    case 'logins': {
      const on = (name: string) => Boolean(textOf(named, name));
      // What turns a way that is on off: every value of its part saved here, put back to its default. jukecord takes a
      // way's settings back only together (an identity provider's address alone, its client left, is refused), and
      // nothing turns off here a way whose address the environment sets (that is changed in the environment).
      const offOf = (part: string, key: string): Record<string, null> | null => {
        if (!on(key) || named(key)?.locked) return null;
        const saved = view.settings.filter(
          (setting) =>
            setting.part === part &&
            setting.locked === null &&
            setting.source === 'saved' &&
            (!setting.secret || setting.set),
        );
        // Nothing of it saved here: nothing here turns it off.
        return saved.length > 0 ? Object.fromEntries(saved.map((setting) => [setting.name, null])) : null;
      };
      // The bot's application is the one a Discord login usually takes: its ID put in as typed where the login has
      // none yet and the page may set it (the host types another over it), so the host copies only the secret.
      const clientId = named('JUKECORD_DISCORD_CLIENT_ID');
      const botApplication =
        bot && clientId && !clientId.locked && !textOf(named, clientId.name) ? { [clientId.name]: bot } : {};
      return {
        area,
        step: words.stepWay,
        question: words.askLogins,
        choices: [
          choice({
            id: 'discord-login',
            name: words.chooseDiscordLogin,
            hint: words.chooseDiscordLoginHint,
            state: on('JUKECORD_DISCORD_CLIENT_ID') ? words.stateOn : words.stateOff,
            sets: botApplication,
            pages: [
              {
                step: words.stepApplication,
                fields: ['JUKECORD_DISCORD_CLIENT_ID', 'JUKECORD_DISCORD_CLIENT_SECRET'],
                more: [],
              },
            ],
            test: 'discord-login',
            offSets: offOf('discord-login', 'JUKECORD_DISCORD_CLIENT_ID'),
            // "Turn off Discord" read as stopping the bot, on a page whose Discord tile is the bot.
            offName: words.discordLogin,
            required: ['JUKECORD_DISCORD_CLIENT_ID', 'JUKECORD_DISCORD_CLIENT_SECRET'],
          }),
          choice({
            id: 'sso',
            name: words.chooseSso,
            hint: words.chooseSsoHint,
            state: on('JUKECORD_OIDC_ISSUER') ? words.stateOn : words.stateOff,
            pages: [
              {
                step: words.stepProvider,
                fields: [
                  'JUKECORD_OIDC_ISSUER',
                  'JUKECORD_OIDC_CLIENT_ID',
                  'JUKECORD_OIDC_CLIENT_SECRET',
                  'JUKECORD_OIDC_ADMIN_GROUPS',
                  'JUKECORD_OIDC_CONTROL_GROUPS',
                  'JUKECORD_OIDC_READ_GROUPS',
                ],
                more: [
                  'JUKECORD_OIDC_SCOPES',
                  'JUKECORD_OIDC_GROUPS_CLAIM',
                  'JUKECORD_OIDC_LABEL',
                  'JUKECORD_OIDC_DISCORD_CLAIM',
                ],
              },
            ],
            test: 'sso',
            offSets: offOf('sso', 'JUKECORD_OIDC_ISSUER'),
            required: ['JUKECORD_OIDC_ISSUER', 'JUKECORD_OIDC_CLIENT_ID'],
          }),
          choice({
            id: 'directory',
            name: words.chooseDirectory,
            hint: words.chooseDirectoryHint,
            state: on('JUKECORD_LDAP_URL') ? words.stateOn : words.stateOff,
            pages: [
              {
                step: words.stepDirectory,
                fields: [
                  'JUKECORD_LDAP_URL',
                  'JUKECORD_LDAP_BIND_DN',
                  'JUKECORD_LDAP_BIND_PASSWORD',
                  'JUKECORD_LDAP_BASE_DN',
                ],
                more: [
                  'JUKECORD_LDAP_STARTTLS',
                  'JUKECORD_LDAP_CA_FILE',
                  'JUKECORD_LDAP_TIMEOUT',
                  'JUKECORD_LDAP_LABEL',
                ],
              },
              {
                step: words.stepGroups,
                fields: ['JUKECORD_LDAP_ADMIN_GROUPS', 'JUKECORD_LDAP_CONTROL_GROUPS', 'JUKECORD_LDAP_READ_GROUPS'],
                more: [
                  'JUKECORD_LDAP_USER_FILTER',
                  'JUKECORD_LDAP_GROUP_FILTER',
                  'JUKECORD_LDAP_GROUP_BASE_DN',
                  'JUKECORD_LDAP_NESTED_GROUPS',
                ],
              },
            ],
            test: 'directory',
            offSets: offOf('directory', 'JUKECORD_LDAP_URL'),
            required: ['JUKECORD_LDAP_URL', 'JUKECORD_LDAP_BASE_DN'],
          }),
        ],
      };
    }
    case 'cache': {
      const cache = named('JUKECORD_CACHE_URL');
      const memory = (cache?.shown ?? 'memory') === 'memory';
      const back = { JUKECORD_CACHE_URL: null };
      return {
        area,
        step: words.stepKept,
        question: words.askCache,
        choices: [
          choice({
            id: 'memory',
            name: words.chooseMemory,
            hint: words.chooseMemoryHint,
            sets: memory ? {} : back,
            pages: [],
            current: memory,
            locked: memory ? null : lockedBy(back),
          }),
          choice({
            id: 'server',
            name: words.chooseCacheServer,
            hint: words.chooseCacheServerHint,
            pages: [{ step: words.stepServer, fields: ['JUKECORD_CACHE_URL'], more: ['JUKECORD_KEY_PREFIX'] }],
            test: 'cache',
            required: ['JUKECORD_CACHE_URL'],
            current: !memory,
          }),
        ],
      };
    }
    case 'media': {
      return {
        area,
        step: words.stepWhat,
        question: words.askMedia,
        choices: [
          choice({
            id: 'limits',
            name: words.chooseLimits,
            hint: words.chooseLimitsHint(
              textOf(named, 'JUKECORD_QUEUE_MAX') ?? '',
              said('JUKECORD_TRACK_MAX'),
              said('JUKECORD_CACHE_MAX'),
            ),
            pages: [
              {
                step: words.stepLimits,
                fields: ['JUKECORD_QUEUE_MAX', 'JUKECORD_TRACK_MAX', 'JUKECORD_CACHE_MAX', 'JUKECORD_REST_AFTER'],
                more: ['JUKECORD_FETCH_TIMEOUT', 'JUKECORD_PREFETCH'],
              },
            ],
          }),
          choice({
            id: 'sources',
            name: words.chooseSources,
            hint: words.chooseSourcesHint(
              isOn(named('JUKECORD_LYRICS')) ? words.stateOn : words.stateOff,
              said('JUKECORD_LINK_SERVICES'),
            ),
            pages: [
              {
                step: words.stepSources,
                fields: [
                  'JUKECORD_LYRICS',
                  'JUKECORD_LINK_SERVICES',
                  'JUKECORD_SPOTIFY_CLIENT_ID',
                  'JUKECORD_SPOTIFY_CLIENT_SECRET',
                ],
                more: [],
              },
            ],
          }),
          choice({
            id: 'fetching',
            name: words.chooseFetching,
            hint: words.chooseFetchingHint,
            pages: [
              {
                step: words.stepFetching,
                fields: [
                  'JUKECORD_ALLOW_PRIVATE_ADDRESSES',
                  'JUKECORD_YTDLP_COOKIES',
                  'JUKECORD_YTDLP',
                  'JUKECORD_FFMPEG',
                ],
                more: [],
              },
            ],
          }),
        ],
      };
    }
    case 'backups': {
      const at = named('JUKECORD_BACKUP_AT');
      const time = textOf(named, 'JUKECORD_BACKUP_AT') ?? '';
      const on = time !== '' && time !== at?.off;
      const off = { JUKECORD_BACKUP_AT: at?.off ?? 'off' };
      return {
        area,
        step: words.stepWhen,
        question: words.askBackups,
        choices: [
          choice({
            id: 'daily',
            name: words.chooseDaily,
            hint: words.chooseDailyHint,
            // A time filled in when there was none: four in the morning, the quiet hour the field suggests.
            sets: on ? {} : { JUKECORD_BACKUP_AT: '04:00' },
            pages: [{ step: words.stepTime, fields: ['JUKECORD_BACKUP_AT', 'JUKECORD_BACKUP_KEEP'], more: [] }],
            current: on,
            locked: on ? null : lockedBy({ JUKECORD_BACKUP_AT: '04:00' }),
          }),
          choice({
            id: 'off',
            name: words.chooseBackupsOff,
            hint: words.chooseBackupsOffHint,
            sets: on ? off : {},
            pages: [],
            current: !on,
            locked: on ? lockedBy(off) : null,
          }),
        ],
      };
    }
    case 'logging': {
      const level = textOf(named, 'JUKECORD_LOG_LEVEL') ?? 'info';
      const files: FieldsPage = {
        step: words.stepFiles,
        fields: ['JUKECORD_LOG_FORMAT', 'JUKECORD_LOG_MAX', 'JUKECORD_LOG_FILES', 'JUKECORD_METRICS_TOKEN'],
        more: [],
      };
      return {
        area,
        step: words.stepLevel,
        question: words.askLogging,
        choices: (['debug', 'info', 'warn', 'error'] as const).map((each) => {
          const sets = each === level ? {} : { JUKECORD_LOG_LEVEL: each };
          return choice({
            id: each,
            name: words.levelNames[each] ?? each,
            hint: words.levelHints[each] ?? '',
            sets,
            pages: [files],
            current: each === level,
            locked: lockedBy(sets),
          });
        }),
      };
    }
    default:
      // The database moves through its own steps, the authorities take a file, the services are only shown.
      return null;
  }
}

/**
 * Where a locked setting's value comes from, in words. In a split, a setting each edge reads from its own environment
 * says so, and whose value it shows: the edge that answered (`edge`, its run's name).
 */
export function lockWords(setting: HostSetting, words: Words, edge: string | null = null): string {
  const whose = setting.service === 'edge' && edge ? `\u00a0· ${words.setEdgeValue(edge)}` : '';
  if (setting.service === 'edge')
    return `${setting.locked === 'environment' ? words.setByEdgeEnv(setting.variable ?? setting.name) : words.setByEdge}${whose}`;
  return setting.locked === 'environment'
    ? words.setByEnv(setting.variable ?? setting.name)
    : setting.locked === 'split'
      ? words.setBySplit
      : words.setAtStart;
}

/** A draft's value of a setting as the page holds it now: typed, or as saved. */
export function draftText(setting: HostSetting, draft: ReadonlyMap<string, string | null>): string | null {
  if (draft.has(setting.name)) return draft.get(setting.name) ?? null;
  return setting.value ?? setting.default;
}

/**
 * Puts a value into a draft: a change when it differs from what is saved now, none when it is the same (a value put
 * back as it was is no change, and a sheet holding only such values asks nothing when it closes). A value that is the
 * default's own (a switch flipped back, the level that is the default chosen, the default's number typed) is the
 * default, never a saved copy of it: a saved value goes back to its default, as `jukecord settings reset` and the API's
 * DELETE do, and follows the default from then on.
 */
export function setDraft(
  draft: Map<string, string | null>,
  setting: HostSetting,
  value: string | null | undefined,
): void {
  // Undefined: back to what is saved.
  if (value === undefined) {
    draft.delete(setting.name);
    return;
  }
  // A value the environment sets is not changed here: only a value saved under it can be taken away (null).
  if (setting.locked) {
    if (value === null && setting.savedUnder) draft.set(setting.name, null);
    else draft.delete(setting.name);
    return;
  }
  // A secret is a change once anything is typed, or once it is removed while set.
  if (setting.secret) {
    if (value === null && !setting.set) draft.delete(setting.name);
    else draft.set(setting.name, value);
    return;
  }
  const now = setting.value ?? setting.default;
  // The default's own value, written or chosen: the default itself (below).
  const back = value === null || sameText(setting, value, setting.default);
  // Back to the default where the default is what holds now: nothing changes.
  if (back) {
    if (setting.source !== 'saved') draft.delete(setting.name);
    else draft.set(setting.name, null);
    return;
  }
  if (sameText(setting, value, now)) draft.delete(setting.name);
  else draft.set(setting.name, value);
}

// Whether two texts of a setting hold the same value ("5m" and "300s", "2GiB" and "2048MiB", a list in any spacing).
function sameText(setting: HostSetting, a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  const left = a.trim();
  const right = b.trim();
  if (left === right) return true;
  try {
    if (setting.kind === 'duration') return parseDuration(left) === parseDuration(right);
    if (setting.kind === 'size') return parseSize(left) === parseSize(right);
  } catch {
    return false;
  }
  if (setting.kind === 'boolean') return left.toLowerCase() === right.toLowerCase();
  if (setting.kind === 'list') return itemsOf(setting, left).join('\n') === itemsOf(setting, right).join('\n');
  return false;
}

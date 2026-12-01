/**
 * The settings page's reasoning (panel/src/views/settings-model.ts), without a browser: the words a change is said in
 * before it is saved (On and Off, units, the default named), Enter pressing a sheet's main key and never a word an
 * input method is still making, the question before leaving changes behind, a change that is no change, the checks a
 * value passes before it is saved, the bot's token read without asking Discord, and each area's tile on a new
 * jukecord. The 0.4.0 page said "false → true" and "in use: false", lost what was typed when the host left, and saved
 * nothing on Enter.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HostSetting, HostSettingsView, Status } from '../../panel/src/api.ts';
import { words } from '../../panel/src/i18n.ts';
import {
  areasOf,
  botIdOf,
  changeLines,
  fieldsTitle,
  flowOf,
  inviteAddress,
  leaveAnswer,
  oauthPortal,
  partsLine,
  placeholderOf,
  requiredChecks,
  ruleChecks,
  runningWords,
  savedUnderWords,
  setDraft,
  setNameOf,
  staleConflict,
  submitsOnEnter,
  summaryOf,
  turnsOff,
  valueWords,
} from '../../panel/src/views/settings-model.ts';
import { GROUPS, SETTINGS } from '../../src/settings/definitions.ts';

// Where a no-break space stands in the panel's words (they keep a number with its unit), a plain one, to compare.
const plain = (text: string | null) => (text ?? '').replaceAll(' ', ' ');

// Each setting as the API shows it on a new jukecord: its default, nothing saved, nothing set by the environment but
// what only the environment sets.
function freshSettings(): HostSetting[] {
  return SETTINGS.filter((setting) => setting.panel !== false).map((setting) => ({
    name: setting.name,
    group: setting.group,
    part: setting.part ?? null,
    kind: setting.kind,
    label: setting.label,
    help: setting.help,
    default: setting.default,
    defaultNote: setting.defaultNote ?? null,
    min: setting.min ?? null,
    max: setting.max ?? null,
    choices: setting.choices ? [...setting.choices] : null,
    separator: setting.separator ?? null,
    off: setting.off ?? null,
    words: setting.words ? [...setting.words] : null,
    maxLength: setting.maxLength ?? null,
    applies: setting.applies,
    bootstrap: setting.layer === 'bootstrap',
    secret: setting.secret === true,
    roles: [...setting.roles],
    value: setting.secret ? null : setting.default,
    set: !setting.secret && setting.default !== null,
    // The database's address and the shared cache say where they are, never who.
    shown:
      setting.name === 'JUKECORD_DATABASE_URL'
        ? 'SQLite (/data/jukecord.db)'
        : setting.name === 'JUKECORD_CACHE_URL'
          ? 'memory'
          : null,
    source: 'default',
    variable: null,
    editable: setting.layer !== 'environment',
    locked: setting.layer === 'environment' ? 'start' : null,
    revision: 0,
    pending: false,
    running: null,
    refused: null,
  }));
}

// The page's answer on a new jukecord: one process, browser only, SQLite in the data folder, login links alone.
function freshView(): HostSettingsView {
  return {
    groups: GROUPS.map((group) => ({
      id: group.id,
      label: group.label,
      ...(group.parts ? { parts: group.parts.map((part) => ({ id: part.id, label: part.label })) } : {}),
    })),
    settings: freshSettings(),
    restart: { pending: [], supervisor: 'docker', refusal: null },
    role: 'all',
    strays: [],
    move: { state: null, lastFailure: null },
    services: [],
    authorities: {
      file: null,
      source: 'default',
      variable: null,
      locked: null,
      kept: false,
      certificates: [],
      problem: null,
      pending: false,
      inUse: 0,
      revision: 0,
    },
  };
}

// A setting of a view by its name (the tests name only settings that are there).
function setting(view: HostSettingsView, name: string): HostSetting {
  const found = view.settings.find((each) => each.name === name);
  assert.ok(found, `${name} is a setting`);
  return found;
}

const STATUS: Status = {
  version: '0.4.1',
  discord: false,
  mode: 'browser-only',
  uptimeMs: 1000,
  login: { discord: false },
  lyrics: true,
};

describe('a value in words', () => {
  it('says yes or no as On and Off in both languages, whatever words the setting is written with', () => {
    const view = freshView();
    for (const [name, yes, no] of [
      ['JUKECORD_LYRICS', 'on', 'off'],
      ['JUKECORD_LDAP_STARTTLS', 'yes', 'no'],
      ['JUKECORD_ALLOW_PRIVATE_ADDRESSES', 'true', 'false'],
    ] as const) {
      const each = setting(view, name);
      assert.equal(valueWords(each, yes, words('en'), 'en'), 'On');
      assert.equal(valueWords(each, no, words('en'), 'en'), 'Off');
      assert.equal(valueWords(each, yes, words('ko'), 'ko'), '켜짐');
      assert.equal(valueWords(each, no, words('ko'), 'ko'), '꺼짐');
    }
  });

  it('says a size and a duration in their units, a choice by its name and an off duration as Off', () => {
    const view = freshView();
    assert.equal(plain(valueWords(setting(view, 'JUKECORD_CACHE_MAX'), '2GiB', words('en'), 'en')), '2 GiB');
    assert.equal(plain(valueWords(setting(view, 'JUKECORD_CACHE_MAX'), '512MiB', words('ko'), 'ko')), '512MiB');
    assert.equal(plain(valueWords(setting(view, 'JUKECORD_TRACK_MAX'), '3h', words('en'), 'en')), '3 h');
    assert.equal(plain(valueWords(setting(view, 'JUKECORD_VOICE_IDLE'), '300', words('ko'), 'ko')), '5분');
    assert.equal(valueWords(setting(view, 'JUKECORD_VOICE_IDLE'), '0', words('en'), 'en'), 'Off');
    assert.equal(valueWords(setting(view, 'JUKECORD_LOG_LEVEL'), 'warn', words('en'), 'en'), 'Warnings');
    assert.equal(
      valueWords(setting(view, 'JUKECORD_LINK_SERVICES'), 'deezer, apple-music', words('en'), 'en'),
      'Deezer, Apple Music',
    );
    assert.equal(valueWords(setting(view, 'JUKECORD_LINK_SERVICES'), 'none', words('en'), 'en'), 'Off');
  });

  it('says a value in use (what the running jukecord holds) the same way, never "true" or "false"', () => {
    const view = freshView();
    assert.equal(runningWords(setting(view, 'JUKECORD_ALLOW_PRIVATE_ADDRESSES'), 'false', words('en'), 'en'), 'Off');
    assert.equal(runningWords(setting(view, 'JUKECORD_LDAP_STARTTLS'), 'true', words('ko'), 'ko'), '켜짐');
    assert.equal(plain(runningWords(setting(view, 'JUKECORD_FETCH_TIMEOUT'), '60000', words('en'), 'en')), '1 min');
    assert.equal(plain(runningWords(setting(view, 'JUKECORD_CACHE_MAX'), '536870912', words('en'), 'en')), '512 MiB');
    assert.equal(runningWords(setting(view, 'JUKECORD_REST_AFTER'), '0', words('en'), 'en'), 'Off');
  });
});

describe('the summary before a save', () => {
  it('says each change from what it was to what it becomes, in words and units, with when it applies', () => {
    const view = freshView();
    const named = (name: string) => view.settings.find((each) => each.name === name);
    const draft = new Map<string, string | null>([
      ['JUKECORD_QUEUE_MAX', '250'],
      ['JUKECORD_CACHE_MAX', '512MiB'],
      ['JUKECORD_LYRICS', 'off'],
      ['JUKECORD_ALLOW_PRIVATE_ADDRESSES', 'true'],
    ]);
    const lines = changeLines(view.settings, draft, words('en'), 'en', named);
    const said = Object.fromEntries(lines.map((line) => [line.name, `${line.from} → ${line.to}`].map(plain)));
    assert.equal(said.JUKECORD_QUEUE_MAX, '1000 → 250');
    assert.equal(said.JUKECORD_CACHE_MAX, '2 GiB → 512 MiB');
    assert.equal(said.JUKECORD_LYRICS, 'On → Off');
    assert.equal(said.JUKECORD_ALLOW_PRIVATE_ADDRESSES, 'Off → On');
    assert.deepEqual(
      lines.map((line) => [line.name, line.when]),
      [
        ['JUKECORD_QUEUE_MAX', 'now'],
        ['JUKECORD_CACHE_MAX', 'now'],
        ['JUKECORD_ALLOW_PRIVATE_ADDRESSES', 'restart'],
        ['JUKECORD_LYRICS', 'now'],
      ],
    );
    assert.doesNotMatch(lines.map((line) => `${line.from} ${line.to}`).join(' '), /true|false/);
  });

  it('names the default a saved value goes back to, in both languages', () => {
    const view = freshView();
    Object.assign(setting(view, 'JUKECORD_QUEUE_MAX'), { value: '250', source: 'saved', revision: 3 });
    const named = (name: string) => view.settings.find((each) => each.name === name);
    const draft = new Map<string, string | null>([['JUKECORD_QUEUE_MAX', null]]);
    const [english] = changeLines(view.settings, draft, words('en'), 'en', named);
    const [korean] = changeLines(view.settings, draft, words('ko'), 'ko', named);
    assert.equal(plain(`${english?.from} → ${english?.to}`), '250 → 1000 (default)');
    assert.equal(plain(`${korean?.from} → ${korean?.to}`), '250 → 1000(기본값)');
  });

  it('says of a secret only that it is set, new or removed, and of a secret address where it goes', () => {
    const view = freshView();
    Object.assign(setting(view, 'JUKECORD_METRICS_TOKEN'), { set: true, source: 'saved' });
    const named = (name: string) => view.settings.find((each) => each.name === name);
    const draft = new Map<string, string | null>([
      ['JUKECORD_DISCORD_TOKEN', 'a-made-up-token'],
      ['JUKECORD_METRICS_TOKEN', null],
      ['JUKECORD_CACHE_URL', 'redis://:made-up-password@cache.example.com:6379'],
    ]);
    const said = Object.fromEntries(
      changeLines(view.settings, draft, words('en'), 'en', named).map((line) => [
        line.name,
        `${line.from} → ${line.to}`,
      ]),
    );
    assert.equal(said.JUKECORD_DISCORD_TOKEN, 'Not set → Set');
    assert.equal(said.JUKECORD_METRICS_TOKEN, 'Set → Removed');
    assert.equal(said.JUKECORD_CACHE_URL, 'In memory → redis://cache.example.com:6379');
    assert.doesNotMatch(JSON.stringify(said), /made-up-token|made-up-password/);
  });

  it("says a secret whose default is a value of its own going back to it, and that value's words", () => {
    const view = freshView();
    // The shared cache on a server, saved here: going back puts it in memory again, which is its default.
    Object.assign(setting(view, 'JUKECORD_CACHE_URL'), {
      set: true,
      source: 'saved',
      shown: 'redis://cache.example.com:6379',
    });
    const named = (name: string) => view.settings.find((each) => each.name === name);
    const [line] = changeLines(view.settings, new Map([['JUKECORD_CACHE_URL', null]]), words('en'), 'en', named);
    assert.equal(`${line?.from} → ${line?.to}`, 'redis://cache.example.com:6379 → In memory (default)');
  });
});

describe('a change that is no change', () => {
  it('holds nothing for a value put back as it was, the same duration or size in other words, or a default kept', () => {
    const view = freshView();
    const draft = new Map<string, string | null>();
    setDraft(draft, setting(view, 'JUKECORD_QUEUE_MAX'), '1000');
    setDraft(draft, setting(view, 'JUKECORD_VOICE_IDLE'), '300s');
    setDraft(draft, setting(view, 'JUKECORD_CACHE_MAX'), '2048MiB');
    setDraft(draft, setting(view, 'JUKECORD_LYRICS'), 'ON');
    // Emptied where the default holds already: still the default.
    setDraft(draft, setting(view, 'JUKECORD_PORT'), null);
    assert.equal(draft.size, 0);
    setDraft(draft, setting(view, 'JUKECORD_QUEUE_MAX'), '250');
    setDraft(draft, setting(view, 'JUKECORD_LINK_SERVICES'), 'deezer,spotify');
    assert.deepEqual([...draft.keys()], ['JUKECORD_QUEUE_MAX', 'JUKECORD_LINK_SERVICES']);
    // Typed back: no change again.
    setDraft(draft, setting(view, 'JUKECORD_QUEUE_MAX'), '1000');
    assert.deepEqual([...draft.keys()], ['JUKECORD_LINK_SERVICES']);
  });

  it('takes a value set by hand to its default as the default itself, for every kind, never a saved copy', () => {
    const view = freshView();
    // Saved here, each away from its default: a switch, a guarded switch, a choice, a list of a few words, a
    // duration, a number, a time that can be off, the proxies in front.
    const saved: Record<string, string> = {
      JUKECORD_LYRICS: 'off',
      JUKECORD_ALLOW_PRIVATE_ADDRESSES: 'true',
      JUKECORD_LOG_FORMAT: 'json',
      JUKECORD_LINK_SERVICES: 'deezer',
      JUKECORD_VOICE_IDLE: '10m',
      JUKECORD_QUEUE_MAX: '250',
      JUKECORD_BACKUP_AT: '04:00',
      JUKECORD_TRUST_PROXY: '1',
    };
    for (const [name, value] of Object.entries(saved)) Object.assign(setting(view, name), { value, source: 'saved' });
    // Each set back to its default's own value, in the words a control writes it with.
    const draft = new Map<string, string | null>();
    const byHand: Record<string, string> = {
      JUKECORD_LYRICS: 'on',
      JUKECORD_ALLOW_PRIVATE_ADDRESSES: 'false',
      JUKECORD_LOG_FORMAT: 'text',
      JUKECORD_LINK_SERVICES: 'deezer, spotify, apple-music',
      JUKECORD_VOICE_IDLE: '300s',
      JUKECORD_QUEUE_MAX: '1000',
      JUKECORD_BACKUP_AT: 'off',
      JUKECORD_TRUST_PROXY: 'false',
    };
    for (const [name, value] of Object.entries(byHand)) setDraft(draft, setting(view, name), value);
    // Every one goes back to the default (what the API's DELETE does), none is saved as a copy of it.
    assert.deepEqual(Object.fromEntries(draft), Object.fromEntries(Object.keys(saved).map((name) => [name, null])));
    // And the summary says so, with the default in words.
    const named = (name: string) => view.settings.find((each) => each.name === name);
    const said = Object.fromEntries(
      changeLines(view.settings, draft, words('en'), 'en', named).map((line) => [line.name, plain(line.to)]),
    );
    assert.equal(said.JUKECORD_LYRICS, 'On (default)');
    assert.equal(said.JUKECORD_ALLOW_PRIVATE_ADDRESSES, 'Off (default)');
    assert.equal(said.JUKECORD_LOG_FORMAT, 'Text (default)');
    assert.equal(said.JUKECORD_VOICE_IDLE, '5 min (default)');
    assert.equal(said.JUKECORD_TRUST_PROXY, 'None (default)');
  });

  it('holds a saved value going back to its default, and a secret typed or removed', () => {
    const view = freshView();
    Object.assign(setting(view, 'JUKECORD_BACKUP_KEEP'), { value: '14', source: 'saved' });
    Object.assign(setting(view, 'JUKECORD_METRICS_TOKEN'), { set: true, source: 'saved' });
    const draft = new Map<string, string | null>();
    setDraft(draft, setting(view, 'JUKECORD_BACKUP_KEEP'), null);
    setDraft(draft, setting(view, 'JUKECORD_METRICS_TOKEN'), null);
    setDraft(draft, setting(view, 'JUKECORD_DISCORD_TOKEN'), 'a-made-up-token');
    // A secret not set, removed: nothing to remove.
    setDraft(draft, setting(view, 'JUKECORD_SPOTIFY_CLIENT_SECRET'), null);
    assert.deepEqual(Object.fromEntries(draft), {
      JUKECORD_BACKUP_KEEP: null,
      JUKECORD_METRICS_TOKEN: null,
      JUKECORD_DISCORD_TOKEN: 'a-made-up-token',
    });
  });
});

describe("a value saved under the environment's", () => {
  it('says it, takes it away alone at once, and changes nothing the environment sets', () => {
    const view = freshView();
    const named = (name: string) => view.settings.find((each) => each.name === name);
    // The log's level set by the environment (debug), with "warn" saved here under it; a secret saved under its own.
    Object.assign(setting(view, 'JUKECORD_LOG_LEVEL'), {
      value: 'debug',
      source: 'environment',
      variable: 'JUKECORD_LOG_LEVEL',
      locked: 'environment',
      editable: false,
      savedUnder: { value: 'warn' },
    });
    Object.assign(setting(view, 'JUKECORD_METRICS_TOKEN'), {
      set: true,
      source: 'environment',
      locked: 'environment',
      editable: false,
      savedUnder: { value: null },
    });
    const level = setting(view, 'JUKECORD_LOG_LEVEL');
    assert.equal(plain(savedUnderWords(level, words('en'), 'en')), 'saved Warnings, hidden by the environment');
    assert.equal(plain(savedUnderWords(level, words('ko'), 'ko')), '저장한 값 경고, 환경 변수에 가려짐');
    // A secret's saved value is never said.
    assert.equal(
      savedUnderWords(setting(view, 'JUKECORD_METRICS_TOKEN'), words('en'), 'en'),
      words('en').setSavedUnderSecret,
    );
    assert.equal(savedUnderWords(setting(view, 'JUKECORD_QUEUE_MAX'), words('en'), 'en'), null);
    // The environment's value is not changed here: only the value under it is taken away (null).
    const draft = new Map<string, string | null>();
    setDraft(draft, level, 'info');
    assert.equal(draft.size, 0);
    setDraft(draft, level, null);
    setDraft(draft, setting(view, 'JUKECORD_METRICS_TOKEN'), null);
    assert.deepEqual(Object.fromEntries(draft), { JUKECORD_LOG_LEVEL: null, JUKECORD_METRICS_TOKEN: null });
    // A locked setting with nothing under it has nothing to take away.
    Object.assign(setting(view, 'JUKECORD_LOG_FORMAT'), { locked: 'environment', source: 'environment' });
    setDraft(draft, setting(view, 'JUKECORD_LOG_FORMAT'), null);
    assert.equal(draft.has('JUKECORD_LOG_FORMAT'), false);
    // What will happen: the saved value goes, at once (nothing waits: the environment's stays in use).
    const lines = changeLines(view.settings, draft, words('en'), 'en', named);
    assert.deepEqual(
      lines.map((line) => [line.name, plain(line.from), plain(line.to), line.when]),
      [
        ['JUKECORD_LOG_LEVEL', 'Saved: Warnings', 'Removed', 'now'],
        ['JUKECORD_METRICS_TOKEN', 'Set', 'Removed', 'now'],
      ],
    );
    const checks = ruleChecks(view.settings, draft, words('en'), 'en', named);
    assert.deepEqual(
      checks.map((check) => [check.setting, check.status]),
      [
        ['JUKECORD_LOG_LEVEL', 'ok'],
        ['JUKECORD_METRICS_TOKEN', 'ok'],
      ],
    );
  });
});

describe('the checks before a save', () => {
  it('passes a value in its limits and refuses one outside them, by name, with the limits in words', () => {
    const view = freshView();
    const named = (name: string) => view.settings.find((each) => each.name === name);
    const checks = ruleChecks(
      view.settings,
      new Map<string, string | null>([
        ['JUKECORD_QUEUE_MAX', '5'],
        ['JUKECORD_BACKUP_KEEP', '14'],
        ['JUKECORD_TRACK_MAX', '30s'],
        ['JUKECORD_FETCH_TIMEOUT', 'soon'],
        ['JUKECORD_BACKUP_AT', '25:00'],
        ['JUKECORD_PUBLIC_URL', 'music.example.com'],
        ['JUKECORD_OIDC_LABEL', 'x'.repeat(41)],
      ]),
      words('en'),
      'en',
      named,
    );
    const by = Object.fromEntries(checks.map((check) => [check.setting, [check.status, plain(check.detail)]]));
    assert.deepEqual(by.JUKECORD_QUEUE_MAX, ['fail', '10 to 100000, not 5']);
    assert.deepEqual(by.JUKECORD_BACKUP_KEEP, ['ok', '14']);
    assert.deepEqual(by.JUKECORD_TRACK_MAX, ['fail', '1 min to 24 h, not 30 s']);
    assert.deepEqual(by.JUKECORD_FETCH_TIMEOUT, ['fail', 'A length of time, like 30s, 5m or 1h']);
    assert.deepEqual(by.JUKECORD_BACKUP_AT, ['fail', 'A time of day, like 04:30']);
    assert.deepEqual(by.JUKECORD_PUBLIC_URL, ['fail', 'An address that starts with https://, http://']);
    assert.deepEqual(by.JUKECORD_OIDC_LABEL, ['fail', '40 characters at most']);
  });

  it('asks for a saved secret again when its way somewhere changes, as the start would refuse it', () => {
    const view = freshView();
    Object.assign(setting(view, 'JUKECORD_LDAP_BIND_PASSWORD'), { set: true, source: 'saved' });
    const named = (name: string) => view.settings.find((each) => each.name === name);
    const moved = new Map<string, string | null>([['JUKECORD_LDAP_URL', 'ldaps://directory.example.com']]);
    const checks = ruleChecks(view.settings, moved, words('en'), 'en', named);
    assert.ok(checks.some((check) => check.setting === 'JUKECORD_LDAP_BIND_PASSWORD' && check.status === 'fail'));
    moved.set('JUKECORD_LDAP_BIND_PASSWORD', 'a-made-up-password');
    const again = ruleChecks(view.settings, moved, words('en'), 'en', named);
    assert.ok(!again.some((check) => check.status === 'fail'));
  });
});

describe('a line of parts', () => {
  it('keeps a short last part whole and a long one breakable at its spaces but its last two words', () => {
    const space = String.fromCharCode(0xa0);
    // Short: whole, so a word or two never stand alone on a wrapped line's end.
    assert.equal(
      partsLine(['Saved here', 'default Off', 'in use until then: Off']),
      `Saved here${space}· default Off${space}· in${space}use${space}until${space}then:${space}Off`,
    );
    // Long (a list in use): wraps at its spaces, its last two words kept together; made whole it broke inside a word.
    const line = partsLine(['Saved here', 'in use until then: Deezer, Spotify, Apple Music']);
    assert.equal(line, `Saved here${space}· in use until then: Deezer, Spotify, Apple${space}Music`);
    assert.equal(
      partsLine(['Set by the environment (JUKECORD_LOG_LEVEL)']),
      'Set by the environment (JUKECORD_LOG_LEVEL)',
    );
  });
});

describe("a save's conflict", () => {
  it("reads the page again only for a value changed elsewhere, and says jukecord's other reasons", () => {
    // What jukecord answers with conflict (src/settings/service.ts): one stale revision, and reasons of their own.
    assert.equal(staleConflict('changed by someone else meanwhile: JUKECORD_QUEUE_MAX; read them again'), true);
    for (const reason of [
      'JUKECORD_QUEUE_MAX is set in the environment jukecord starts with; change it there, then start jukecord again',
      'JUKECORD_DATA_DIR is set where jukecord starts, not here',
      "JUKECORD_CORE_URL comes from each service's environment in a split jukecord",
      'jukecord is switching to another database; it starts again on it',
    ])
      assert.equal(staleConflict(reason), false, reason);
  });
});

describe('a set put back together', () => {
  it('names its check after the part or the area the set is of, not after the save that found it', () => {
    const view = freshView();
    const sso = ['JUKECORD_OIDC_ISSUER', 'JUKECORD_OIDC_CLIENT_ID', 'JUKECORD_OIDC_ADMIN_GROUPS'];
    assert.equal(setNameOf(view, sso, 'en'), 'SSO (OIDC)');
    assert.equal(setNameOf(view, sso, 'ko'), 'SSO(OIDC)');
    // One area's settings of no one part: the area's name.
    assert.equal(setNameOf(view, ['JUKECORD_QUEUE_MAX', 'JUKECORD_TRACK_MAX'], 'en'), 'Media and limits');
    assert.equal(setNameOf(view, ['JUKECORD_OIDC_ISSUER', 'JUKECORD_LDAP_URL'], 'en'), 'Logins');
    // Of several areas, or of none: no name (the check keeps the save's).
    assert.equal(setNameOf(view, ['JUKECORD_QUEUE_MAX', 'JUKECORD_LDAP_URL'], 'en'), null);
    assert.equal(setNameOf(view, [], 'en'), null);
  });
});

describe("the database's tile during a move", () => {
  it('says a failed copy in the colour of a problem, and a copy under way in the waiting one', () => {
    const view = freshView();
    const move = (phase: 'copying' | 'copied' | 'failed') => ({
      phase,
      where: 'PostgreSQL (database:5432, database jukecord, without TLS)',
      kind: 'postgres',
      replace: false,
      startedAt: 0,
      finishedAt: phase === 'copying' ? null : 1,
      rows: 10,
      total: 20,
      table: phase === 'copying' ? 'history' : null,
      ms: null,
      error: phase === 'failed' ? 'the server closed the connection' : null,
    });
    const tile = (phase: 'copying' | 'copied' | 'failed', lang: 'en' | 'ko' = 'en') => {
      view.move = { state: move(phase), lastFailure: null };
      const summary = summaryOf(view, 'database', STATUS, words(lang), lang);
      return { lamp: summary.lamp, sentence: plain(summary.sentence) };
    };
    assert.deepEqual(tile('failed'), {
      lamp: { tone: 'bad', word: 'Copy failed' },
      sentence: 'The copy to PostgreSQL did not finish',
    });
    assert.deepEqual(tile('failed', 'ko'), {
      lamp: { tone: 'bad', word: '복사 실패' },
      sentence: 'PostgreSQL로 복사하다 멈춤',
    });
    // Under way and done (waiting for the switch): moving, in the waiting colour.
    assert.deepEqual(tile('copying').lamp, { tone: 'pause', word: 'Moving' });
    assert.deepEqual(tile('copied').lamp, { tone: 'pause', word: 'Moving' });
  });
});

describe("the database's tile where nothing starts jukecord again", () => {
  it('says a move is done by hand there before one begins, and nothing of it under a supervisor', () => {
    const view = freshView();
    const fact = () =>
      summaryOf(view, 'database', STATUS, words('en'), 'en').facts.find(([name]) => name === words('en').factMove);
    assert.equal(fact(), undefined);
    view.restart = {
      pending: [],
      supervisor: 'none',
      refusal:
        'nothing would start jukecord again here (it runs without a supervisor, as in a terminal): stop it and start it yourself',
    };
    assert.deepEqual(fact(), ['Moving', 'By hand, with jukecord stopped']);
    // Said in Korean as a whole sentence (it read as one cut short: "jukecord를 멈추고 직접").
    assert.equal(
      plain(
        summaryOf(view, 'database', STATUS, words('ko'), 'ko').facts.find(
          ([name]) => name === words('ko').factMove,
        )?.[1] ?? null,
      ),
      'jukecord를 멈춘 뒤 직접 해야 함',
    );
    // The steps by hand in both languages: the copy, then the address jukecord starts on, named by its variable.
    for (const lang of ['en', 'ko'] as const) {
      assert.ok(words(lang).moveByHandCopy.trim().endsWith(':'), lang);
      assert.ok(words(lang).moveByHandSet.includes('JUKECORD_DATABASE_URL'), lang);
      assert.match(words(lang).moveByHandAddress, /^<.+>$/, lang);
    }
  });
});

describe('turning a way of logging in off', () => {
  it('puts back every value of the way saved here, and asks nothing typed of a way turned off', () => {
    const view = freshView();
    const named = (name: string) => view.settings.find((each) => each.name === name);
    // An identity provider, a directory and the Discord login, each on and saved here.
    const saved: Record<string, string> = {
      JUKECORD_OIDC_ISSUER: 'https://sso.example.com/realms/home',
      JUKECORD_OIDC_CLIENT_ID: 'jukecord',
      JUKECORD_OIDC_ADMIN_GROUPS: 'jukecord-admins',
      JUKECORD_LDAP_URL: 'ldaps://directory.example.com',
      JUKECORD_LDAP_BASE_DN: 'dc=example,dc=com',
      JUKECORD_DISCORD_CLIENT_ID: '100000000000000009',
    };
    for (const [name, value] of Object.entries(saved)) Object.assign(setting(view, name), { value, source: 'saved' });
    Object.assign(setting(view, 'JUKECORD_DISCORD_CLIENT_SECRET'), { set: true, source: 'saved' });
    const choices = flowOf(view, 'logins', words('en'), 'en')?.choices ?? [];
    // Each way's key puts back all of it that is saved here (jukecord takes a way's settings back only together).
    assert.deepEqual(Object.fromEntries(choices.map((choice) => [choice.id, Object.keys(choice.offSets ?? {})])), {
      'discord-login': ['JUKECORD_DISCORD_CLIENT_ID', 'JUKECORD_DISCORD_CLIENT_SECRET'],
      sso: ['JUKECORD_OIDC_ISSUER', 'JUKECORD_OIDC_CLIENT_ID', 'JUKECORD_OIDC_ADMIN_GROUPS'],
      directory: ['JUKECORD_LDAP_URL', 'JUKECORD_LDAP_BASE_DN'],
    });
    for (const chosen of choices) {
      // The key pressed, as the page does it: its values put in the draft.
      const draft = new Map<string, string | null>();
      for (const [name, value] of Object.entries(chosen.offSets ?? {})) setDraft(draft, setting(view, name), value);
      assert.ok(turnsOff(chosen, draft, named), `${chosen.id} is turned off`);
      // Nothing it asks for once chosen is asked of it now: its turning off can be saved.
      assert.deepEqual(requiredChecks(chosen, draft, words('en'), 'en', named), [], `${chosen.id} asks for nothing`);
    }
    // Its address emptied by hand, the rest kept: that is no turning off, and the address is asked for.
    const sso = choices.find((choice) => choice.id === 'sso') ?? null;
    const emptied = new Map<string, string | null>([['JUKECORD_OIDC_ISSUER', null]]);
    assert.equal(turnsOff(sso, emptied, named), false);
    assert.deepEqual(
      requiredChecks(sso, emptied, words('en'), 'en', named).map((check) => [check.setting, check.status]),
      [['JUKECORD_OIDC_ISSUER', 'fail']],
    );
  });

  it('names the Discord login on its key, not Discord (which is the bot on this page)', () => {
    const view = freshView();
    Object.assign(setting(view, 'JUKECORD_DISCORD_CLIENT_ID'), { value: '100000000000000009', source: 'saved' });
    for (const [lang, said] of [
      ['en', 'Discord login'],
      ['ko', '디스코드 로그인'],
    ] as const) {
      const discord = flowOf(view, 'logins', words(lang), lang)?.choices.find((each) => each.id === 'discord-login');
      assert.equal(discord?.offName, said);
    }
  });

  it('offers no turning off of a way whose address the environment sets', () => {
    const view = freshView();
    Object.assign(setting(view, 'JUKECORD_OIDC_ISSUER'), {
      value: 'https://sso.example.com/realms/home',
      source: 'environment',
      locked: 'environment',
    });
    const sso = flowOf(view, 'logins', words('en'), 'en')?.choices.find((each) => each.id === 'sso');
    assert.equal(sso?.offSets, null);
  });
});

describe("the Discord login's application", () => {
  it("fills in the bot's application where the login has none, and leaves one set up or set elsewhere as it is", () => {
    const view = freshView();
    const bot = '100000000000000009';
    const discordLogin = (connected: string | null) =>
      flowOf(view, 'logins', words('en'), 'en', connected)?.choices.find((each) => each.id === 'discord-login');
    // A bot connected and no application yet: its ID put in when the Discord login is chosen, as if typed (the host
    // copied it from the portal by hand, beside the bot it already had).
    assert.deepEqual(discordLogin(bot)?.sets, { JUKECORD_DISCORD_CLIENT_ID: bot });
    // No bot: nothing to fill in.
    assert.deepEqual(discordLogin(null)?.sets, {});
    // An application saved here already: it stays.
    Object.assign(setting(view, 'JUKECORD_DISCORD_CLIENT_ID'), { value: '100000000000000001', source: 'saved' });
    assert.deepEqual(discordLogin(bot)?.sets, {});
    // One the environment sets (or none it lets the page set): nothing put over it.
    Object.assign(setting(view, 'JUKECORD_DISCORD_CLIENT_ID'), {
      value: null,
      source: 'default',
      locked: 'environment',
    });
    assert.deepEqual(discordLogin(bot)?.sets, {});
  });

  it("links to the application's own OAuth2 page once its ID reads as one, else to the list of applications", () => {
    const own = 'https://discord.com/developers/applications/100000000000000009/oauth2';
    assert.equal(oauthPortal('100000000000000009'), own);
    assert.equal(oauthPortal(' 100000000000000009 '), own);
    for (const id of [null, '', 'jukecord', '12345'])
      assert.equal(oauthPortal(id), 'https://discord.com/developers/applications', String(id));
  });
});

describe('the keyboard in the sheet', () => {
  it('presses the main key on Enter in a field, never while an input method makes a word', () => {
    const field = { tagName: 'INPUT', type: 'text' };
    assert.equal(submitsOnEnter({ key: 'Enter' }, field), true);
    assert.equal(submitsOnEnter({ key: 'Enter' }, { tagName: 'INPUT', type: 'password' }), true);
    // Korean (and every input method) ends a syllable or a word with Enter: that press is the word's.
    assert.equal(submitsOnEnter({ key: 'Enter', isComposing: true }, field), false);
    assert.equal(submitsOnEnter({ key: 'Enter', keyCode: 229 }, field), false);
    assert.equal(submitsOnEnter({ key: 'Enter', shiftKey: true }, field), false);
    assert.equal(submitsOnEnter({ key: 'Enter', ctrlKey: true }, field), false);
    assert.equal(submitsOnEnter({ key: 'a' }, field), false);
    // A text area takes the line break; a key presses itself; a box to tick is no line of words.
    assert.equal(submitsOnEnter({ key: 'Enter' }, { tagName: 'TEXTAREA' }), false);
    // An address's field is a text area of one line, whose words wrap: Enter goes on from it as from any field.
    assert.equal(submitsOnEnter({ key: 'Enter' }, { tagName: 'TEXTAREA', line: true }), true);
    assert.equal(submitsOnEnter({ key: 'Enter', isComposing: true }, { tagName: 'TEXTAREA', line: true }), false);
    assert.equal(submitsOnEnter({ key: 'Enter', shiftKey: true }, { tagName: 'TEXTAREA', line: true }), false);
    assert.equal(submitsOnEnter({ key: 'Enter' }, { tagName: 'BUTTON' }), false);
    assert.equal(submitsOnEnter({ key: 'Enter' }, { tagName: 'INPUT', type: 'checkbox' }), false);
  });
});

describe('leaving the sheet', () => {
  it('closes with nothing typed, asks first with changes, and takes the question back when asked again', () => {
    assert.equal(leaveAnswer(0, false), 'close');
    assert.equal(leaveAnswer(0, true), 'close');
    assert.equal(leaveAnswer(2, false), 'ask');
    assert.equal(leaveAnswer(2, true), 'keep');
  });
});

describe("the bot's token", () => {
  it('reads the bot it names from the token itself, and refuses what is not written as one', () => {
    // A made-up token: the made-up ID 100000000000000009 in base 64, then two made-up parts.
    const token = `${Buffer.from('100000000000000009').toString('base64url')}.Gm4dE2.made-up-made-up-made-up`;
    assert.equal(botIdOf(token), '100000000000000009');
    assert.equal(botIdOf(` ${token} `), '100000000000000009');
    assert.equal(botIdOf('not-a-token'), null);
    assert.equal(botIdOf(`${Buffer.from('mina').toString('base64url')}.a.b`), null);
    assert.equal(botIdOf(`${token}.extra`), null);
  });

  it('makes the link that adds the bot to a server with the permissions jukecord needs', () => {
    const link = new URL(inviteAddress('100000000000000009'));
    assert.equal(link.origin + link.pathname, 'https://discord.com/oauth2/authorize');
    assert.equal(link.searchParams.get('client_id'), '100000000000000009');
    assert.equal(link.searchParams.get('scope'), 'bot applications.commands');
    // View Channels, Connect and Speak.
    assert.equal(link.searchParams.get('permissions'), String(1024 + 1048576 + 2097152));
  });
});

describe('the tiles of a new jukecord', () => {
  it('says what is in use in every area, with a key each, and leads to the bot first', () => {
    const view = freshView();
    for (const lang of ['en', 'ko'] as const) {
      for (const area of areasOf(view)) {
        const summary = summaryOf(view, area, STATUS, words(lang), lang);
        assert.ok(summary.sentence.trim() !== '', `${area} has no sentence in ${lang}`);
        assert.ok(summary.key, `${area} has no key in ${lang}`);
        for (const [name, value] of summary.facts) assert.ok(name && value, `${area}'s fact "${name}" is empty`);
      }
    }
    const discord = summaryOf(view, 'discord', STATUS, words('en'), 'en');
    assert.deepEqual(discord.lamp, { tone: 'idle', word: 'Browser only' });
    assert.equal(discord.key?.words, 'Set up the bot');
    assert.equal(summaryOf(view, 'logins', STATUS, words('en'), 'en').lamp?.word, 'Host only');
    // (A sentence's last words are kept together by a no-break space: compared as plain words.)
    assert.equal(
      plain(summaryOf(view, 'database', STATUS, words('en'), 'en').sentence),
      'jukecord keeps its data in SQLite',
    );
    assert.equal(summaryOf(view, 'backups', STATUS, words('ko'), 'ko').lamp?.word, '꺼짐');
    // One process has no services' tile.
    assert.ok(!areasOf(view).includes('services'));
  });

  it('says where Docker Compose publishes jukecord, where it said where jukecord listens in its container', () => {
    const view = freshView();
    // In its container: every address, port 8795, as compose.yaml sets them; Compose publishes 47310 (JUKECORD_PORT).
    Object.assign(setting(view, 'JUKECORD_HOST'), { value: '0.0.0.0', source: 'environment' });
    Object.assign(setting(view, 'JUKECORD_PUBLISHED_PORT'), { value: '47310', source: 'environment' });
    const tile = (lang: 'en' | 'ko') => {
      const summary = summaryOf(view, 'server', STATUS, words(lang), lang);
      return { sentence: plain(summary.sentence), listens: plain(summary.facts[0]?.[1] ?? '') };
    };
    // On this machine alone (Compose's default), where it said every network and port 8795, and "this machine's
    // address", which reads as any of its addresses.
    view.published = { address: '127.0.0.1', port: 47310 };
    assert.deepEqual(tile('en'), {
      sentence: 'People open the panel on this machine alone, on port 47310',
      listens: 'This machine alone, port 47310',
    });
    assert.deepEqual(tile('ko'), {
      sentence: '이 컴퓨터에서만 패널을 열 수 있음(포트 47310)',
      listens: '이 컴퓨터만, 포트 47310',
    });
    // Opened to the network (JUKECORD_BIND=0.0.0.0), and on one address of the host.
    view.published = { address: '0.0.0.0', port: 47310 };
    assert.deepEqual(tile('en'), {
      sentence: 'People open the panel at this machine’s address, on port 47310',
      listens: 'Every network, port 47310',
    });
    view.published = { address: '192.0.2.20', port: 47310 };
    assert.equal(tile('en').listens, '192.0.2.20, port 47310');
    // Nothing publishes it (the release's programs, a checkout): where it listens, as before.
    view.published = null;
    assert.equal(tile('en').listens, 'Every network, port 8795');
  });

  it('shows the details of a bot whose token the environment sets, where nothing sets it up', () => {
    const view = freshView();
    // Each service's own environment, in a split; the environment of the one process, else.
    for (const locked of ['split', 'environment'] as const) {
      Object.assign(setting(view, 'JUKECORD_DISCORD_TOKEN'), { locked, editable: false });
      const discord = summaryOf(view, 'discord', STATUS, words('en'), 'en');
      assert.deepEqual(discord.key, { words: 'Details', opens: 'details' });
    }
  });

  it('sets the bot up from its token on a new jukecord, and asks where the music plays once there is one', () => {
    const view = freshView();
    const first = flowOf(view, 'discord', words('en'), 'en');
    assert.equal(first?.step, null);
    assert.deepEqual(
      first?.choices.map((choice) => choice.pages.map((page) => page.fields)),
      [[['JUKECORD_DISCORD_TOKEN']]],
    );
    Object.assign(setting(view, 'JUKECORD_DISCORD_TOKEN'), { set: true, source: 'saved' });
    const again = flowOf(view, 'discord', words('en'), 'en');
    assert.equal(again?.step, 'Where');
    assert.deepEqual(
      again?.choices.map((choice) => [choice.id, choice.current]),
      [
        ['bot', true],
        ['browsers', false],
      ],
    );
  });
});

describe('an empty field', () => {
  it('shows an example of its form or what an empty field gives, each said as such, or nothing, and never "None"', () => {
    const view = freshView();
    const named = (name: string) => view.settings.find((each) => each.name === name);
    for (const lang of ['en', 'ko'] as const) {
      const said = words(lang);
      for (const one of view.settings) {
        const placeholder = placeholderOf(one, said, lang, named);
        // "None" in grey read as a value typed, and said nothing of what to type.
        assert.notEqual(placeholder, said.setNone, `${one.name} in ${lang}`);
        // A field that holds its default shows it: no placeholder over it.
        if (one.default !== null) assert.equal(placeholder, '', one.name);
        // Grey words in an empty field say what they are, an example or the default: bare, "ldaps://ldap.example.org"
        // and "an anonymous search" read as values typed, in fields marked as needing one.
        if (placeholder)
          assert.match(
            placeholder,
            lang === 'en' ? /^(e\.g\. |Default: )/ : /^(예: |기본값: )/,
            `${one.name} in ${lang}`,
          );
      }
    }
    // An example in the field's own form, as the guides write it, said as an example.
    assert.equal(
      placeholderOf(setting(view, 'JUKECORD_LDAP_URL'), words('en'), 'en', named),
      'e.g. ldaps://ldap.example.org',
    );
    assert.equal(
      placeholderOf(setting(view, 'JUKECORD_LDAP_BASE_DN'), words('ko'), 'ko', named),
      '예: ou=people,dc=example,dc=org',
    );
    assert.equal(
      placeholderOf(setting(view, 'JUKECORD_PUBLIC_URL'), words('en'), 'en', named),
      'e.g. https://music.example.com',
    );
    // What an empty field gives where it is made from something else, in words, said as its default.
    assert.equal(
      placeholderOf(setting(view, 'JUKECORD_LDAP_GROUP_FILTER'), words('en'), 'en', named),
      'Default: memberOf',
    );
    assert.equal(
      plain(placeholderOf(setting(view, 'JUKECORD_LDAP_BIND_DN'), words('ko'), 'ko', named)),
      '기본값: 익명 검색',
    );
    // A secret, and an ID handed out elsewhere: nothing to copy from an example.
    assert.equal(placeholderOf(setting(view, 'JUKECORD_DISCORD_CLIENT_ID'), words('en'), 'en', named), '');
    // Every example names a setting that has no default, in an address's form where the setting is an address.
    for (const one of view.settings) {
      const example = placeholderOf(one, words('en'), 'en', named).replace(/^e\.g\. /, '');
      if (one.kind === 'url' && example && !one.defaultNote)
        assert.ok(URL.canParse(example), `${one.name}: ${example}`);
    }
  });

  it('says plainly that a field the way needs is still empty', () => {
    const view = freshView();
    const named = (name: string) => view.settings.find((each) => each.name === name);
    const directory =
      flowOf(view, 'logins', words('en'), 'en')?.choices.find((each) => each.id === 'directory') ?? null;
    // The directory chosen, its address and base DN not typed: each said at its field as needed, in a word (it said
    // "Type it to go on" under an example that read as typed).
    for (const [lang, word] of [
      ['en', 'Required'],
      ['ko', '필수'],
    ] as const) {
      assert.deepEqual(
        requiredChecks(directory, new Map(), words(lang), lang, named).map((check) => [check.setting, check.detail]),
        [
          ['JUKECORD_LDAP_URL', word],
          ['JUKECORD_LDAP_BASE_DN', word],
        ],
      );
    }
  });

  it("leaves out a page's title where its first field has the same name, and keeps it otherwise", () => {
    const view = freshView();
    const choice = (name: string) => ({ name }) as Parameters<typeof fieldsTitle>[0];
    const address = setting(view, 'JUKECORD_PUBLIC_URL');
    // "Public address" over a field "Public address" said it twice in a row, in either language.
    assert.equal(fieldsTitle(choice(address.label.en), 'How', address, 'en'), null);
    assert.equal(fieldsTitle(choice(address.label.ko), 'How', address, 'ko'), null);
    // Another name: the title says what the fields are for.
    assert.equal(fieldsTitle(choice('Directory'), 'Way', setting(view, 'JUKECORD_LDAP_URL'), 'en'), 'Directory');
    // One setting changed alone has no step to name, and no title.
    assert.equal(fieldsTitle(choice('Directory'), null, address, 'en'), null);
  });
});

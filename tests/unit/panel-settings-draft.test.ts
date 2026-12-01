/**
 * What a settings sheet keeps of a change it has not saved, through a reload, a tab closed and opened again, or Back
 * out of the panel and Forward (panel/src/views/settings-draft.ts), without a browser: each value typed comes back in
 * its field where the change stood; a secret's value is never written, only its name, to be typed again; a value whose
 * setting changed since is not put back over the new one; nothing is left once the change is saved, cancelled or
 * discarded; and a storage that cannot take it, or holds something else, is no trouble. Typed values were lost
 * without a word before, and the browser's own question is no message of the panel's.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HostSettingsView } from '../../panel/src/api.ts';
import { words } from '../../panel/src/i18n.ts';
import {
  type ChangeState,
  clearDraft,
  DRAFT_KEY,
  type DraftStorage,
  keepDraft,
  keptAuthorities,
  keptChange,
  readDraft,
  resumeAt,
  resumeAuthorities,
  resumeChange,
} from '../../panel/src/views/settings-draft.ts';
import { type AreaId, type Named, setDraft } from '../../panel/src/views/settings-model.ts';
import { freshView, setting } from '../support/settings-view.ts';

// A stand-in for the tab's session storage: its items, readable as the text written, and at most `limit` characters
// in one item (more is refused, as a full storage refuses it).
function memoryStorage(limit = Number.POSITIVE_INFINITY): DraftStorage & { readonly items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      if (value.length > limit) throw new Error('QuotaExceededError: the storage is full');
      items.set(key, value);
    },
    removeItem: (key) => {
      items.delete(key);
    },
  };
}

// A setting of a view by its name, as the page looks one up.
function named(view: HostSettingsView): Named {
  return (name) => view.settings.find((each) => each.name === name);
}

// A change in the sheet: its area, its choice and its step, and the values typed (each put in as a field puts it).
function changeOf(
  view: HostSettingsView,
  area: AreaId,
  chosen: string | null,
  at: number,
  typed: Readonly<Record<string, string | null>>,
  more: Partial<ChangeState> = {},
): ChangeState {
  const draft = new Map<string, string | null>();
  for (const [name, value] of Object.entries(typed)) setDraft(draft, setting(view, name), value);
  return {
    area,
    start: { kind: 'area' },
    from: 'tile',
    chosen,
    at,
    draft,
    retype: new Set(),
    more: new Set(),
    lookup: '',
    authority: '',
    ...more,
  };
}

// Made-up secrets, put together from their parts so that nothing reads them as real ones.
const CLIENT_SECRET = ['made', 'up', 'client', 'secret', 'of', 'the', 'tests'].join('-');
const BOT_TOKEN = ['MTAwMDAwMDAwMDAwMDAwMDA5', 'Gm4dE2', 'bWFkZS11cC1mb3ItdGhlLXRlc3Rz'].join('.');
// A certificate as pasted (made up: nothing reads it as one), and the line a private key starts with.
const CERTIFICATE = '-----BEGIN CERTIFICATE-----\nTUFERS1VUC1DRVJUSUZJQ0FURQ==\n-----END CERTIFICATE-----\n';
const KEY_LINE = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');

// The words a resumed change's flow is made with.
const EN = words('en');

describe('a settings draft kept through a reload', () => {
  it('keeps each value typed with the revision it was typed over, the choice, the step and More settings', () => {
    const view = freshView();
    // Saved here before, three times over: the revision a value typed over it is held to.
    Object.assign(setting(view, 'JUKECORD_QUEUE_MAX'), { value: '500', source: 'saved', revision: 3 });
    const storage = memoryStorage();
    const kept = keptChange(
      changeOf(
        view,
        'media',
        'limits',
        1,
        { JUKECORD_QUEUE_MAX: '250', JUKECORD_FETCH_TIMEOUT: '90s' },
        { more: new Set([EN.stepLimits]) },
      ),
      named(view),
    );
    keepDraft(storage, kept);
    const back = readDraft(storage);
    assert.deepEqual(back, kept);
    assert.ok(back?.sheet === 'change', 'a change is kept');
    assert.deepEqual(back.values, [
      { name: 'JUKECORD_QUEUE_MAX', value: '250', revision: 3 },
      { name: 'JUKECORD_FETCH_TIMEOUT', value: '90s', revision: 0 },
    ]);
    // Made again over the same settings: the same choice and step, every value back, More settings open.
    const { resumed, dropped } = resumeChange(back, view, EN, 'en');
    assert.equal(dropped, 0);
    assert.equal(resumed?.chosen?.id, 'limits');
    assert.equal(resumed?.at, 1);
    assert.deepEqual(Object.fromEntries(resumed?.draft ?? []), {
      JUKECORD_QUEUE_MAX: '250',
      JUKECORD_FETCH_TIMEOUT: '90s',
    });
    assert.deepEqual([...(resumed?.more ?? [])], [EN.stepLimits]);
  });

  it('never writes a secret typed, of any setting: it keeps its name alone, and nothing for secrets alone', () => {
    const view = freshView();
    const storage = memoryStorage();
    // Every secret of jukecord's table that the page can change, typed at once, beside one value that is no secret.
    const secrets = view.settings.filter((each) => each.secret && each.locked === null);
    assert.ok(secrets.length >= 8, 'the table has its secrets');
    const typed: Record<string, string> = { JUKECORD_QUEUE_MAX: '250' };
    for (const secret of secrets) typed[secret.name] = `${CLIENT_SECRET}-${secret.name.toLowerCase()}`;
    keepDraft(storage, keptChange(changeOf(view, 'media', 'limits', 1, typed), named(view)));
    const text = storage.items.get(DRAFT_KEY) ?? '';
    assert.match(text, /JUKECORD_QUEUE_MAX/);
    assert.doesNotMatch(text, new RegExp(CLIENT_SECRET));
    // Each kept by its name alone, to be typed again.
    const back = readDraft(storage);
    assert.ok(back?.sheet === 'change', 'a change is kept');
    assert.deepEqual(back.retype.map((each) => each.name).sort(), secrets.map((each) => each.name).sort());
    assert.deepEqual(
      back.values.map((each) => each.name),
      ['JUKECORD_QUEUE_MAX'],
    );
    // Nothing but a secret typed (the bot's token on a new jukecord): nothing kept, and what was kept before goes.
    keepDraft(
      storage,
      keptChange(changeOf(view, 'discord', 'bot', 0, { JUKECORD_DISCORD_TOKEN: BOT_TOKEN }), named(view)),
    );
    assert.equal(storage.items.size, 0);
  });

  it('brings a secret back empty, marked to be typed again, at the page that holds it, until it is typed', () => {
    const view = freshView();
    const storage = memoryStorage();
    const provider = {
      JUKECORD_OIDC_ISSUER: 'https://sso.example.net/realms/music',
      JUKECORD_OIDC_CLIENT_ID: 'jukecord',
      JUKECORD_OIDC_CLIENT_SECRET: CLIENT_SECRET,
    };
    // Typed on the provider's page, then gone on to the check.
    keepDraft(storage, keptChange(changeOf(view, 'logins', 'sso', 2, provider), named(view)));
    assert.doesNotMatch(storage.items.get(DRAFT_KEY) ?? '', new RegExp(CLIENT_SECRET));
    const back = readDraft(storage);
    assert.ok(back?.sheet === 'change', 'a change is kept');
    const { resumed } = resumeChange(back, view, EN, 'en');
    assert.ok(resumed);
    // The values back, the secret not: it is to be typed again.
    assert.deepEqual(Object.fromEntries(resumed.draft), {
      JUKECORD_OIDC_ISSUER: 'https://sso.example.net/realms/music',
      JUKECORD_OIDC_CLIENT_ID: 'jukecord',
    });
    assert.deepEqual([...resumed.retype], ['JUKECORD_OIDC_CLIENT_SECRET']);
    // It opens at the provider's page, where the secret's field is, not at the check it stood at.
    const steps = [
      { kind: 'choose' },
      ...(resumed.chosen?.pages ?? []).map((page) => ({ kind: 'fields', page })),
      { kind: 'check' },
      { kind: 'finish' },
    ];
    assert.equal(resumeAt(steps, 2, resumed.retype), 1);
    assert.equal(resumeAt(steps, 2, new Set()), 2);
    // Never further than the check (a draft never stands past the save), never before the first step.
    assert.equal(resumeAt(steps, 3, new Set()), 2);
    // Not typed again, and the page reloaded once more: still marked.
    const again = keptChange(
      changeOf(view, 'logins', 'sso', 1, {}, { draft: resumed.draft, retype: resumed.retype }),
      named(view),
    );
    assert.deepEqual(again?.retype, [{ name: 'JUKECORD_OIDC_CLIENT_SECRET', revision: 0 }]);
  });

  it('keeps a secret removed as the removal, which holds nothing of it', () => {
    const view = freshView();
    Object.assign(setting(view, 'JUKECORD_METRICS_TOKEN'), { set: true, source: 'saved', revision: 2 });
    const storage = memoryStorage();
    keepDraft(storage, keptChange(changeOf(view, 'logging', null, 0, { JUKECORD_METRICS_TOKEN: null }), named(view)));
    const back = readDraft(storage);
    assert.ok(back?.sheet === 'change', 'a change is kept');
    assert.deepEqual(back.values, [{ name: 'JUKECORD_METRICS_TOKEN', value: null, revision: 2 }]);
    assert.deepEqual(back.retype, []);
  });

  it('is taken away once the change is saved, and when the sheet is cancelled or its changes discarded', () => {
    const view = freshView();
    const storage = memoryStorage();
    const change = changeOf(view, 'media', 'limits', 1, { JUKECORD_QUEUE_MAX: '250' });
    keepDraft(storage, keptChange(change, named(view)));
    assert.equal(storage.items.size, 1);
    // Saved: the page empties the change's draft and goes on to its end, and nothing of it is kept any more.
    keepDraft(storage, keptChange({ ...change, draft: new Map(), at: 3 }, named(view)));
    assert.equal(storage.items.size, 0);
    // Kept again, then cancelled, or discarded at the question before leaving: the sheet closes, and its draft goes.
    keepDraft(storage, keptChange(change, named(view)));
    clearDraft(storage);
    assert.equal(readDraft(storage), null);
    // Typed back as it was: no change, and nothing kept.
    keepDraft(storage, keptChange(changeOf(view, 'media', 'limits', 1, { JUKECORD_QUEUE_MAX: '1000' }), named(view)));
    assert.equal(storage.items.size, 0);
  });

  it('does not put back a value whose setting changed since, and opens nothing when every one did', () => {
    const view = freshView();
    const storage = memoryStorage();
    keepDraft(
      storage,
      keptChange(
        changeOf(view, 'media', 'limits', 1, { JUKECORD_QUEUE_MAX: '250', JUKECORD_TRACK_MAX: '20m' }),
        named(view),
      ),
    );
    const back = readDraft(storage);
    assert.ok(back?.sheet === 'change', 'a change is kept');
    // Saved elsewhere meanwhile (another browser, the command): its revision moved, and the new value stands.
    const moved = freshView();
    Object.assign(setting(moved, 'JUKECORD_QUEUE_MAX'), { value: '400', source: 'saved', revision: 1 });
    const one = resumeChange(back, moved, EN, 'en');
    assert.equal(one.dropped, 1);
    assert.deepEqual(Object.fromEntries(one.resumed?.draft ?? []), { JUKECORD_TRACK_MAX: '20m' });
    // Set back to its default elsewhere is a change too (its revision moved): not put back over it either.
    const reset = freshView();
    Object.assign(setting(reset, 'JUKECORD_QUEUE_MAX'), { revision: 2 });
    Object.assign(setting(reset, 'JUKECORD_TRACK_MAX'), { revision: 1 });
    assert.deepEqual(resumeChange(back, reset, EN, 'en'), { resumed: null, dropped: 2 });
    // Set by the environment now: the environment's value is in use, and the change of it is no more.
    const locked = freshView();
    Object.assign(setting(locked, 'JUKECORD_TRACK_MAX'), {
      locked: 'environment',
      source: 'environment',
      variable: 'JUKECORD_TRACK_MAX',
    });
    const left = resumeChange(back, locked, EN, 'en');
    assert.equal(left.dropped, 1);
    assert.deepEqual(Object.fromEntries(left.resumed?.draft ?? []), { JUKECORD_QUEUE_MAX: '250' });
    // A secret typed over a setting that changed since is not marked to be typed again: it is the new one's now.
    keepDraft(
      storage,
      keptChange(
        changeOf(view, 'logins', 'sso', 1, {
          JUKECORD_OIDC_ISSUER: 'https://sso.example.net/realms/music',
          JUKECORD_OIDC_CLIENT_SECRET: CLIENT_SECRET,
        }),
        named(view),
      ),
    );
    const sso = readDraft(storage);
    assert.ok(sso?.sheet === 'change', 'a change is kept');
    const changedSecret = freshView();
    Object.assign(setting(changedSecret, 'JUKECORD_OIDC_CLIENT_SECRET'), { set: true, source: 'saved', revision: 1 });
    const secretMoved = resumeChange(sso, changedSecret, EN, 'en');
    assert.equal(secretMoved.dropped, 1);
    assert.deepEqual([...(secretMoved.resumed?.retype ?? [])], []);
  });

  it('starts a change again as it was started, and opens nothing where that way is gone', () => {
    const view = freshView();
    Object.assign(setting(view, 'JUKECORD_BACKUP_KEEP'), { value: '14', source: 'saved', revision: 1 });
    const storage = memoryStorage();
    // One setting alone, from its row in the details.
    keepDraft(
      storage,
      keptChange(
        {
          ...changeOf(view, 'media', 'one', 1, { JUKECORD_QUEUE_MAX: '250' }),
          start: { kind: 'one', name: 'JUKECORD_QUEUE_MAX' },
          from: 'details',
        },
        named(view),
      ),
    );
    const one = readDraft(storage);
    assert.ok(one?.sheet === 'change', 'a change is kept');
    const alone = resumeChange(one, view, EN, 'en').resumed;
    assert.equal(alone?.from, 'details');
    assert.deepEqual(
      alone?.flow.choices.flatMap((choice) => choice.pages.flatMap((page) => page.fields)),
      ['JUKECORD_QUEUE_MAX'],
    );
    // That setting set by the environment now: no change of it alone any more.
    const locked = freshView();
    Object.assign(setting(locked, 'JUKECORD_QUEUE_MAX'), { locked: 'environment', source: 'environment' });
    assert.equal(resumeChange(one, locked, EN, 'en').resumed, null);
    // Straight to the check: a saved value put back to its default.
    keepDraft(
      storage,
      keptChange(
        {
          ...changeOf(view, 'backups', null, 0, { JUKECORD_BACKUP_KEEP: null }),
          start: { kind: 'review' },
          from: 'details',
        },
        named(view),
      ),
    );
    const review = readDraft(storage);
    assert.ok(review?.sheet === 'change', 'a change is kept');
    const reviewed = resumeChange(review, view, EN, 'en').resumed;
    assert.deepEqual(reviewed?.flow.choices, []);
    assert.deepEqual(Object.fromEntries(reviewed?.draft ?? []), { JUKECORD_BACKUP_KEEP: null });
    // A choice that is gone, or locked now by the environment, is no way to start it again.
    keepDraft(
      storage,
      keptChange(
        changeOf(view, 'server', 'public', 1, { JUKECORD_PUBLIC_URL: 'https://music.example.net' }),
        named(view),
      ),
    );
    const server = readDraft(storage);
    assert.ok(server?.sheet === 'change', 'a change is kept');
    assert.equal(resumeChange({ ...server, chosen: 'elsewhere' }, view, EN, 'en').resumed, null);
    const proxied = freshView();
    Object.assign(setting(proxied, 'JUKECORD_TRUST_PROXY'), {
      value: '1',
      locked: 'environment',
      source: 'environment',
    });
    assert.equal(resumeChange(server, proxied, EN, 'en').resumed, null);
  });

  it('never keeps a private key pasted, with a change or as the authorities', () => {
    const view = freshView();
    const storage = memoryStorage();
    // A certificate given to a test, kept with the change; one with a key in it, not.
    const withCertificate = keptChange(
      changeOf(
        view,
        'logins',
        'sso',
        2,
        { JUKECORD_OIDC_ISSUER: 'https://sso.example.net/realms/music' },
        {
          authority: CERTIFICATE,
        },
      ),
      named(view),
    );
    assert.equal(withCertificate?.authority, CERTIFICATE);
    const withKey = keptChange(
      changeOf(
        view,
        'logins',
        'sso',
        2,
        { JUKECORD_OIDC_ISSUER: 'https://sso.example.net/realms/music' },
        {
          authority: `${CERTIFICATE}${KEY_LINE}\nTUFERS1VUC1LRVk=\n`,
        },
      ),
      named(view),
    );
    assert.equal(withKey?.authority, '');
    // The authorities' certificates pasted: kept, where they hold no key; with one, nothing (it is all they hold).
    keepDraft(storage, keptAuthorities({ from: 'tile', mode: 'replace', at: 0, pem: CERTIFICATE }, 4));
    assert.deepEqual(readDraft(storage), {
      v: 1,
      sheet: 'authorities',
      from: 'tile',
      mode: 'replace',
      at: 0,
      pem: CERTIFICATE,
      revision: 4,
    });
    keepDraft(
      storage,
      keptAuthorities(
        { from: 'tile', mode: 'replace', at: 0, pem: `${CERTIFICATE}${KEY_LINE}\nTUFERS1VUC1LRVk=\n` },
        4,
      ),
    );
    assert.equal(storage.items.size, 0);
    assert.equal(keptAuthorities({ from: 'tile', mode: 'replace', at: 0, pem: '  \n' }, 4), null);
  });

  it("brings the authorities' certificates back while the authorities are as they were, and a removal gone on with", () => {
    const view = freshView();
    const kept = keptAuthorities({ from: 'details', mode: 'replace', at: 1, pem: CERTIFICATE }, 0);
    assert.ok(kept);
    assert.deepEqual(resumeAuthorities(kept, view), kept);
    // Saved, removed or set elsewhere meanwhile: their revision moved, and what is in use now stands.
    const changed = freshView();
    changed.authorities.revision = 1;
    assert.equal(resumeAuthorities(kept, changed), null);
    // Set by the environment now: not this page's to change.
    const locked = freshView();
    locked.authorities.locked = 'environment';
    assert.equal(resumeAuthorities(kept, locked), null);
    // Removing the saved ones: a change once chosen and gone on from, and only while there are saved ones.
    assert.equal(keptAuthorities({ from: 'tile', mode: 'remove', at: 0, pem: '' }, 0), null);
    const removal = keptAuthorities({ from: 'tile', mode: 'remove', at: 1, pem: '' }, 0);
    assert.ok(removal);
    assert.equal(resumeAuthorities(removal, view), null);
    const saved = freshView();
    saved.authorities.source = 'saved';
    assert.deepEqual(resumeAuthorities(removal, saved), removal);
  });

  it('reads back only what it writes: anything else in its place is taken away', () => {
    const view = freshView();
    const storage = memoryStorage();
    const kept = keptChange(changeOf(view, 'media', 'limits', 1, { JUKECORD_QUEUE_MAX: '250' }), named(view));
    assert.ok(kept);
    const others = [
      'not a draft',
      JSON.stringify({ ...kept, v: 2 }),
      JSON.stringify({ ...kept, area: 'elsewhere' }),
      JSON.stringify({ ...kept, at: -1 }),
      JSON.stringify({ ...kept, start: { kind: 'one' } }),
      JSON.stringify({ ...kept, values: [{ name: 'JUKECORD_QUEUE_MAX', value: 250, revision: 0 }] }),
      // A secret kept with a value beside its name is no draft of this page's.
      JSON.stringify({ ...kept, retype: [{ name: 'JUKECORD_DISCORD_TOKEN', revision: 0, value: BOT_TOKEN }] }),
      JSON.stringify({ v: 1, sheet: 'authorities', from: 'tile', mode: 'replace', at: 0, revision: 0 }),
      JSON.stringify(null),
    ];
    for (const text of others) {
      storage.items.set(DRAFT_KEY, text);
      assert.equal(readDraft(storage), null, text);
      assert.equal(storage.items.has(DRAFT_KEY), false, text);
    }
  });

  it('skips what the storage cannot take without a word, and never leaves an older draft in its place', () => {
    const view = freshView();
    const small = keptChange(changeOf(view, 'media', 'limits', 1, { JUKECORD_QUEUE_MAX: '250' }), named(view));
    assert.ok(small);
    // A storage with room for a small draft only.
    const storage = memoryStorage(JSON.stringify(small).length + 200);
    keepDraft(storage, small);
    assert.deepEqual(readDraft(storage), small);
    // A certificate given to a test, too long for it: the draft is kept without it.
    const long = keptChange(
      changeOf(
        view,
        'logins',
        'sso',
        2,
        { JUKECORD_OIDC_ISSUER: 'https://sso.example.net/realms/music' },
        {
          authority: CERTIFICATE.repeat(20),
        },
      ),
      named(view),
    );
    assert.ok(long);
    keepDraft(storage, long);
    assert.deepEqual(readDraft(storage), { ...long, authority: '' });
    // Too long even so: none at all, rather than the older one, which a reload would bring back over what was typed.
    const longer = keptChange(
      changeOf(view, 'logins', 'sso', 2, { JUKECORD_OIDC_ISSUER: `https://sso.example.net/${'a'.repeat(600)}` }),
      named(view),
    );
    keepDraft(storage, longer);
    assert.equal(readDraft(storage), null);
    // A storage turned off (every call refused) and none at all: nothing is thrown, nothing is read back.
    const off: DraftStorage = {
      getItem: () => {
        throw new Error('SecurityError: storage is turned off');
      },
      setItem: () => {
        throw new Error('SecurityError: storage is turned off');
      },
      removeItem: () => {
        throw new Error('SecurityError: storage is turned off');
      },
    };
    assert.doesNotThrow(() => keepDraft(off, small));
    assert.equal(readDraft(off), null);
    assert.doesNotThrow(() => clearDraft(off));
    assert.doesNotThrow(() => keepDraft(null, small));
    assert.equal(readDraft(null), null);
  });
});

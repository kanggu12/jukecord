/**
 * The panel's requests as they meet answers that are not jukecord's: a reverse proxy's own error page.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { afterEach, describe, it, mock } from 'node:test';
import {
  ANSWER_MS,
  ApiError,
  api,
  isWayOff,
  LONG_ACTIONS,
  LONG_MS,
  limitOf,
  NO_ANSWER,
  PANEL_ACTIONS,
  request,
  retryAfterOf,
} from '../../panel/src/api.ts';
import { sayError } from '../../src/core/say.ts';
import { wayOffWords } from '../../src/web/auth.ts';

const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
  mock.timers.reset();
});

// A jukecord that never answers, as a request to a stopped container's address hangs: the request waits until it is
// told to stop, and then lets go as the browser's fetch does.
const silent = (async (_url: unknown, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError')));
  })) as typeof fetch;

// Lets the promises settle that can (the timers are the test's to move).
const settle = () => new Promise((resolve) => setImmediate(resolve));

// Whether a request has ended (either way) by now.
function watched(asked: Promise<unknown>): { ended: () => boolean; error: () => unknown } {
  let ended = false;
  let failure: unknown = null;
  asked.then(
    () => {
      ended = true;
    },
    (error: unknown) => {
      ended = true;
      failure = error;
    },
  );
  return { ended: () => ended, error: () => failure };
}

describe('a login whose way in is off', () => {
  it("is told apart by jukecord's own words, from a login that ended or none at all", () => {
    // The server's sentence for SSO and the directory: the panel's login page says the way is off, not that it ended.
    assert.equal(isWayOff(wayOffWords('SSO')), true);
    assert.equal(isWayOff(wayOffWords('the directory')), true);
    // The other 401s: no login, an ended one, a token that does not work.
    for (const reason of ['log in first', 'the login has ended; log in again', '', 'that token is not valid'])
      assert.equal(isWayOff(reason), false, reason);
  });
});

describe("the panel's requests", () => {
  it("say that jukecord did not answer when a proxy answers with its own page, not the parser's error", async () => {
    // nginx or an Ingress while jukecord restarts: an HTML 502.
    globalThis.fetch = (async () =>
      new Response('<html><head><title>502 Bad Gateway</title></head></html>', {
        status: 502,
        headers: { 'content-type': 'text/html' },
      })) as typeof fetch;
    await assert.rejects(
      request('GET', '/status'),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === 'no-answer' &&
        error.status === 502 &&
        error.message === 'jukecord did not answer (502)',
    );
    // In the panel's language, as every refusal is said.
    assert.equal(sayError('jukecord did not answer (502)', 'ko'), 'jukecord가 응답하지 않음(502)');
    assert.equal(sayError('jukecord did not answer (502)', 'en'), 'jukecord did not answer (502)');
  });

  it("still read jukecord's own refusals as they are", async () => {
    globalThis.fetch = (async () =>
      Response.json({ error: { code: 'conflict', message: 'nothing is playing' } }, { status: 409 })) as typeof fetch;
    await assert.rejects(
      request('POST', '/guilds/local/player/skip'),
      (error: unknown) =>
        error instanceof ApiError && error.code === 'conflict' && error.message === 'nothing is playing',
    );
  });

  it('carry how long jukecord asks to wait (its Retry-After in seconds), and no time from a date or nothing', async () => {
    // A try held back after too many failed logins: the seconds left of the window, which the login page says.
    globalThis.fetch = (async () =>
      Response.json(
        { error: { code: 'too-many', message: 'too many failed logins from this address; try again in 2 minutes' } },
        { status: 429, headers: { 'retry-after': '95' } },
      )) as typeof fetch;
    await assert.rejects(
      request('POST', '/sessions'),
      (error: unknown) => error instanceof ApiError && error.status === 429 && error.retryAfter === 95,
    );
    // A proxy's date, a zero and no header at all: no time the panel could say.
    for (const header of ['Wed, 21 Oct 2026 07:28:00 GMT', '0', null]) {
      const response = new Response(null, { status: 429, headers: header === null ? {} : { 'retry-after': header } });
      assert.equal(retryAfterOf(response), null, String(header));
    }
  });
});

describe('a request jukecord does not answer', () => {
  it("ends after ten seconds in the panel's own words, so the key that asked is free again", async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    globalThis.fetch = silent;
    const asked = watched(api.pause('local'));
    // Still waiting a moment before its time: a slow answer is not cut short.
    mock.timers.tick(ANSWER_MS - 1);
    await settle();
    assert.equal(asked.ended(), false);
    mock.timers.tick(1);
    await settle();
    assert.equal(asked.ended(), true);
    const error = asked.error();
    // jukecord's silence, told apart from an answer that is a failure (status 0), said as the panel says it.
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, 'no-answer');
    assert.equal(error.status, 0);
    assert.equal(error.message, NO_ANSWER);
    assert.equal(sayError(error.message, 'en'), 'jukecord did not answer');
    assert.equal(sayError(error.message, 'ko'), 'jukecord가 응답하지 않음');
  });

  it('waits longer for what looks up, uploads, imports or asks another server: an add, a search, a file', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    globalThis.fetch = silent;
    const added = watched(api.add('local', 'https://www.youtube.com/playlist?list=PL0'));
    const found = watched(api.search('local', 'paper boats', 8));
    const imported = watched(api['playlist-import']('local', 'Friday', 'Neon Rain'));
    // Past the ten seconds of a press: jukecord's own lookup has a minute by default, and is still at work.
    mock.timers.tick(ANSWER_MS);
    await settle();
    for (const asked of [added, found, imported]) assert.equal(asked.ended(), false);
    mock.timers.tick(LONG_MS - ANSWER_MS);
    await settle();
    for (const asked of [added, found, imported]) {
      assert.equal(asked.ended(), true);
      assert.equal((asked.error() as ApiError).code, 'no-answer');
    }
  });

  it("is told from a request its own caller dropped (a search typed over), which stays the caller's", async () => {
    globalThis.fetch = silent;
    const stop = new AbortController();
    const asked = request('GET', '/guilds/local/search?q=neon', undefined, stop.signal);
    stop.abort();
    await assert.rejects(
      asked,
      (error: unknown) => !(error instanceof ApiError) && (error as Error).name === 'AbortError',
    );
  });

  it('gives every action a time, the long one only to those that look up, upload, import or test, each by its name', () => {
    // Every long action is one of the panel's, and the time of any other is the ten seconds.
    for (const action of LONG_ACTIONS) assert.ok((PANEL_ACTIONS as readonly string[]).includes(action), action);
    assert.equal(limitOf('pause'), ANSWER_MS);
    assert.equal(limitOf('add'), LONG_MS);
    // Discord connects the bot to a voice channel: jukecord itself waits longer than the ten seconds for it.
    assert.equal(limitOf('join'), LONG_MS);
    // A press of the player's keys is among the short ones.
    for (const action of ['pause', 'resume', 'skip', 'stop', 'seek', 'jump', 'remove', 'clear', 'like'] as const)
      assert.equal(LONG_ACTIONS.has(action), false, action);
    // The table in api.ts passes the long time to exactly those actions, each its own (a copied line named another's).
    const source = fs.readFileSync(new URL('../../panel/src/api.ts', import.meta.url), 'utf8');
    const table = source.slice(
      source.indexOf('export const api = {'),
      source.indexOf('} satisfies Record<PanelAction'),
    );
    const entries = [...table.matchAll(/^ {2}(?:'([a-z-]+)'|([a-z]+)): /gm)];
    assert.equal(entries.length, PANEL_ACTIONS.length);
    entries.forEach((entry, at) => {
      const name = entry[1] ?? entry[2] ?? '';
      const body = table.slice(entry.index, entries[at + 1]?.index ?? table.length);
      const passed = [...body.matchAll(/limitOf\('([a-z-]+)'\)/g)].map((found) => found[1]);
      assert.deepEqual(passed, LONG_ACTIONS.has(name as never) ? [name] : [], name);
    });
  });
});

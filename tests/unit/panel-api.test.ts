/**
 * The panel's requests as they meet answers that are not jukecord's: a reverse proxy's own error page.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { ApiError, isWayOff, request, retryAfterOf } from '../../panel/src/api.ts';
import { sayError } from '../../src/core/say.ts';
import { wayOffWords } from '../../src/web/auth.ts';

const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});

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

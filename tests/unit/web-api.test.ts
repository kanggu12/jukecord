import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { InjectOptions } from 'fastify';
import { fileName } from '../../src/app/playlist-files.ts';
import { COMMANDS } from '../../src/cli/commands.ts';
import { parseLine } from '../../src/cli/main.ts';
import { sayError } from '../../src/core/say.ts';
import { MediaCache } from '../../src/media/cache.ts';
import { API, API_PREFIX, OPERATIONS } from '../../src/web/api.ts';
import { CSRF_HEADER, SESSION_COOKIE } from '../../src/web/auth.ts';
import {
  ALERTS_CHANNEL,
  ALICE,
  asHost,
  BOB,
  DJ_ROLE,
  exampleTrack,
  GUILD,
  OTHER_GUILD,
  sessionFor,
  type TestServer,
  testServer,
} from '../support/web.ts';

const api = (path: string) => `${API_PREFIX}${path}`;

describe('the HTTP API', () => {
  let server: TestServer;

  before(async () => {
    server = await testServer({
      found: { one: [exampleTrack('a')], three: [exampleTrack('b'), exampleTrack('c'), exampleTrack('d')] },
    });
    server.directory.join(GUILD, ALICE);
    await server.store.users.upsert({ id: ALICE, name: 'Alice', avatar: null });
  });
  after(() => server.close());

  const inject = (options: InjectOptions) => server.web.app.inject(options);

  it('answers the status to anyone and everything else only after a login', async () => {
    const status = await inject({ method: 'GET', url: api('/status') });
    assert.equal(status.statusCode, 200);
    assert.deepEqual(Object.keys(status.json()).sort(), [
      'database',
      'databaseAnswers',
      'discord',
      'discordTrouble',
      'login',
      'lyrics',
      'mode',
      'uptimeMs',
      'version',
    ]);
    // The kind of database alone (the test's own, on SQLite unless JUKECORD_TEST_STORE names a server).
    assert.match(String(status.json().database), /^(sqlite|postgres|mysql|mariadb)$/);
    const me = await inject({ method: 'GET', url: api('/me') });
    assert.equal(me.statusCode, 401);
    assert.deepEqual(me.json(), { error: { code: 'unauthorized', message: 'log in first' } });
  });

  it('says a token that does not work is not valid, and a login that ended has ended, not "log in first"', async () => {
    const wrong = await inject({ method: 'GET', url: api('/me'), headers: { authorization: 'Bearer jkc_wrong' } });
    assert.deepEqual(
      [wrong.statusCode, wrong.json().error],
      [401, { code: 'unauthorized', message: 'that token is not valid (revoked, or made for another jukecord)' }],
    );
    // A browser's login that was ended (logged out elsewhere, or timed out): its cookie names nothing now.
    const ended = await inject({ method: 'GET', url: api('/me'), headers: { cookie: `${SESSION_COOKIE}=gone` } });
    assert.deepEqual(
      [ended.statusCode, ended.json().error],
      [401, { code: 'unauthorized', message: 'the login has ended; log in again' }],
    );
    // The same words for the audio and the covers, which check the login themselves.
    const cover = await inject({
      method: 'GET',
      url: api(`/guilds/${GUILD}/tracks/1/cover`),
      headers: { authorization: 'Bearer jkc_wrong' },
    });
    assert.equal(cover.json().error.message, 'that token is not valid (revoked, or made for another jukecord)');
  });

  it("says what a host's token of a smaller scope lacks, where /me says it is the host's", async () => {
    const made = await inject({
      method: 'POST',
      url: api('/tokens'),
      headers: asHost,
      payload: { name: 'script', scope: 'control' },
    });
    const headers = { authorization: `Bearer ${made.json().token}` };
    const me = await inject({ method: 'GET', url: api('/me'), headers });
    assert.deepEqual([me.json().kind, me.json().scope], ['host', 'control']);
    // The host's log: what is missing is the admin scope, not being the host ("this needs the host" said the opposite
    // of /me).
    const logs = await inject({ method: 'GET', url: api('/logs'), headers });
    assert.deepEqual([logs.statusCode, logs.json().error.message], [403, 'this needs an admin token']);
  });

  it('adds, lists and plays with the host token, naming who added what', async () => {
    const added = await inject({
      method: 'POST',
      url: api(`/guilds/${GUILD}/queue`),
      headers: asHost,
      payload: { input: 'three' },
    });
    assert.equal(added.statusCode, 200);
    const body = added.json() as { items: { track: { title: string; source?: string } }[]; skippedFull: number };
    assert.equal(body.items.length, 3);
    // Internal fields stay inside: the response schema does not list the cache key.
    assert.equal(body.items[0]?.track.source, undefined);
    const player = await inject({ method: 'GET', url: api(`/guilds/${GUILD}/player`), headers: asHost });
    assert.equal(player.json().status, 'loading');
    assert.equal(player.json().track.title, 'Track b');
    const queue = await inject({ method: 'GET', url: api(`/guilds/${GUILD}/queue`), headers: asHost });
    assert.deepEqual(
      queue.json().items.map((item: { track: { title: string } }) => item.track.title),
      ['Track c', 'Track d'],
    );
  });

  it('turns action errors and invalid requests into the right statuses', async () => {
    const idle = await inject({ method: 'POST', url: api(`/guilds/${OTHER_GUILD}/player/skip`), headers: asHost });
    assert.equal(idle.statusCode, 409);
    assert.equal(idle.json().error.code, 'conflict');
    const empty = await inject({ method: 'POST', url: api(`/guilds/${GUILD}/queue`), headers: asHost, payload: {} });
    assert.equal(empty.statusCode, 400);
    assert.equal(empty.json().error.code, 'invalid');
    const badGuild = await inject({ method: 'GET', url: api('/guilds/nope/queue'), headers: asHost });
    assert.equal(badGuild.statusCode, 400);
    const unknown = await inject({ method: 'GET', url: api('/guilds/199999999999999999/queue'), headers: asHost });
    assert.equal(unknown.statusCode, 404);
    const nothing = await inject({
      method: 'POST',
      url: api(`/guilds/${GUILD}/queue`),
      headers: asHost,
      payload: { input: 'nothing' },
    });
    assert.equal(nothing.statusCode, 400);
    // A field the operation does not know is refused, named, and nothing is done: dropped, it let a typo pass as set.
    const extra = await inject({
      method: 'PUT',
      url: api(`/guilds/${GUILD}/player/repeat`),
      headers: asHost,
      payload: { mode: 'queue', volume: 11 },
    });
    assert.deepEqual(
      [extra.statusCode, extra.json().error],
      [400, { code: 'invalid', message: 'volume is not a field of this operation' }],
    );
    const player = await inject({ method: 'GET', url: api(`/guilds/${GUILD}/player`), headers: asHost });
    assert.equal(player.json().repeat, 'off');
    const badJson = await inject({
      method: 'POST',
      url: api(`/guilds/${GUILD}/queue`),
      headers: { ...asHost, 'content-type': 'application/json' },
      payload: '{"input":',
    });
    assert.equal(badJson.statusCode, 400);
    const missing = await inject({ method: 'GET', url: api('/nowhere'), headers: asHost });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error.code, 'not-found');
  });

  it("says what a value may be in words, not in the validator's", async () => {
    const said = async (url: string, payload?: unknown) => {
      const answer = await inject({
        method: payload ? 'PUT' : 'GET',
        url: api(url),
        headers: asHost,
        ...(payload ? { payload } : {}),
      });
      assert.equal(answer.statusCode, 400, url);
      return answer.json().error.message;
    };
    assert.equal(await said('/logs?level=nonsense'), 'level is debug, info, warn or error');
    assert.equal(await said(`/guilds/${GUILD}/history?limit=0`), 'limit is 1 to 200');
    assert.equal(await said(`/guilds/${GUILD}/stats?days=400`), 'days is 1 to 366');
    assert.equal(await said('/guilds/123/player'), 'guild is a Discord server ID, or "local"');
    assert.equal(await said(`/guilds/${GUILD}/player/repeat`, { mode: 'sometimes' }), 'mode is off, track or queue');
    assert.equal(await said(`/guilds/${GUILD}/player/repeat`, { other: 1 }), 'mode is missing');
    // An empty text where some is needed is said to be empty: an empty file imported read "content is the file's text
    // (up to 1 MiB)", as if it were too large.
    const empty = await inject({
      method: 'POST',
      url: api(`/guilds/${GUILD}/playlists/import`),
      headers: asHost,
      payload: { name: 'Mix', content: '' },
    });
    assert.deepEqual([empty.statusCode, empty.json().error.message], [400, 'content is empty']);
  });

  it('takes an empty JSON body as none, and says a body it refuses in its own words, with the limit', async () => {
    const send = async (url: string, headers: Record<string, string>, payload: string | Buffer) => {
      const answer = await inject({ method: 'POST', url: api(url), headers: { ...asHost, ...headers }, payload });
      return [answer.statusCode, answer.json().error?.message ?? 'done'];
    };
    const asJson = { 'content-type': 'application/json' };
    // Many clients send this header with every request: an empty body is no body, taken as {} (it was a 400).
    assert.deepEqual(await send(`/guilds/${GUILD}/playlists/Nope/load`, asJson, ''), [
      404,
      'there is no playlist named "Nope"',
    ]);
    assert.deepEqual(await send(`/guilds/${GUILD}/queue`, asJson, ''), [400, 'input is missing']);
    assert.deepEqual(await send(`/guilds/${GUILD}/queue`, asJson, '  \n'), [400, 'input is missing']);
    // So is an empty body of another type (curl's -d '' sends a form's).
    assert.deepEqual(
      await send(`/guilds/${GUILD}/queue`, { 'content-type': 'application/x-www-form-urlencoded' }, ''),
      [400, 'input is missing'],
    );
    // What Fastify refused before the operation saw it, in jukecord's words.
    assert.deepEqual(await send(`/guilds/${GUILD}/queue`, asJson, '{"input":'), [400, 'the body is not valid JSON']);
    assert.deepEqual(await send(`/guilds/${GUILD}/queue`, asJson, '{"__proto__":{"x":1}}'), [
      400,
      'the body is not valid JSON',
    ]);
    assert.deepEqual(await send(`/guilds/${GUILD}/queue`, { 'content-type': 'text/xml' }, '<add/>'), [
      415,
      'the body must be JSON, sent with Content-Type: application/json',
    ]);
    // A body over the limit names it: every request's, and an imported file's larger one.
    const big = Buffer.from(JSON.stringify({ input: 'x'.repeat(70 * 1024) }));
    assert.deepEqual(await send(`/guilds/${GUILD}/queue`, asJson, big), [
      413,
      'the body is larger than the 64 KiB this request may carry',
    ]);
    const bigger = Buffer.from(JSON.stringify({ name: 'Big', content: 'x'.repeat(2100 * 1024) }));
    assert.deepEqual(await send(`/guilds/${GUILD}/playlists/import`, asJson, bigger), [
      413,
      'the body is larger than the 2 MiB this request may carry',
    ]);
    // Each in Korean too, as the panel says them.
    const korean = (message: string) => sayError(message, 'ko').replaceAll(String.fromCharCode(0xa0), ' ');
    assert.equal(korean('the body is not valid JSON'), '요청 본문이 올바른 JSON이 아님');
    assert.equal(
      korean('the body is larger than the 64 KiB this request may carry'),
      '요청 본문이 이 요청에 담을 수 있는 64 KiB보다 큼',
    );
    assert.equal(
      korean('the body must be JSON, sent with Content-Type: application/json'),
      '요청 본문은 JSON이어야 함(Content-Type: application/json)',
    );
    assert.equal(
      korean('the body is not as long as its Content-Length says'),
      '요청 본문의 길이가 Content-Length와 다름',
    );
  });

  it("refuses a move past the queue's end by its length, and an .env line given to settings set by how to write it", async () => {
    const ids: number[] = [];
    for (const name of ['mv1', 'mv2', 'mv3']) ids.push((await server.store.tracks.upsert(exampleTrack(name))).id);
    const items = await server.queue.add(OTHER_GUILD, ids, 'end', null);
    const moved = await inject({
      method: 'POST',
      url: api(`/guilds/${OTHER_GUILD}/queue/${items[0]?.id}/move`),
      headers: asHost,
      payload: { index: 99999 },
    });
    // It said "position 99999 is outside the queue (0-2)": another word than the field, and no length.
    assert.deepEqual(
      [moved.statusCode, moved.json().error.message],
      [400, 'the queue has 3 tracks: index 99999 is past its end (0 to 2)'],
    );
    assert.equal(
      sayError('the queue has 3 tracks: index 99999 is past its end (0 to 2)', 'ko'),
      '대기열에는 3곡이 있음: 99999번 자리는 끝을 넘음(0~2)',
    );
    await server.queue.clear(OTHER_GUILD);
    // `settings set NAME=VALUE`, as an .env file writes it: said how to write it (it said "say each setting and its
    // value" alone).
    // What the command makes of the words typed (it asks nothing of jukecord for these).
    const lookups = {} as never;
    const set = async (...words: string[]) => COMMANDS['host-settings-change'].request(parseLine(words), lookups);
    await assert.rejects(
      set('JUKECORD_QUEUE_MAX=2000'),
      /^UsageError: write each setting and its value apart, with a space: JUKECORD_QUEUE_MAX 2000$/,
    );
    await assert.rejects(set('queue-max=2000', 'log-level=debug'), /with a space: queue-max 2000$/);
    // A value may hold "=" (an address's query): taken as it is.
    assert.deepEqual((await set('JUKECORD_PUBLIC_URL', 'https://music.example/?a=b')).body, {
      values: { JUKECORD_PUBLIC_URL: 'https://music.example/?a=b' },
    });
  });

  it('refuses a query parameter an operation does not take, as it refuses such a field, naming it', async () => {
    const said = async (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) => {
      const answer = await inject({ method, url: api(url), headers: asHost, ...(payload ? { payload } : {}) });
      return [answer.statusCode, answer.json().error?.message ?? 'done'];
    };
    // A year asked of Wrapped (it takes a period): answered with this year before, as if asked.
    assert.deepEqual(await said('GET', `/guilds/${GUILD}/wrapped?year=2030`), [
      400,
      'year is not a parameter of this operation',
    ]);
    // A place given in the query of an add (it takes it in the body): added at the end before.
    assert.deepEqual(await said('POST', `/guilds/${GUILD}/queue?at=next`, { input: 'one' }), [
      400,
      'at is not a parameter of this operation',
    ]);
    // An operation that takes none, and the ones it takes still taken.
    assert.deepEqual(await said('GET', `/guilds/${GUILD}/player?fresh=1`), [
      400,
      'fresh is not a parameter of this operation',
    ]);
    assert.equal((await said('GET', `/guilds/${GUILD}/history?limit=5`))[0], 200);
    assert.equal(
      sayError('year is not a parameter of this operation', 'ko').replaceAll(String.fromCharCode(0xa0), ' '),
      'year: 이 요청에는 없는 매개변수',
    );
  });

  it('refuses a field an operation does not take, and names the body when it is no object', async () => {
    const said = async (method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => {
      const answer = await inject({
        method,
        url: api(url),
        headers: asHost,
        ...(payload === undefined
          ? {}
          : { payload: JSON.stringify(payload), headers: { ...asHost, 'content-type': 'application/json' } }),
      });
      return [answer.statusCode, answer.json().error?.message ?? 'done'];
    };
    // A typo beside a field it takes, and a field sent to a change that takes none: each named, nothing done.
    assert.deepEqual(await said('POST', `/guilds/${GUILD}/queue/99999/move`, { index: 3, positon: 1 }), [
      400,
      'positon is not a field of this operation',
    ]);
    assert.deepEqual(await said('POST', `/guilds/${GUILD}/player/stop`, { force: true }), [
      400,
      'force is not a field of this operation',
    ]);
    // A change sent with no body at all sets no field: one that needs a field says which ...
    assert.deepEqual(await said('POST', `/guilds/${GUILD}/queue`), [400, 'input is missing']);
    // ... and one whose fields are all optional takes it (the playlist is not there: its own refusal, not the body's).
    assert.deepEqual(await said('POST', `/guilds/${GUILD}/playlists/Nope/load`), [
      404,
      'there is no playlist named "Nope"',
    ]);
    // A body that is not an object has no field to name: it is said to be no object, not " must be object".
    assert.deepEqual(await said('POST', `/guilds/${GUILD}/queue`, []), [400, 'the body must be a JSON object']);
    assert.deepEqual(await said('POST', `/guilds/${GUILD}/queue`, 'one'), [400, 'the body must be a JSON object']);
    // A null, or a yes or no, where the field takes neither: refused, not read as 0 (a null volume muted the channel).
    for (const [method, url, body, message] of [
      ['PUT', '/voice/volume', { percent: null }, 'percent cannot be null'],
      ['PUT', '/voice/volume', { percent: true }, 'percent cannot be true'],
      ['POST', '/player/seek', { positionMs: null }, 'positionMs cannot be null'],
      ['POST', '/queue/1/move', { index: false }, 'index cannot be false'],
    ] as const)
      assert.deepEqual(await said(method, `/guilds/${GUILD}${url}`, body), [400, message], `${url} ${message}`);
    // A number written as text is read, as it was, and a null where the field takes one (the DJ role, taken away).
    assert.deepEqual((await said('PUT', `/guilds/${GUILD}/settings/dj-role`, { roleId: null }))[0], 200);
    assert.deepEqual((await said('POST', `/guilds/${GUILD}/queue/99999/move`, { index: '0' }))[0], 404);
    // A number that is not whole, and a path's item that is no number: what kind of number, with its range.
    assert.deepEqual(await said('POST', `/guilds/${GUILD}/queue/1/move`, { index: 1.5 }), [
      400,
      'index is a whole number, 0 or more',
    ]);
    assert.deepEqual(await said('DELETE', `/guilds/${GUILD}/queue/abc`), [400, 'item is a whole number, 1 or more']);
    // The OpenAPI document says a body is needed only where one of its fields is.
    const document = (await inject({ method: 'GET', url: api('/openapi.json') })).json();
    assert.equal(document.paths['/guilds/{guild}/queue'].post.requestBody.required, true);
    assert.equal(document.paths['/guilds/{guild}/playlists/{name}/load'].post.requestBody.required, false);
  });

  it('answers an address with a broken % in it in its own shape, as every refusal', async () => {
    const answer = await inject({ method: 'GET', url: api(`/guilds/${GUILD}/playlists/%ZZ/export`), headers: asHost });
    assert.equal(answer.statusCode, 400);
    assert.deepEqual(answer.json(), { error: { code: 'invalid', message: 'the address has a broken % in it' } });
  });

  it('has Korean for what a request that does not fit is told, the field kept as the API names it', () => {
    // The panel shows these in Korean too: "Item is 1 or more" and "Name is empty" were shown in English.
    const korean = (message: string) => sayError(message, 'ko').replaceAll(String.fromCharCode(0xa0), ' ');
    assert.equal(korean('the body must be a JSON object'), '요청 본문은 JSON 객체여야 함');
    assert.equal(korean('positon is not a field of this operation'), 'positon: 이 요청에는 없는 필드');
    assert.equal(korean('input is missing'), 'input: 값이 없음');
    assert.equal(korean('percent cannot be null'), 'percent: null은 쓸 수 없음');
    assert.equal(korean('the address has a broken % in it'), '주소에 잘못 쓴 %가 있음');
    assert.equal(korean('name is empty'), 'name: 비어 있음');
    assert.equal(korean('name is at most 100 characters'), 'name: 최대 100자');
    assert.equal(korean('item is a whole number, 1 or more'), 'item: 1 이상의 정수');
    assert.equal(korean('limit is a whole number, 1 to 200'), 'limit: 1부터 200까지의 정수');
    assert.equal(korean('positionMs is a number, 0 or more'), 'positionMs: 0 이상의 수');
    assert.equal(korean('limit is 1 to 200'), 'limit: 1부터 200까지');
    assert.equal(korean('tracks is 0 or more'), 'tracks: 0 이상');
    assert.equal(korean('mode is off, track or queue'), 'mode: off, track, queue 중 하나');
    assert.equal(korean('scope is read, control or admin'), 'scope: read, control, admin 중 하나');
    // A message with words of its own for one field keeps them.
    assert.equal(korean('days is 1 to 366'), '기간은 1일부터 366일까지');
  });

  it("takes a login link's scope from the body as from the query, the query's first", async () => {
    const link = async (url: string, payload?: unknown) => {
      const answer = await inject({
        method: 'POST',
        url: api(url),
        headers: asHost,
        ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
      });
      assert.equal(answer.statusCode, 200, url);
      // Whom the link logs in, as the browser that follows it is told by /me.
      const code = new URL(answer.json().url as string).pathname.split('/').at(-1);
      const used = await inject({ method: 'POST', url: '/auth/link', payload: { code } });
      const cookie = String(used.headers['set-cookie']).split(';')[0] ?? '';
      const me = (await inject({ method: 'GET', url: api('/me'), headers: { cookie } })).json();
      return [answer.json().scope, me.kind, me.scope];
    };
    // The body's scope, as every other change takes its options: it was dropped, and the link logged in the host.
    assert.deepEqual(await link('/login-links', { scope: 'read' }), ['read', 'friend', 'read']);
    // The query's, as before, and the query's over the body's when both say one.
    assert.deepEqual(await link('/login-links?scope=control'), ['control', 'friend', 'control']);
    assert.deepEqual(await link('/login-links?scope=read', { scope: 'admin' }), ['read', 'friend', 'read']);
    // Neither: the host's own link.
    assert.deepEqual(await link('/login-links'), ['admin', 'host', 'admin']);
    // A scope jukecord does not have is refused, in the body as in the query.
    const wrong = await inject({ method: 'POST', url: api('/login-links'), headers: asHost, payload: { scope: 'dj' } });
    assert.deepEqual([wrong.statusCode, wrong.json().error.message], [400, 'scope is read, control or admin']);
  });

  it("refuses a playlist name with a line break, another control character or a mark that turns the text's direction", async () => {
    await server.queue.add(GUILD, [(await server.store.tracks.upsert(exampleTrack('marked'))).id], 'end', null);
    const send = (method: 'POST' | 'PATCH', url: string, payload: Record<string, unknown>) =>
      inject({ method, url: api(url), headers: asHost, payload });
    const refused =
      "a playlist name cannot hold line breaks, other control characters or marks that turn the text's direction";
    // The marks that turn the text, made from their codes: written as they are, they turn this file's own text.
    const [RLO, LRI, LRO] = [0x202e, 0x2066, 0x202d].map((code) => String.fromCharCode(code));
    // A line break broke every list the name is shown in, and a right-to-left override turned what follows it.
    for (const name of [
      'line1\nline2',
      `Friday${RLO}evil`,
      'tab\there',
      `an${LRI}isolate`,
      'del\u007Fete',
      'c1\u0085',
    ]) {
      const saved = await send('POST', `/guilds/${GUILD}/playlists`, { name });
      assert.deepEqual([saved.statusCode, saved.json().error.message], [400, refused], JSON.stringify(name));
    }
    // A name with letters of every kind is kept, spaces at its ends trimmed as before.
    const kept = await send('POST', `/guilds/${GUILD}/playlists`, { name: '  금요일 밤 ✨ عربي  ' });
    assert.deepEqual([kept.statusCode, kept.json().name], [200, '금요일 밤 ✨ عربي']);
    // A rename and an import hold to the same rule.
    const renamed = await send('PATCH', `/guilds/${GUILD}/playlists/${encodeURIComponent('금요일 밤 ✨ عربي')}`, {
      name: `a${LRO}b`,
    });
    assert.deepEqual([renamed.statusCode, renamed.json().error.message], [400, refused]);
    const imported = await send('POST', `/guilds/${GUILD}/playlists/import`, {
      name: 'x\ny',
      content: 'https://example.com/watch?v=marked',
    });
    assert.deepEqual([imported.statusCode, imported.json().error.message], [400, refused]);
    assert.equal(
      sayError(refused, 'ko').replaceAll(String.fromCharCode(0xa0), ' '),
      '플레이리스트 이름에는 줄바꿈 같은 제어 문자나 글의 방향을 바꾸는 문자를 쓸 수 없음',
    );
    // A name kept from before such names were refused: its file's name has none of those marks.
    assert.equal(fileName(`Friday${RLO}evil\nnight`, 'm3u'), 'Friday_evil_night.m3u');
    await server.queue.clear(GUILD);
    for (const playlist of await server.store.playlists.list(GUILD)) await server.store.playlists.remove(playlist.id);
  });

  it('answers a playlist name that is taken with 409, as the guide’s table of errors says', async () => {
    // Two lists: the second renamed to the first's name.
    await server.queue.add(GUILD, [(await server.store.tracks.upsert(exampleTrack('named'))).id], 'end', null);
    for (const name of ['Morning', 'Evening']) {
      const saved = await inject({
        method: 'POST',
        url: api(`/guilds/${GUILD}/playlists`),
        headers: asHost,
        payload: { name },
      });
      assert.equal(saved.statusCode, 200, name);
    }
    const taken = await inject({
      method: 'PATCH',
      url: api(`/guilds/${GUILD}/playlists/Evening`),
      headers: asHost,
      payload: { name: 'Morning' },
    });
    assert.deepEqual([taken.statusCode, taken.json().error.code], [409, 'conflict']);
    // The guide put the taken name under 400 (invalid); it is a conflict with a list there is.
    const guide = fs.readFileSync(fileURLToPath(new URL('../../docs/API.md', import.meta.url)), 'utf8');
    // The rows of "## Errors" by their status and code (the directory form's table has a 409 of its own).
    const row = (status: number, code: string) =>
      guide.split('\n').find((line) => new RegExp(`^\\|\\s+${status} \\| \`${code}\``).test(line));
    assert.match(row(409, 'conflict') ?? '', /a playlist name that is taken/);
    assert.doesNotMatch(row(400, 'invalid') ?? '', /taken/);
    // Each kept for the next tests as it was: the queue empty, no lists.
    await server.queue.clear(GUILD);
    for (const playlist of await server.store.playlists.list(GUILD)) await server.store.playlists.remove(playlist.id);
  });

  it('keeps a read token to looking', async () => {
    const created = await inject({
      method: 'POST',
      url: api('/tokens'),
      headers: asHost,
      payload: { name: 'viewer', scope: 'read' },
    });
    const token = created.json().token as string;
    const headers = { authorization: `Bearer ${token}` };
    assert.equal((await inject({ method: 'GET', url: api(`/guilds/${GUILD}/queue`), headers })).statusCode, 200);
    const change = await inject({ method: 'POST', url: api(`/guilds/${GUILD}/queue/shuffle`), headers });
    assert.equal(change.statusCode, 403);
    assert.equal((await inject({ method: 'GET', url: api('/tokens'), headers })).statusCode, 403);
  });

  it('needs the CSRF header for changes made with a session cookie', async () => {
    const { cookie, csrf } = await sessionFor(server, ALICE);
    assert.equal(
      (await inject({ method: 'GET', url: api(`/guilds/${GUILD}/queue`), headers: { cookie } })).statusCode,
      200,
    );
    const without = await inject({ method: 'POST', url: api(`/guilds/${GUILD}/queue/shuffle`), headers: { cookie } });
    assert.equal(without.statusCode, 403);
    assert.match(without.json().error.message, /CSRF/);
    const withIt = await inject({
      method: 'POST',
      url: api(`/guilds/${GUILD}/queue/shuffle`),
      headers: { cookie, [CSRF_HEADER]: csrf },
    });
    assert.equal(withIt.statusCode, 200);
    const me = await inject({ method: 'GET', url: api('/me'), headers: { cookie } });
    assert.deepEqual([me.json().kind, me.json().name, me.json().csrf], ['user', 'Alice', csrf]);
  });

  it('applies the DJ role and membership to a Discord login', async () => {
    const { cookie, csrf } = await sessionFor(server, ALICE);
    const headers = { cookie, [CSRF_HEADER]: csrf };
    // Not a member of the other server.
    assert.equal((await inject({ method: 'GET', url: api(`/guilds/${OTHER_GUILD}/queue`), headers })).statusCode, 403);
    // Setting the DJ role needs Manage Server, which Alice does not have.
    const set = await inject({
      method: 'PUT',
      url: api(`/guilds/${GUILD}/settings/dj-role`),
      headers,
      payload: { roleId: DJ_ROLE },
    });
    assert.equal(set.statusCode, 403);
    const byHost = await inject({
      method: 'PUT',
      url: api(`/guilds/${GUILD}/settings/dj-role`),
      headers: asHost,
      payload: { roleId: DJ_ROLE },
    });
    assert.equal(byHost.json().djRoleId, DJ_ROLE);
    // Alice cannot change the music now (the membership answer is fresh enough; the rule is read on every call).
    const shuffle = await inject({ method: 'POST', url: api(`/guilds/${GUILD}/queue/shuffle`), headers });
    assert.equal(shuffle.statusCode, 403);
    assert.match(shuffle.json().error.message, /DJ role/);
    // The role deleted in Discord since: it counts as none, for changes and in the settings shown.
    await server.store.settings.setDjRole(GUILD, '500000000000000099');
    const again = await inject({ method: 'POST', url: api(`/guilds/${GUILD}/queue/shuffle`), headers });
    assert.equal(again.statusCode, 200);
    const shown = await inject({ method: 'GET', url: api(`/guilds/${GUILD}/settings`), headers });
    assert.equal(shown.json().djRoleId, null);
    await inject({
      method: 'PUT',
      url: api(`/guilds/${GUILD}/settings/dj-role`),
      headers: asHost,
      payload: { roleId: null },
    });
    // Bob is in no server at all.
    const bob = await sessionFor(server, BOB);
    assert.deepEqual(
      (await inject({ method: 'GET', url: api('/guilds'), headers: { cookie: bob.cookie } })).json(),
      [],
    );
  });

  it('sets the alerts channel for people who can manage the server, to a channel the bot may post in', async () => {
    const { cookie, csrf } = await sessionFor(server, ALICE);
    const headers = { cookie, [CSRF_HEADER]: csrf };
    const set = (payload: unknown, as: Record<string, string> = asHost) =>
      inject({
        method: 'PUT',
        url: api(`/guilds/${GUILD}/settings/alerts-channel`),
        headers: as,
        payload: payload as never,
      });
    // Alice may not: choosing it needs Manage Server.
    const refused = await set({ channelId: ALERTS_CHANNEL }, headers);
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.json().error.message, 'only people who can manage the server can choose the alerts channel');
    // A channel the bot cannot post in (or not this server's) is refused.
    assert.equal((await set({ channelId: '600000000000000099' })).statusCode, 404);
    const chosen = await set({ channelId: ALERTS_CHANNEL });
    assert.equal(chosen.statusCode, 200);
    assert.deepEqual(
      { id: chosen.json().alertsChannelId, channels: chosen.json().channels },
      { id: ALERTS_CHANNEL, channels: [{ id: ALERTS_CHANNEL, name: 'jukecord-alerts' }] },
    );
    // Anyone may see where it is; nowhere again with null.
    const shown = await inject({ method: 'GET', url: api(`/guilds/${GUILD}/settings`), headers });
    assert.equal(shown.json().alertsChannelId, ALERTS_CHANNEL);
    assert.equal((await set({ channelId: null })).json().alertsChannelId, null);
  });

  it('keeps the host operations to the host', async () => {
    const { cookie } = await sessionFor(server, ALICE);
    assert.equal((await inject({ method: 'GET', url: api('/logs'), headers: { cookie } })).statusCode, 403);
    assert.equal((await inject({ method: 'GET', url: api('/logs'), headers: asHost })).statusCode, 200);
    assert.equal((await inject({ method: 'GET', url: api('/doctor'), headers: asHost })).json().ok, true);
  });

  it('logs a browser in once with a login link', async () => {
    const link = await inject({ method: 'POST', url: api('/login-links'), headers: asHost });
    const url = new URL(link.json().url as string);
    assert.equal(url.origin, 'http://localhost:8795');
    // The link's address is the panel's page, which sends its code.
    const code = /^\/auth\/link\/([\w-]+)$/.exec(url.pathname)?.[1];
    const used = await inject({ method: 'POST', url: '/auth/link', payload: { code } });
    assert.equal(used.statusCode, 200);
    const setCookie = String(used.headers['set-cookie']);
    assert.match(setCookie, new RegExp(`^${SESSION_COOKIE}=`));
    const me = await inject({ method: 'GET', url: api('/me'), headers: { cookie: setCookie.split(';')[0] } });
    assert.equal(me.json().kind, 'host');
    const again = await inject({ method: 'POST', url: '/auth/link', payload: { code } });
    assert.deepEqual(
      [again.statusCode, again.json().error.message],
      [404, 'this login link was used already or has expired'],
    );
    // Nothing that is no code is taken for one.
    for (const payload of [{}, { code: 7 }, { code: '' }])
      assert.equal((await inject({ method: 'POST', url: '/auth/link', payload })).statusCode, 404);
  });

  it('removes a session cookie that no longer logs in', async () => {
    const stale = await inject({
      method: 'GET',
      url: api('/me'),
      headers: { cookie: `${SESSION_COOKIE}=gone` },
      remoteAddress: '10.9.9.9',
    });
    assert.equal(stale.statusCode, 401);
    assert.match(String(stale.headers['set-cookie']), /Max-Age=0/);
  });

  it('blocks an address after 20 failed logins, for credentials that do not work only', async () => {
    const from = (remoteAddress: string, headers: Record<string, string> = {}, url = api('/me')) =>
      inject({ method: 'GET', url, headers, remoteAddress });
    for (let i = 0; i < 20; i += 1) await from('10.0.0.7', { authorization: 'Bearer jkc_wrong' });
    // Another wrong guess is refused for a while, as is a session cookie that does not work.
    const refused = await from('10.0.0.7', { authorization: 'Bearer jkc_wrong-again' });
    assert.equal(refused.statusCode, 429);
    assert.equal(refused.json().error.code, 'too-many');
    // When to ask again: the end of the ten minutes that began at the first failure (it said "wait ten minutes" with no
    // Retry-After, so the command line exited 1, not 4 as for every "try again later").
    const after = Number(refused.headers['retry-after']);
    assert.ok(after > 590 && after <= 600, `Retry-After ${after}`);
    assert.equal(refused.json().error.message, 'too many failed logins from this address; try again in 10 minutes');
    assert.equal((await from('10.0.0.7', { cookie: `${SESSION_COOKIE}=stale` })).statusCode, 429);
    // A credential that works still gets in from that address: one stale browser does not lock out the household.
    assert.equal((await from('10.0.0.7', asHost)).statusCode, 200);
    const alice = await sessionFor(server, ALICE);
    assert.equal((await from('10.0.0.7', { cookie: alice.cookie })).statusCode, 200);
    // No credential at all is not an attempt: the public status answers, the rest asks for a login.
    assert.equal((await from('10.0.0.7', {}, api('/status'))).statusCode, 200);
    assert.equal((await from('10.0.0.7')).statusCode, 401);
    // A login link the host just made works from there too; a used one says the address is blocked.
    const link = await server.auth.createLink();
    const open = () =>
      inject({ method: 'POST', url: '/auth/link', payload: { code: link.code }, remoteAddress: '10.0.0.7' });
    // Its address opened by a chat that shows a preview of it uses nothing up: the panel's page sends the code.
    for (const method of ['GET', 'HEAD'] as const) {
      const seen = await inject({ method, url: `/auth/link/${link.code}`, remoteAddress: '10.0.0.9' });
      assert.equal(seen.headers['set-cookie'], undefined);
    }
    const used = await open();
    assert.deepEqual(used.json(), { ok: true });
    assert.match(String(used.headers['set-cookie']), new RegExp(`${SESSION_COOKIE}=`));
    const again = await open();
    // The login page is told how long, in seconds, for its words.
    assert.equal(again.statusCode, 429);
    assert.match(String(again.headers['retry-after']), /^(59\d|600)$/);
    // Other addresses are not affected.
    assert.equal((await from('10.0.0.8', { authorization: 'Bearer jkc_wrong' })).statusCode, 401);
  });

  it('serves the OpenAPI document with every operation and only references that resolve', async () => {
    const document = (await inject({ method: 'GET', url: api('/openapi.json') })).json() as {
      paths: Record<string, Record<string, { operationId: string }>>;
      components: { schemas: Record<string, unknown> };
    };
    const ids = Object.values(document.paths).flatMap((methods) => Object.values(methods).map((op) => op.operationId));
    for (const name of OPERATIONS) assert.ok(ids.includes(name), `${name} is missing from the document`);
    assert.equal(new Set(ids).size, ids.length);
    for (const name of OPERATIONS) {
      const spec = API[name];
      assert.equal(document.paths[spec.path]?.[spec.method.toLowerCase()]?.operationId, name);
    }
    // The browser's own endpoints, which are not JSON operations, are listed too.
    for (const route of [
      '/guilds/{guild}/tracks/{track}/audio',
      '/guilds/{guild}/tracks/{track}/cover',
      '/guilds/{guild}/search/cover',
      '/events',
    ]) {
      assert.ok(document.paths[route]?.get, `${route} is missing from the document`);
    }
    const refs = [...JSON.stringify(document).matchAll(/"\$ref":"#\/components\/schemas\/(\w+)"/g)].map((m) => m[1]);
    assert.ok(refs.length > 20);
    for (const ref of refs) assert.ok(ref && ref in document.components.schemas, `${ref} does not resolve`);
  });

  it('answers health, readiness and metrics', async () => {
    assert.equal((await inject({ method: 'GET', url: '/healthz' })).body, 'ok\n');
    assert.deepEqual((await inject({ method: 'GET', url: '/readyz' })).json(), {
      ready: true,
      discord: true,
      parts: {
        database: { state: 'ok', required: true, kind: 'sqlite' },
        bus: { state: 'ok', required: true, kind: 'in-process' },
        cache: { state: 'ok', required: true, kind: 'memory' },
        discord: { state: 'ok', required: false },
      },
    });
    const metrics = (await inject({ method: 'GET', url: '/metrics' })).body;
    assert.match(metrics, /^jukecord_info\{version="\d+\.\d+\.\d+.*"\} 1$/m);
    assert.match(metrics, /^jukecord_players\{status="loading"\} 1$/m);
    assert.match(metrics, /^jukecord_http_responses_total\{class="2xx"\} \d+$/m);
  });

  it('keeps the metrics from the internet: nothing through the proxy or from a public address', async () => {
    // From a machine beside jukecord (the cluster, the same network): the numbers.
    assert.equal((await inject({ method: 'GET', url: '/metrics', remoteAddress: '10.1.2.3' })).statusCode, 200);
    // Through the reverse proxy, which adds X-Forwarded-For, or from a public address: an unknown path.
    const proxied = await inject({ method: 'GET', url: '/metrics', headers: { 'x-forwarded-for': '203.0.113.9' } });
    assert.equal(proxied.statusCode, 404);
    assert.equal((await inject({ method: 'GET', url: '/metrics', remoteAddress: '203.0.113.9' })).statusCode, 404);
    // The standard header a proxy may send instead says the same.
    const standard = await inject({ method: 'GET', url: '/metrics', headers: { forwarded: 'for=198.51.100.7' } });
    assert.equal(standard.statusCode, 404);
  });

  it('sends security headers, and no caching of API answers', async () => {
    const page = await inject({
      method: 'GET',
      url: '/stats',
      headers: { accept: 'text/html', host: 'localhost:8795' },
    });
    assert.equal(page.statusCode, 200);
    assert.match(
      String(page.headers['content-security-policy']),
      /default-src 'self'.*connect-src 'self' ws:\/\/localhost:8795/,
    );
    // Pictures from jukecord (covers, search results) and Discord's avatars and icons only: no other site's.
    assert.match(
      String(page.headers['content-security-policy']),
      /img-src 'self' data: https:\/\/cdn\.discordapp\.com;/,
    );
    assert.equal(page.headers['x-content-type-options'], 'nosniff');
    const answer = await inject({ method: 'GET', url: api('/status') });
    assert.equal(answer.headers['cache-control'], 'no-store');
  });

  it("serves a server's queued track with Range, and nothing else", async () => {
    const track = await server.store.tracks.upsert(exampleTrack('audio'));
    const url = api(`/guilds/${GUILD}/tracks/${track.id}/audio`);
    // Not queued anywhere yet: not served, whatever the cache holds.
    assert.equal((await inject({ method: 'GET', url, headers: asHost })).statusCode, 404);
    // A track "number" that is not one is not looked for at all.
    for (const odd of ['abc', '0', '1.5', '99999999999999999999']) {
      const answer = await inject({ method: 'GET', url: api(`/guilds/${GUILD}/tracks/${odd}/audio`), headers: asHost });
      assert.equal(answer.statusCode, 404, odd);
    }
    await server.queue.add(GUILD, [track.id], 'end', null);
    assert.equal((await inject({ method: 'GET', url, headers: asHost })).statusCode, 409);
    const key = MediaCache.keyOf(track.source);
    const tmp = server.cache.tmpPath(key);
    fs.writeFileSync(tmp, Buffer.alloc(1000, 7));
    server.cache.commit(key, tmp, { source: track.source, durationMs: 1000, loudness: null });
    const whole = await inject({ method: 'GET', url, headers: asHost });
    assert.equal(whole.statusCode, 200);
    assert.match(String(whole.headers['content-type']), /^audio\/ogg/);
    assert.equal(whole.rawPayload.length, 1000);
    // A track's file never changes: browsers keep it for a day (the panel files' "no-cache" must not replace it).
    assert.equal(whole.headers['cache-control'], 'private, max-age=86400');
    const part = await inject({ method: 'GET', url, headers: { ...asHost, range: 'bytes=100-199' } });
    assert.equal(part.statusCode, 206);
    assert.equal(part.rawPayload.length, 100);
    // Past the end: 416 with the file's size, which a player learns it by, and nothing kept (it was kept for a day).
    const past = await inject({ method: 'GET', url, headers: { ...asHost, range: 'bytes=99999999-' } });
    assert.equal(past.statusCode, 416);
    assert.equal(past.headers['content-range'], 'bytes */1000');
    assert.equal(past.headers['cache-control'], 'no-store');
    assert.deepEqual(past.json(), { error: { code: 'invalid', message: 'that range is past the end of the audio' } });
    // A Range that does not parse is no Range at all: the file goes whole (it was a 416 too).
    for (const range of ['bytes=abc', 'bytes=5-2', 'items=0-10', 'bytes=']) {
      const ignored = await inject({ method: 'GET', url, headers: { ...asHost, range } });
      assert.deepEqual([ignored.statusCode, ignored.rawPayload.length], [200, 1000], range);
    }
    // The last bytes, and one range of a list that has bytes in it, are served as before.
    const tail = await inject({ method: 'GET', url, headers: { ...asHost, range: 'bytes=-10' } });
    assert.deepEqual([tail.statusCode, tail.rawPayload.length], [206, 10]);
    const within = await inject({ method: 'GET', url, headers: { ...asHost, range: 'bytes=5000-6000, 0-9' } });
    assert.equal(within.statusCode === 206 || within.statusCode === 200, true);
    assert.equal((await inject({ method: 'GET', url })).statusCode, 401);
    // Through another server's path: that server does not have it.
    assert.equal(
      (await inject({ method: 'GET', url: api(`/guilds/${OTHER_GUILD}/tracks/${track.id}/audio`), headers: asHost }))
        .statusCode,
      404,
    );
    // A member of neither server cannot ask at all.
    const stranger = await sessionFor(server, BOB);
    assert.equal((await inject({ method: 'GET', url, headers: { cookie: stranger.cookie } })).statusCode, 403);
  });
});

describe('the HTTP API in browser-only mode', () => {
  it('has the one local queue', async () => {
    const server = await testServer({ browserOnly: true, found: { one: [exampleTrack('a')] } });
    try {
      const guilds = await server.web.app.inject({ method: 'GET', url: api('/guilds'), headers: asHost });
      assert.deepEqual(
        guilds.json().map((guild: { id: string }) => guild.id),
        ['local'],
      );
      const status = await server.web.app.inject({ method: 'GET', url: api('/status') });
      assert.equal(status.json().mode, 'browser-only');
      const voice = await server.web.app.inject({ method: 'GET', url: api('/guilds/local/voice'), headers: asHost });
      assert.deepEqual(voice.json(), { current: null, channels: [] });
      const join = await server.web.app.inject({
        method: 'PUT',
        url: api('/guilds/local/voice'),
        headers: asHost,
        payload: {},
      });
      assert.equal(join.statusCode, 503);
    } finally {
      await server.close();
    }
  });
});

describe('failed logins with Discord', () => {
  it('does not count a state that is no login of this browser, and lets twenty failed trades at once reach Discord', async () => {
    let trades = 0;
    const fetcher = (async (url: string | URL) => {
      if (String(url).endsWith('/oauth2/token')) {
        trades += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return new Response('{"error":"invalid_grant"}', { status: 400 });
      }
      return new Response(null);
    }) as typeof fetch;
    const server = await testServer({
      fetch: fetcher,
      oauth: {
        clientId: '108876543210987654',
        clientSecret: 's',
        redirectUri: 'http://localhost:8795/auth/callback',
        api: 'https://discord.test/api',
        authorize: 'https://discord.test/oauth2/authorize',
      },
    });
    try {
      const app = server.web.app;
      // Twenty-five images on some page pointing at the way back: no state of this browser, not counted.
      for (let i = 0; i < 25; i += 1) {
        const image = await app.inject({
          method: 'GET',
          url: '/auth/callback?code=c&state=x',
          remoteAddress: '10.6.0.1',
        });
        assert.equal(image.headers.location, '/login?error=expired');
      }
      assert.equal(trades, 0);
      // Thirty logins started, their codes refused by Discord, all brought back at once from one address.
      const ways = await Promise.all(
        Array.from({ length: 30 }, async () => {
          const start = await app.inject({ method: 'GET', url: '/auth/login', remoteAddress: '10.6.0.1' });
          return {
            state: new URL(String(start.headers.location)).searchParams.get('state') ?? '',
            cookie: String(start.headers['set-cookie']).split(';')[0] ?? '',
          };
        }),
      );
      const answers = await Promise.all(
        ways.map(({ state, cookie }) =>
          app.inject({
            method: 'GET',
            url: `/auth/callback?code=bad&state=${state}`,
            headers: { cookie },
            remoteAddress: '10.6.0.1',
          }),
        ),
      );
      assert.equal(trades, 20);
      assert.equal(answers.filter((answer) => answer.headers.location === '/login?error=failed').length, 20);
      assert.equal(
        answers.filter((answer) => /^\/login\?error=too-many&retry=\d+$/.test(String(answer.headers.location))).length,
        10,
      );
    } finally {
      await server.close();
    }
  });
});

describe('logging in with Discord through the server', () => {
  it('lets members in, sends others back with the reason, and keeps the state cookie to one login', async () => {
    const fetcher = (async (url: string | URL) => {
      if (String(url).endsWith('/oauth2/token')) return Response.json({ access_token: 'a' });
      if (String(url).endsWith('/users/@me'))
        return Response.json({ id: ALICE, username: 'alice', global_name: 'Alice' });
      return new Response(null);
    }) as typeof fetch;
    const server = await testServer({
      fetch: fetcher,
      oauth: {
        clientId: '108876543210987654',
        clientSecret: 's',
        redirectUri: 'http://localhost:8795/auth/callback',
        api: 'https://discord.test/api',
        authorize: 'https://discord.test/oauth2/authorize',
      },
    });
    try {
      const app = server.web.app;
      const login = async () => {
        const start = await app.inject({ method: 'GET', url: '/auth/login?next=/stats' });
        assert.equal(start.statusCode, 302);
        const state = new URL(String(start.headers.location)).searchParams.get('state');
        const stateCookie = String(start.headers['set-cookie']).split(';')[0];
        return app.inject({
          method: 'GET',
          url: `/auth/callback?code=c&state=${state}`,
          headers: { cookie: stateCookie },
        });
      };
      // Just started, Discord's server list not here yet: "still connecting", and not counted as a failed login
      // (21 of them would pass the limit of 20).
      server.directory.serversKnown = false;
      for (let i = 0; i < 21; i += 1) {
        assert.equal((await login()).headers.location, '/login?error=connecting');
      }
      const early = await app.inject({ method: 'GET', url: api('/guilds'), headers: asHost });
      assert.equal(early.statusCode, 503);
      assert.equal(early.json().error.code, 'unavailable');
      // "Try again in a moment" says when, as every busy answer does (the command line's exit code 4 reads it).
      assert.equal(early.headers['retry-after'], '2');
      server.directory.serversKnown = true;
      const stranger = await login();
      assert.equal(stranger.headers.location, '/login?error=not-a-member');
      server.directory.join(GUILD, ALICE);
      const member = await login();
      assert.equal(member.headers.location, '/stats');
      const session = [member.headers['set-cookie']].flat().find((value) => String(value).startsWith(SESSION_COOKIE));
      assert.ok(session);
      const me = await app.inject({
        method: 'GET',
        url: api('/me'),
        headers: { cookie: String(session).split(';')[0] },
      });
      assert.equal(me.json().name, 'Alice');
      const cancelled = await app.inject({ method: 'GET', url: '/auth/callback?error=access_denied' });
      assert.equal(cancelled.headers.location, '/login?error=cancelled');
    } finally {
      await server.close();
    }
  });
});

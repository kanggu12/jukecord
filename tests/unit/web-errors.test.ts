/**
 * What the API answers when the request is not the problem, or is: a database that stops answering is jukecord's
 * trouble for now (503, with when to ask again, never its address), and a token's name the store refuses is the
 * request's mistake (400), where only a login that may not make the token is forbidden (403).
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { ConnectionError, DATABASE_DOWN, DATABASE_RETRY_MS } from '../../src/store/network.ts';
import { asHost, type TestServer, testServer } from '../support/web.ts';

describe('the API, when a request meets trouble', () => {
  const servers: TestServer[] = [];
  after(async () => {
    for (const server of servers) await server.close();
  });

  it('answers 503 with Retry-After while the database does not answer, never naming it', async () => {
    const server = await testServer({ browserOnly: true });
    servers.push(server);
    // The tokens' list, as it fails when the database went away under the request (the address stays in the log).
    server.store.tokens.list = async () => {
      throw new ConnectionError('PostgreSQL at db.example.internal:5432 closed the connection', true);
    };
    const answer = await server.web.app.inject({ method: 'GET', url: '/api/v1/tokens', headers: asHost });
    assert.equal(answer.statusCode, 503);
    assert.equal(answer.headers['retry-after'], String(DATABASE_RETRY_MS / 1000));
    assert.deepEqual(answer.json(), { error: { code: 'unavailable', message: DATABASE_DOWN } });
    assert.doesNotMatch(answer.body, /db\.example\.internal/);
  });

  it("answers a token's name the store refuses as invalid, and a database that does not answer as unavailable", async () => {
    const server = await testServer({ browserOnly: true });
    servers.push(server);
    const create = (name: string) =>
      server.web.app.inject({
        method: 'POST',
        url: '/api/v1/tokens',
        headers: asHost,
        payload: { name, scope: 'read' },
      });
    // A NUL in the name: the store refuses it on every database alike, and it is the request's mistake.
    const nul = await create('tea\u0000time');
    assert.equal(nul.statusCode, 400);
    assert.equal(nul.json().error.code, 'invalid');
    // A good name still makes a token.
    assert.equal((await create('tea time')).statusCode, 200);
    // The database gone while the token is written: asked again later, not refused.
    server.store.tokens.create = async () => {
      throw new ConnectionError('MySQL at db.example.internal:3306 closed the connection', true);
    };
    const down = await create('later');
    assert.equal(down.statusCode, 503);
    assert.equal(down.json().error.code, 'unavailable');
  });

  it("answers a lookup that met a moment's trouble 503 with when to ask again, one about the address 404", async () => {
    // What yt-dlp (or the address guard) says, by the input whose lookup it ends.
    const failing = {
      'http://slow.example/a.ogg': 'yt-dlp took longer than 10 s',
      'http://offline.example/a':
        'ERROR: [generic] Unable to download webpage: <urlopen error [Errno -3] Temporary failure in name resolution>',
      'http://proxied.example/a':
        'the proxy http://proxy.example:3128 answered 407 Proxy Authentication Required for proxied.example',
      'https://youtu.be/aaaaaaaaaaa': "ERROR: [youtube] aaaaaaaaaaa: Sign in to confirm you're not a bot",
      'https://youtu.be/bbbbbbbbbbb': 'ERROR: [youtube] bbbbbbbbbbb: HTTP Error 503: Service Unavailable',
      'https://youtu.be/ccccccccccc':
        'yt-dlp 2025.04.30 is too old for YouTube, which needs 2025.11.12 or newer; it said: ERROR: no such option',
      'https://youtu.be/ddddddddddd': 'ERROR: [youtube] ddddddddddd: Video unavailable',
      'http://nowhere.example/a': 'ERROR: getaddrinfo ENOTFOUND nowhere.example',
      'gone words': 'nothing was found',
      // One site that does not take the connection (a media server at home turned off): that site's, not a moment's.
      'http://home.example:8096/a.ogg':
        "yt-dlp failed: ERROR: [generic] Unable to download webpage: [Errno 111] Connection refused (caused by TransportError('[Errno 111] Connection refused'))",
    };
    const server = await testServer({ browserOnly: true, failing });
    servers.push(server);
    const add = async (input: string) => {
      const answer = await server.web.app.inject({
        method: 'POST',
        url: '/api/v1/guilds/local/queue',
        headers: asHost,
        payload: { input },
      });
      return [answer.statusCode, answer.json().error.code, answer.headers['retry-after'] ?? null];
    };
    // A moment's trouble: the time limit, no network, a proxy's refusal, YouTube's check for bots, the site's own.
    for (const input of Object.keys(failing).slice(0, 5)) {
      assert.deepEqual(await add(input), [503, 'unavailable', '30'], input);
    }
    // A yt-dlp too old for YouTube: unavailable until the host updates it, with no time to ask again.
    assert.deepEqual(await add('https://youtu.be/ccccccccccc'), [503, 'unavailable', null]);
    // About the address itself: not found, as before.
    for (const input of ['https://youtu.be/ddddddddddd', 'http://nowhere.example/a', 'gone words']) {
      assert.deepEqual(await add(input), [404, 'not-found', null], input);
    }
    // A refused connection is the site's, said so, with no time to ask again (it was "jukecord cannot reach the
    // internet", 503, which a script asked again for ever).
    assert.deepEqual(await add('http://home.example:8096/a.ogg'), [404, 'not-found', null]);
    const refused = await server.web.app.inject({
      method: 'POST',
      url: '/api/v1/guilds/local/queue',
      headers: asHost,
      payload: { input: 'http://home.example:8096/a.ogg' },
    });
    assert.equal(refused.json().error.message, 'the site did not take the connection');
  });
});

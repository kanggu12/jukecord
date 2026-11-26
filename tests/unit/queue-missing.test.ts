/**
 * A queue item that is not in the queue (played, removed or moved away meanwhile), as the API answers a request about
 * it: not found (404), in the same words, whether the request was to remove it, to move it or to play it now. A move
 * and a jump answered 400 "item N is not in the queue" where a remove answered 404, and the guide says 404.
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { API_PREFIX } from '../../src/web/api.ts';
import { asHost, GUILD, type TestServer, testServer } from '../support/web.ts';

describe('a queue item that is not in the queue', () => {
  const servers: TestServer[] = [];
  after(async () => {
    for (const server of servers) await server.close();
  });

  it('is not found (404) for a remove, a move and a jump alike', async () => {
    const server = await testServer();
    servers.push(server);
    const ask = (method: 'DELETE' | 'POST', url: string, payload?: Record<string, unknown>) =>
      server.web.app.inject({
        method,
        url: `${API_PREFIX}/guilds/${GUILD}/queue${url}`,
        headers: asHost,
        ...(payload === undefined ? {} : { payload }),
      });
    // An item that never was: 4242.
    const answers = [
      await ask('DELETE', '/4242'),
      await ask('POST', '/4242/move', { index: 0 }),
      await ask('POST', '/4242/play', {}),
    ];
    for (const answer of answers) {
      assert.equal(answer.statusCode, 404, answer.body);
      assert.deepEqual(answer.json(), {
        error: { code: 'not-found', message: 'that track is no longer in the queue' },
      });
    }
  });
});

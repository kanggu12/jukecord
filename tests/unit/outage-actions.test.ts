/**
 * Adding, searching and importing while the database does not answer: said as the database's trouble (503 with
 * Retry-After, as the queue, the likes and the playlists say it), never as an address that could not be downloaded or
 * a list in which nothing was found (404).
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { type ActionContext, Actions } from '../../src/app/actions.ts';
import { Bus } from '../../src/core/bus.ts';
import { GuildLanes } from '../../src/core/lanes.ts';
import { Players } from '../../src/core/players.ts';
import { QueueService } from '../../src/core/queue.ts';
import { createLogger } from '../../src/log.ts';
import { BatchLookups } from '../../src/media/batch.ts';
import type { Resolver } from '../../src/media/resolver.ts';
import type { Search } from '../../src/media/search.ts';
import { ConnectionError, DATABASE_DOWN, DATABASE_RETRY_MS } from '../../src/store/network.ts';
import { API_PREFIX } from '../../src/web/api.ts';
import { FakeClock, FakeMedia } from '../support/fakes.ts';
import { memoryStore } from '../support/store.ts';
import { asHost, GUILD, type TestServer, testServer } from '../support/web.ts';

const log = createLogger({ level: 'error', sinks: [] });
const DJ: ActionContext = { guildId: GUILD, userId: '300000000000000001', mayControl: true, mayManage: false };

// What a server out of reach gives, as the executors say it.
const down = () => new ConnectionError('db.example.internal:3306 did not answer in time', true);

// Actions whose lookups and searches fail as the database does when it does not answer.
async function actionsWithout() {
  const clock = new FakeClock();
  const store = await memoryStore(() => clock.now());
  const bus = new Bus();
  const lanes = new GuildLanes();
  const queue = new QueueService(store.queue, bus, lanes);
  const players = new Players({
    lanes,
    queue,
    media: new FakeMedia(),
    history: store.history,
    state: store.playerState,
    bus,
    clock,
    log,
    fetchTimeoutMs: 60_000,
  });
  // The tracks found could not be kept: each lookup, and each line of a list, ends in the database's failure.
  const resolver = {
    resolve: async () => {
      throw down();
    },
    resolveListed: async () => {
      throw down();
    },
  } as unknown as Resolver;
  const search = {
    find: async () => {
      throw down();
    },
    cached: () => null,
    recent: () => null,
  } as unknown as Search;
  return new Actions({ lanes, store, queue, players, resolver, search, log, batch: new BatchLookups(3) });
}

describe('adding, searching and importing while the database does not answer', () => {
  const servers: TestServer[] = [];
  after(async () => {
    for (const server of servers) await server.close();
  });

  it('passes the database’s failure on from an add, a search and an import, for the API to say', async () => {
    const actions = await actionsWithout();
    const isDown = (error: unknown) => error instanceof ConnectionError;
    await assert.rejects(actions.add(DJ, 'https://example.com/watch?v=v1'), isDown);
    await assert.rejects(actions.search(DJ, 'lofi beats'), isDown);
    await assert.rejects(actions.playlistImport(DJ, 'Friday', 'https://example.com/watch?v=v1\nlofi beats\n'), isDown);
  });

  it('answers an add 503 with Retry-After, as the queue does, never 404', async () => {
    const server = await testServer({
      found: {
        'https://example.com/watch?v=v1': [
          {
            source: 'https://example.com/watch?v=v1',
            url: 'https://example.com/watch?v=v1',
            title: 'Track 1',
            uploader: 'Example',
            durationMs: 180_000,
            thumbnail: null,
          },
        ],
      },
    });
    servers.push(server);
    // The track found, kept in the database, which does not answer.
    server.store.tracks.upsert = async () => {
      throw down();
    };
    const answer = await server.web.app.inject({
      method: 'POST',
      url: `${API_PREFIX}/guilds/${GUILD}/queue`,
      headers: asHost,
      payload: { input: 'https://example.com/watch?v=v1' },
    });
    assert.equal(answer.statusCode, 503);
    assert.equal(answer.headers['retry-after'], String(DATABASE_RETRY_MS / 1000));
    assert.deepEqual(answer.json(), { error: { code: 'unavailable', message: DATABASE_DOWN } });
  });
});

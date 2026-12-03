/**
 * A split's services are updated one after another, so an edge of this release talks to a core of the one before for a
 * moment: what that core does not say yet must not turn its answers into a 500 (an import had been saved, and its answer
 * said it failed).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { API_PREFIX } from '../../src/web/api.ts';
import { asHost, GUILD, testServer } from '../support/web.ts';

const api = (route: string) => `${API_PREFIX}${route}`;

describe('an edge beside a core of the release before', () => {
  it('answers an import whose core says nothing of the cut', async (t) => {
    const site = await testServer();
    t.after(() => site.close());
    // The core's answer as 0.6.0 gives it: no `cut`, no `most`.
    const full = site.actions.playlistImport.bind(site.actions);
    site.actions.playlistImport = (async (...asked: Parameters<typeof full>) => {
      const { cut: _cut, most: _most, ...older } = await full(...asked);
      return older;
    }) as typeof full;
    const answer = await site.web.app.inject({
      method: 'POST',
      url: api(`/guilds/${GUILD}/playlists/import`),
      headers: { ...asHost },
      // A file that says its track's title and length: nothing to look up.
      payload: { name: 'Mine', content: '#EXTM3U\n#EXTINF:180,Someone - One\nhttps://media.example/one' },
    });
    assert.equal(answer.statusCode, 200, answer.body);
    assert.deepEqual(
      [answer.json().tracks, answer.json().leftOut, answer.json().cut, answer.json().most],
      [1, 0, 0, 2000],
    );
  });

  it('answers the settings whose core says no return address for the Discord login', async (t) => {
    const site = await testServer({ hostSettings: {} });
    t.after(() => site.close());
    const settings = site.settings;
    assert.ok(settings);
    const full = settings.view.bind(settings);
    settings.view = (async (...asked: Parameters<typeof full>) => {
      const { discordRedirect: _redirect, ...older } = await full(...asked);
      return older;
    }) as typeof full;
    const answer = await site.web.app.inject({
      method: 'GET',
      url: api('/settings'),
      headers: { ...asHost },
    });
    assert.equal(answer.statusCode, 200, answer.body);
    assert.ok(Array.isArray(answer.json().settings));
  });
});

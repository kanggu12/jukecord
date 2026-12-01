/**
 * A track's length as jukecord measured it from its file (src/media/preparer.ts), kept on the track on every database:
 * a whole number of milliseconds, kept by a lookup that does not say one, and given up to a site's figure only when a
 * lookup says one again (the next file made or found measures it back).
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { eachDatabase } from '../support/databases.ts';

eachDatabase('the measured length of a track', (db) => {
  it('is kept on the track in whole milliseconds, and a lookup without a length keeps it', async () => {
    const store = await db.open();
    const site = {
      source: 'https://example.com/watch?v=measured',
      url: 'https://example.com/watch?v=measured',
      title: 'Measured',
      uploader: 'Example',
      durationMs: 137_000,
      thumbnail: null,
    };
    const track = await store.tracks.upsert(site);
    // A file's length from its granules is a fraction of a millisecond off at times; PostgreSQL's BIGINT takes no
    // fraction.
    await store.tracks.setLength(track.id, 136_600.4);
    assert.equal((await store.tracks.get(track.id))?.durationMs, 136_600);
    // A flat playlist's entry without a length keeps the measured one.
    await store.tracks.upsert({ ...site, durationMs: null });
    assert.equal((await store.tracks.get(track.id))?.durationMs, 136_600);
    // A lookup that says a length again: the site's, until a file is made or found again.
    await store.tracks.upsert(site);
    assert.equal((await store.tracks.get(track.id))?.durationMs, 137_000);
  });
});

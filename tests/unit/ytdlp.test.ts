import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { olderThan, tooOldForYouTube, tracksFromInfo, withFileTags, ytdlpFailure } from '../../src/media/ytdlp.ts';

// Shapes copied from yt-dlp's -J output (values made up, addresses on example.com where the site does not matter).
const VIDEO = {
  id: 'dQw4w9WgXcQ',
  title: 'A song',
  webpage_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  uploader: 'A channel',
  duration: 212.4,
  thumbnail: 'https://i.example.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
  live_status: 'not_live',
};

const FLAT_PLAYLIST = {
  _type: 'playlist',
  title: 'A list',
  entries: [
    {
      _type: 'url',
      ie_key: 'Youtube',
      id: 'aaaaaaaaaaa',
      url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
      title: 'First',
      duration: 61,
      channel: 'Someone',
      thumbnails: [{ url: 'https://i.example.com/small.jpg' }, { url: 'https://i.example.com/large.jpg' }],
    },
    { _type: 'url', ie_key: 'Youtube', id: 'bbbbbbbbbbb', title: '[Private video]', duration: null },
    { _type: 'url', ie_key: 'Youtube', id: 'ccccccccccc', title: 'Live now', live_status: 'is_live' },
    { _type: 'url', ie_key: 'Youtube', id: 'ddddddddddd', title: 'Only an ID' },
  ],
};

describe('tracksFromInfo', () => {
  it('reads a single video', () => {
    assert.deepEqual(tracksFromInfo(VIDEO, 100), [
      {
        source: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        title: 'A song',
        uploader: 'A channel',
        durationMs: 212_400,
        thumbnail: 'https://i.example.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
      },
    ]);
  });

  it('reads a flat playlist, leaving out private, deleted and live entries', () => {
    const tracks = tracksFromInfo(FLAT_PLAYLIST, 100);
    assert.deepEqual(
      tracks.map((track) => [track.title, track.url, track.durationMs, track.uploader, track.thumbnail]),
      [
        ['First', 'https://www.youtube.com/watch?v=aaaaaaaaaaa', 61_000, 'Someone', 'https://i.example.com/large.jpg'],
        ['Only an ID', 'https://www.youtube.com/watch?v=ddddddddddd', null, null, null],
      ],
    );
  });

  it('stops at the playlist limit', () => {
    assert.equal(tracksFromInfo(FLAT_PLAYLIST, 1).length, 1);
  });

  it('gives nothing for output that is not a video or a list', () => {
    assert.deepEqual(tracksFromInfo(null, 10), []);
    assert.deepEqual(tracksFromInfo({ title: 'no address' }, 10), []);
  });
});

describe('a yt-dlp older than jukecord', () => {
  it('compares versions as dates, a nightly’s too, and leaves words that are no version alone', () => {
    assert.equal(olderThan('2025.04.30', '2025.11.12'), true);
    assert.equal(olderThan('2025.11.12', '2025.11.12'), false);
    assert.equal(olderThan('2025.11.12.232850', '2025.11.12'), false);
    assert.equal(olderThan('2026.10.26', '2025.11.12'), false);
    assert.equal(olderThan('a-fork-1.0', '2025.11.12'), false);
  });

  it('says which yt-dlp is too old for YouTube and what to do, and nothing of a new one', () => {
    assert.match(
      tooOldForYouTube('2025.04.30') ?? '',
      /^yt-dlp 2025\.04\.30 is too old for YouTube, which needs 2025\.11\.12 or newer \(other sites and direct links play\): update it .+JUKECORD_YTDLP$/,
    );
    assert.equal(tooOldForYouTube('2025.11.12'), null);
    // An option it does not know: too old, not "failed".
    assert.match(
      ytdlpFailure('Usage: yt-dlp [OPTIONS] URL [URL...]\n\nyt-dlp: error: no such option: --js-runtimes\n', 2),
      /^this yt-dlp does not take --js-runtimes, which jukecord gives it: it is too old/,
    );
  });
});

describe('a direct link to a file', () => {
  // What yt-dlp's generic page says of an address that is a file: its name for a title, no length (made-up address).
  const DIRECT = {
    id: 'tone',
    title: 'tone',
    direct: true,
    extractor: 'generic',
    webpage_url: 'https://files.example.com/tone.ogg',
    url: 'https://files.example.com/tone.ogg',
    ext: 'ogg',
  };

  it("takes the file's own title, artist and length where its file says them", () => {
    const [track] = tracksFromInfo(DIRECT, 100);
    assert.ok(track);
    const tagged = withFileTags(track, {
      title: 'Quiet Tone',
      artist: 'Pale Orchard',
      album: null,
      durationMs: 136_600,
    });
    assert.deepEqual(
      [tagged.title, tagged.uploader, tagged.durationMs, tagged.music],
      ['Quiet Tone', 'Pale Orchard', 136_600, { artist: 'Pale Orchard', title: 'Quiet Tone', album: null }],
    );
    // A file that says nothing keeps its name: a track still, as yt-dlp had it.
    assert.deepEqual(withFileTags(track, { title: '  ', artist: null, album: null, durationMs: null }), track);
  });
});

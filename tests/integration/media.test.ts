/**
 * The media path end to end with the real ffmpeg and a fake yt-dlp: look up, download, encode, measure, cache,
 * share one download between two callers, cancel, and make the Safari copy.
 *
 * Skipped when ffmpeg is not installed; the container image and CI always have it.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../../src/log.ts';
import { MediaCache } from '../../src/media/cache.ts';
import { Ffmpeg } from '../../src/media/ffmpeg.ts';
import { oggOpusDurationMs } from '../../src/media/ogg.ts';
import { Media } from '../../src/media/preparer.ts';
import { Resolver } from '../../src/media/resolver.ts';
import { YtDlp } from '../../src/media/ytdlp.ts';
import { memoryStore } from '../support/store.ts';

const FFMPEG = process.env.JUKECORD_FFMPEG ?? 'ffmpeg';
const FAKE = fileURLToPath(new URL('../support/fake-yt-dlp.mjs', import.meta.url));
const log = createLogger({ level: 'error', sinks: [] });

// The encoders of the ffmpeg at hand ('' when there is none).
function encoders(): string {
  try {
    return execFileSync(FFMPEG, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  } catch {
    return '';
  }
}

// Whether ffmpeg with Opus and MP3 encoders is available.
function haveFfmpeg(): boolean {
  return encoders().includes('libopus') && encoders().includes('libmp3lame');
}

// Whether it can also write AAC, to make an MP4 for the test of one: the image's FFmpeg encodes only what jukecord
// writes (Opus, MP3), so the test runs where a full FFmpeg is installed (CI's runners, a development machine).
const canWriteAac = / aac /.test(encoders());

describe('media, end to end', { skip: !haveFfmpeg() && 'ffmpeg with libopus and libmp3lame is not installed' }, () => {
  let dir = '';

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-media-'));
    // Five seconds of a 440 Hz tone, made here so the repository carries no audio file.
    execFileSync(FFMPEG, [
      '-hide_banner',
      '-loglevel',
      'error',
      // A source filter, not -f lavfi, so the image's FFmpeg (built without devices) runs it too.
      '-filter_complex',
      'sine=frequency=440:duration=5',
      '-c:a',
      'libopus',
      '-f',
      'webm',
      path.join(dir, 'tone.webm'),
    ]);
    fs.writeFileSync(
      path.join(dir, 'info.json'),
      JSON.stringify({
        id: 'tone',
        title: 'A tone',
        webpage_url: 'https://example.com/tone',
        uploader: 'Tests',
        duration: 5,
      }),
    );
    // The fake must be executable, as yt-dlp is.
    fs.chmodSync(FAKE, 0o755);
    process.env.FAKE_YTDLP_INFO = path.join(dir, 'info.json');
    process.env.FAKE_YTDLP_AUDIO = path.join(dir, 'tone.webm');
    process.env.FAKE_YTDLP_ARGS = path.join(dir, 'args.log');
  });

  after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.FAKE_YTDLP_INFO;
    delete process.env.FAKE_YTDLP_AUDIO;
    delete process.env.FAKE_YTDLP_ARGS;
    delete process.env.FAKE_YTDLP_FAIL;
  });

  async function build() {
    const store = await memoryStore();
    // The proxy is only passed on (the fake yt-dlp makes no connections); the cache folder is where it would keep things.
    const ytdlp = new YtDlp({
      binary: FAKE,
      jsRuntime: 'node',
      timeoutMs: 30_000,
      maxPlaylist: 100,
      proxy: 'http://127.0.0.1:9',
      cacheDir: path.join(dir, 'yt-dlp'),
    });
    const cache = new MediaCache({ dir: fs.mkdtempSync(path.join(dir, 'cache-')), maxBytes: 1024 ** 3, log });
    cache.init();
    const ffmpeg = new Ffmpeg(FFMPEG);
    const media = new Media({ cache, ytdlp, ffmpeg, tracks: store.tracks, log, timeoutMs: 60_000 });
    const resolver = new Resolver({ ytdlp, tracks: store.tracks, log });
    return { store, cache, media, resolver };
  }

  it('looks up, downloads, encodes and caches a track, with its real length and loudness', async () => {
    const { store, cache, media, resolver } = await build();
    const [track] = await resolver.resolve('https://example.com/tone');
    assert.equal(track?.title, 'A tone');
    assert.ok(track);
    const prepared = await media.prepare(track, new AbortController().signal);
    // Within 60 ms of five seconds (the encoder pads to whole frames).
    assert.ok(Math.abs(prepared.durationMs - 5000) <= 60, `length ${prepared.durationMs}`);
    assert.equal(await oggOpusDurationMs(prepared.file), prepared.durationMs);
    assert.ok((await store.tracks.get(track.id))?.loudness !== null, 'loudness was not recorded');
    assert.equal(cache.count(), 1);
    // yt-dlp was told to use Node for JavaScript, to ignore config files, to keep its cache in the data directory and
    // to make every connection through the address guard: the lookup and the download alike.
    // (Its version, asked once first, is no lookup or download.)
    const runs = fs
      .readFileSync(path.join(dir, 'args.log'), 'utf8')
      .trim()
      .split('\n')
      .filter((run) => run !== JSON.stringify(['--version']));
    assert.ok(runs.length >= 2, `only ${runs.length} yt-dlp runs were recorded`);
    for (const run of runs) {
      const args = JSON.parse(run) as string[];
      assert.ok(args.includes('--ignore-config'));
      assert.equal(args[args.indexOf('--js-runtimes') + 1], 'node');
      assert.equal(args[args.indexOf('--proxy') + 1], 'http://127.0.0.1:9');
      assert.equal(args[args.indexOf('--cache-dir') + 1], path.join(dir, 'yt-dlp'));
    }
    // The second time comes from the cache: no new download.
    fs.writeFileSync(path.join(dir, 'args.log'), '');
    await media.prepare(track, new AbortController().signal);
    assert.equal(fs.readFileSync(path.join(dir, 'args.log'), 'utf8'), '');
  });

  it('reads an MP4 whose index comes at its end from the whole file, as it cannot be read as it arrives', {
    skip: !canWriteAac && 'this ffmpeg has no AAC encoder to make the test file with',
  }, async () => {
    // Thirty seconds of AAC in an MP4 with its index (moov) at the end, as plain MP4 files have it: through a pipe
    // ffmpeg finds no audio and still ends well.
    const late = path.join(dir, 'index-at-end.m4a');
    execFileSync(
      FFMPEG,
      ['-hide_banner', '-loglevel', 'error', '-filter_complex', 'anoisesrc=d=30:c=pink:a=0.2'].concat([
        '-ac',
        '2',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-y',
        late,
      ]),
    );
    const before = process.env.FAKE_YTDLP_AUDIO;
    process.env.FAKE_YTDLP_AUDIO = late;
    fs.writeFileSync(path.join(dir, 'args.log'), '');
    try {
      const { cache, media, resolver } = await build();
      const [track] = await resolver.resolve('https://example.com/tone');
      assert.ok(track);
      const prepared = await media.prepare(track, new AbortController().signal);
      assert.ok(Math.abs(prepared.durationMs - 30_000) <= 100, `length ${prepared.durationMs}`);
      // Streamed first, then fetched into a file, which is gone again.
      const outputs = fs
        .readFileSync(path.join(dir, 'args.log'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as string[])
        .filter((args) => args.includes('--output'))
        .map((args) => args[args.indexOf('--output') + 1]);
      assert.equal(outputs.length, 2, outputs.join(' '));
      assert.equal(outputs[0], '-');
      assert.notEqual(outputs[1], '-');
      assert.equal(fs.existsSync(outputs[1] ?? ''), false);
      assert.equal(cache.count(), 1);
    } finally {
      process.env.FAKE_YTDLP_AUDIO = before;
    }
  });

  it('keeps the length of the file it made on the track, where the site said another', async () => {
    const { media, store } = await build();
    // The site's figure, a little off the five seconds the file holds.
    const track = await store.tracks.upsert({
      source: 'https://example.com/measured',
      url: 'https://example.com/measured',
      title: 'Measured',
      uploader: null,
      durationMs: 4321,
      thumbnail: null,
    });
    const prepared = await media.prepare(track, new AbortController().signal);
    assert.notEqual(prepared.durationMs, 4321);
    // The lists, the player and the command line show one length from now on: the file's.
    assert.equal((await store.tracks.get(track.id))?.durationMs, prepared.durationMs);
  });

  it('answers a known address from the database without asking the site', async () => {
    const { resolver } = await build();
    await resolver.resolve('https://example.com/tone');
    fs.writeFileSync(path.join(dir, 'args.log'), '');
    const [again] = await resolver.resolve('example.com/tone');
    assert.equal(again?.title, 'A tone');
    assert.equal(fs.readFileSync(path.join(dir, 'args.log'), 'utf8'), '');
  });

  it('shares one download between two callers and keeps it going while one still waits', async () => {
    const { media, store } = await build();
    const track = await store.tracks.upsert({
      source: 'https://example.com/shared',
      url: 'https://example.com/shared',
      title: 'Shared',
      uploader: null,
      durationMs: null,
      thumbnail: null,
    });
    fs.writeFileSync(path.join(dir, 'args.log'), '');
    const first = new AbortController();
    const second = new AbortController();
    const a = media.prepare(track, first.signal);
    const b = media.prepare(track, second.signal);
    first.abort();
    await assert.rejects(a, /cancelled/);
    const prepared = await b;
    assert.ok(prepared.durationMs > 4000);
    const downloads = fs
      .readFileSync(path.join(dir, 'args.log'), 'utf8')
      .trim()
      .split('\n')
      .filter((line) => line.includes('"-"'));
    assert.equal(downloads.length, 1);
  });

  it('reports the site error and leaves no partial file', async () => {
    const { media, store, cache } = await build();
    const track = await store.tracks.upsert({
      source: 'https://example.com/gone',
      url: 'https://example.com/gone',
      title: 'Gone',
      uploader: null,
      durationMs: null,
      thumbnail: null,
    });
    process.env.FAKE_YTDLP_FAIL = 'Video unavailable';
    try {
      await assert.rejects(
        media.prepare(track, new AbortController().signal),
        /yt-dlp failed: ERROR: Video unavailable/,
      );
    } finally {
      delete process.env.FAKE_YTDLP_FAIL;
    }
    assert.deepEqual(
      fs.readdirSync(cache.dir).filter((name) => name.includes('.tmp.')),
      [],
    );
  });

  it('makes the copies for Safari on request: the same Opus in CAF, and MP3', async () => {
    const { media, resolver, cache } = await build();
    const [track] = await resolver.resolve('https://example.com/tone');
    assert.ok(track);
    // Not prepared yet: there is nothing to convert.
    const { signal } = new AbortController();
    assert.equal(await media.copy(track, 'caf', signal), null);
    await media.prepare(track, new AbortController().signal);
    const key = MediaCache.keyOf(track.source);
    const mp3 = await media.copy(track, 'mp3', signal);
    assert.equal(mp3, cache.copyPath(key, 'mp3'));
    // Five seconds at 192 kbit/s is about 120 KB.
    assert.ok(mp3 && fs.statSync(mp3).size > 100_000);
    const caf = await media.copy(track, 'caf', signal);
    assert.equal(caf, cache.copyPath(key, 'caf'));
    const bytes = fs.readFileSync(caf ?? '');
    // Apple's container ("caff"), its sound Opus, with the table of its packets ("pakt") that a place is found by.
    assert.equal(bytes.toString('latin1', 0, 4), 'caff');
    assert.ok(bytes.includes('opus') && bytes.includes('pakt'));
    // The sound itself is the cached file's, not encoded again: decoded, the two are the same samples.
    const samples = (file: string) =>
      execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-f', 's16le', '-'], { maxBuffer: 64 * 1024 ** 2 });
    const [from, to] = [samples(cache.opusPath(key)), samples(caf ?? '')];
    // How many samples of the encoder's own to leave out at the start (312: 6.5 ms) and at the end is in the table. The
    // FFmpeg jukecord carries does not read that from CAF and decodes them too; newer ones (Homebrew's) leave them out.
    // 312 samples of two channels, two bytes each.
    const lead = to.length === from.length ? 0 : 312 * 4;
    assert.ok(to.length >= from.length + lead && to.length <= from.length + 2 * 960 * 4, `${to.length} bytes`);
    // One step of 32,767 is the processor's: on arm64 FFmpeg rounds eight samples at a time and the rest one by one, not
    // quite alike, and the lead moves which is which.
    let most = 0;
    for (let at = 0; at < from.length; at += 2)
      most = Math.max(most, Math.abs(from.readInt16LE(at) - to.readInt16LE(lead + at)));
    assert.ok(most <= 1, `${most} steps apart`);
  });
});

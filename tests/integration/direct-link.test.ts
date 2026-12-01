/**
 * A direct link to a file: looked up with yt-dlp (its stand-in), which names it by the file's name and says no length,
 * and then the file asked what it is, by the real FFmpeg through jukecord's address guard, over a server that answers
 * Range requests as most do (an Ogg file's length is at its end).
 *
 * The part with FFmpeg is skipped when ffmpeg is not installed; the container image and CI always have it.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../../src/log.ts';
import { type EgressGuard, startEgressGuard } from '../../src/media/egress.ts';
import { Ffmpeg } from '../../src/media/ffmpeg.ts';
import { YtDlp } from '../../src/media/ytdlp.ts';

const FFMPEG = process.env.JUKECORD_FFMPEG ?? 'ffmpeg';
const FAKE = fileURLToPath(new URL('../support/fake-yt-dlp.mjs', import.meta.url));
const log = createLogger({ level: 'error', sinks: [] });

// Whether ffmpeg with the Opus encoder is at hand, to make the tagged file and to read it.
function haveFfmpeg(): boolean {
  try {
    return execFileSync(FFMPEG, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).includes('libopus');
  } catch {
    return false;
  }
}

// What yt-dlp's generic page says of an address that is a file: its name for a title, no length.
function directInfo(url: string) {
  return { id: 'tone', title: 'tone', direct: true, extractor: 'generic', webpage_url: url, url, ext: 'ogg' };
}

describe('a direct link, looked up', () => {
  let dir = '';
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-direct-'));
    // The fake must be executable, as yt-dlp is.
    fs.chmodSync(FAKE, 0o755);
    process.env.FAKE_YTDLP_INFO = path.join(dir, 'info.json');
  });
  after(() => {
    delete process.env.FAKE_YTDLP_INFO;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('asks the file what it is, and a page of a site nothing', async () => {
    const asked: string[] = [];
    const ytdlp = new YtDlp({
      binary: FAKE,
      jsRuntime: 'node',
      timeoutMs: 30_000,
      maxPlaylist: 100,
      probe: async (url) => {
        asked.push(url);
        return { title: 'Quiet Tone', artist: 'Pale Orchard', album: null, durationMs: 136_600 };
      },
    });
    const address = 'https://files.example.com/tone.ogg';
    fs.writeFileSync(path.join(dir, 'info.json'), JSON.stringify(directInfo(address)));
    const [track] = await ytdlp.lookup({ kind: 'url', url: new URL(address) });
    // Its name was its title ("tone") with no length, and `jump` printed "Getting ready:" with nothing after it.
    assert.deepEqual([track?.title, track?.uploader, track?.durationMs], ['Quiet Tone', 'Pale Orchard', 136_600]);
    assert.deepEqual(asked, [address]);
    // A site's page says what it is itself: the file is not asked.
    const page = 'https://www.example.com/watch?v=song';
    fs.writeFileSync(
      path.join(dir, 'info.json'),
      JSON.stringify({ id: 'song', title: 'A song', webpage_url: page, duration: 212 }),
    );
    await ytdlp.lookup({ kind: 'url', url: new URL(page) });
    assert.deepEqual(asked, [address]);
  });
});

describe("a direct link's file, read by FFmpeg through the address guard", {
  skip: !haveFfmpeg() && 'ffmpeg with libopus is not installed',
}, () => {
  let dir = '';
  let server: http.Server;
  let guard: EgressGuard;
  // The addresses the guard was asked to connect to.
  const connected: string[] = [];
  // Whether the server was asked for a part of the file (the end of an Ogg file, for its length).
  let ranges = 0;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-direct-file-'));
    const file = path.join(dir, 'tone.ogg');
    // Three seconds of a tone with its own tags, made here so the repository carries no audio file.
    execFileSync(FFMPEG, [
      '-hide_banner',
      '-loglevel',
      'error',
      // A source filter, not -f lavfi, so an FFmpeg built without devices runs it too.
      '-filter_complex',
      'sine=frequency=440:duration=3',
      '-c:a',
      'libopus',
      '-metadata',
      'title=Quiet Tone',
      '-metadata',
      'artist=Pale Orchard',
      '-y',
      file,
    ]);
    const bytes = fs.readFileSync(file);
    // A file server that takes Range, as most do.
    server = http.createServer((request, response) => {
      // The one file there is; anything else is not found.
      if (request.url !== '/tone.ogg') {
        response.writeHead(404).end();
        return;
      }
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
      if (!range) {
        response.writeHead(200, { 'content-length': bytes.length, 'accept-ranges': 'bytes' });
        response.end(bytes);
        return;
      }
      ranges += 1;
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
      response.writeHead(206, {
        'content-range': `bytes ${start}-${end}/${bytes.length}`,
        'content-length': end - start + 1,
        'accept-ranges': 'bytes',
      });
      response.end(bytes.subarray(start, end + 1));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    // The guard as jukecord runs it, but letting this machine's own address through (the file is served here), and
    // noting each address it is asked for.
    guard = await startEgressGuard({
      log,
      allowed: (address) => {
        connected.push(address);
        return true;
      },
    });
  });
  after(async () => {
    await guard.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads its title, its artist and its length, every connection through the guard', async () => {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tone.ogg`;
    const tags = await new Ffmpeg(FFMPEG).tags(url, { proxy: guard.url, timeoutMs: 30_000 });
    assert.equal(tags.title, 'Quiet Tone');
    assert.equal(tags.artist, 'Pale Orchard');
    // Three seconds, within a frame or two of padding.
    assert.ok(tags.durationMs !== null && Math.abs(tags.durationMs - 3000) <= 60, `length ${tags.durationMs}`);
    assert.ok(ranges > 0, 'the end of the file was read with a Range request');
    assert.ok(connected.length > 0 && connected.every((address) => address === '127.0.0.1'), connected.join(' '));
  });

  it('says nothing of a file that is not there, and does not fail the lookup for it', async () => {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/gone.ogg`;
    const tags = await new Ffmpeg(FFMPEG).tags(url, { proxy: guard.url, timeoutMs: 30_000 });
    assert.deepEqual(tags, { title: null, artist: null, album: null, durationMs: null });
  });
});

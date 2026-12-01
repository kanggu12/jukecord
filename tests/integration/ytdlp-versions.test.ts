/**
 * yt-dlp as a distribution packages it, older than jukecord's own (tests/support/fake-yt-dlp.mjs says the version a
 * test gives it, and refuses --js-runtimes as one from before 2025.11.12 does): it is given only the options it takes,
 * so direct links and other sites play, and a YouTube lookup that fails says it is too old for YouTube.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { plainReason } from '../../src/core/reasons.ts';
import { parseInput } from '../../src/media/source.ts';
import { YtDlp } from '../../src/media/ytdlp.ts';

// The stand-in for yt-dlp, saying the version a test gives it.
const FAKE = fileURLToPath(new URL('../support/fake-yt-dlp.mjs', import.meta.url));

describe('a yt-dlp older than jukecord', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-ytdlp-old-'));
  after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    for (const name of ['FAKE_YTDLP_VERSION', 'FAKE_YTDLP_INFO', 'FAKE_YTDLP_ARGS', 'FAKE_YTDLP_FAIL'])
      delete process.env[name];
  });

  it('is given only the options it takes, and a YouTube lookup that fails says it is too old', async () => {
    fs.chmodSync(FAKE, 0o755);
    const info = path.join(dir, 'info.json');
    fs.writeFileSync(
      info,
      JSON.stringify({ id: 'tone', title: 'A tone', webpage_url: 'https://example.com/tone.ogg' }),
    );
    process.env.FAKE_YTDLP_INFO = info;
    process.env.FAKE_YTDLP_ARGS = path.join(dir, 'args.log');
    const ytdlp = () => new YtDlp({ binary: FAKE, jsRuntime: 'node', timeoutMs: 30_000, maxPlaylist: 10 });
    // Debian 13's: a direct link is looked up, without --js-runtimes (with it, every run was refused).
    process.env.FAKE_YTDLP_VERSION = '2025.04.30';
    const old = ytdlp();
    const [track] = await old.lookup(parseInput('https://example.com/tone.ogg'));
    assert.equal(track?.title, 'A tone');
    const runs = fs.readFileSync(process.env.FAKE_YTDLP_ARGS, 'utf8').trim().split('\n');
    assert.ok(!(runs.at(-1) ?? '').includes('--js-runtimes'));
    // A YouTube address that fails with it: the age is the reason people are shown, yt-dlp's words follow for the log.
    process.env.FAKE_YTDLP_FAIL = 'Requested format is not available';
    try {
      await assert.rejects(old.lookup(parseInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ')), (error: Error) => {
        assert.match(
          error.message,
          /^yt-dlp 2025\.04\.30 is too old for YouTube.+; yt-dlp failed: ERROR: Requested format/,
        );
        // Named by its version, with the way on: it was "jukecord's yt-dlp is too old for YouTube", though this one is
        // the system's, with no word of what to do.
        assert.equal(
          plainReason(error.message),
          "yt-dlp 2025.04.30 is too old for YouTube, which needs 2025.11.12 or newer; update it (yt-dlp -U, pipx upgrade yt-dlp or the system's package), or name a newer one in JUKECORD_YTDLP",
        );
        return true;
      });
      // A new one is given its JavaScript runtime, and a failure is its own.
      process.env.FAKE_YTDLP_VERSION = '2026.10.26';
      await assert.rejects(ytdlp().lookup(parseInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ')), (error: Error) =>
        /^yt-dlp failed: ERROR: Requested format/.test(error.message),
      );
      const last = JSON.parse(fs.readFileSync(process.env.FAKE_YTDLP_ARGS, 'utf8').trim().split('\n').at(-1) ?? '[]');
      assert.equal(last[last.indexOf('--js-runtimes') + 1], 'node');
    } finally {
      delete process.env.FAKE_YTDLP_FAIL;
    }
  });

  it('takes an update made while jukecord runs: at the next YouTube run, and from what doctor read', async () => {
    fs.chmodSync(FAKE, 0o755);
    const info = path.join(dir, 'song.json');
    fs.writeFileSync(
      info,
      JSON.stringify({
        id: 'dQw4w9WgXcQ',
        title: 'A song',
        webpage_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      }),
    );
    process.env.FAKE_YTDLP_INFO = info;
    process.env.FAKE_YTDLP_ARGS = path.join(dir, 'updated.log');
    // The arguments of the last run.
    const lastRun = (): string[] => {
      const runs = fs.readFileSync(process.env.FAKE_YTDLP_ARGS ?? '', 'utf8');
      return JSON.parse(runs.trim().split('\n').at(-1) ?? '[]');
    };
    const youtube = parseInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    // One YtDlp for it all, as one jukecord keeps one from its start.
    process.env.FAKE_YTDLP_VERSION = '2025.04.30';
    const ytdlp = new YtDlp({ binary: FAKE, jsRuntime: 'node', timeoutMs: 30_000, maxPlaylist: 10 });
    await ytdlp.lookup(youtube);
    assert.ok(!lastRun().includes('--js-runtimes'));
    // Updated in place, as the start's warning and doctor say (yt-dlp -U): the next YouTube run is given its runtime,
    // and a failure is its own, not the age of the yt-dlp that was there (both lasted until a restart).
    process.env.FAKE_YTDLP_VERSION = '2026.10.26';
    process.env.FAKE_YTDLP_FAIL = 'Requested format is not available';
    try {
      await assert.rejects(ytdlp.lookup(youtube), (error: Error) =>
        /^yt-dlp failed: ERROR: Requested format/.test(error.message),
      );
    } finally {
      delete process.env.FAKE_YTDLP_FAIL;
    }
    assert.equal(lastRun()[lastRun().indexOf('--js-runtimes') + 1], 'node');
    // Put back to an older one: what doctor reads (it asks every time) is what the runs go by from then on, so a direct
    // link plays, where the runtime was given and refused.
    process.env.FAKE_YTDLP_VERSION = '2025.04.30';
    assert.equal(await ytdlp.version(), '2025.04.30');
    const [track] = await ytdlp.lookup(parseInput('https://example.com/song.ogg'));
    assert.equal(track?.title, 'A song');
    assert.ok(!lastRun().includes('--js-runtimes'));
  });
});

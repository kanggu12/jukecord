import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { runDoctor } from '../../src/app/doctor.ts';
import { loadConfig } from '../../src/config.ts';
import { createLogger } from '../../src/log.ts';
import { MediaCache } from '../../src/media/cache.ts';
import type { Ffmpeg } from '../../src/media/ffmpeg.ts';
import type { YtDlp } from '../../src/media/ytdlp.ts';
import { MIGRATIONS, VERSION_TABLE } from '../../src/store/schema.ts';
import type { Store } from '../../src/store/store.ts';
import { eachDatabase } from '../support/databases.ts';
import { memoryStore } from '../support/store.ts';
import { FakeDirectory } from '../support/web.ts';

// The schema this jukecord brings a database to.
const LATEST = MIGRATIONS.at(-1)?.version ?? 0;

function setup(options: {
  opus?: boolean;
  ytdlp?: string;
  latest?: string | null;
  token?: boolean;
  ready?: boolean;
  env?: Record<string, string>;
  /** The daily backup's last failure, as the schedule keeps it. */
  failure?: { at: number; reason: string };
  /** The database to check (an in-memory SQLite one when none is given). */
  store?: Store;
  /** Whether people may log in with Discord. */
  discordLogin?: boolean;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-doctor-'));
  const config = loadConfig(
    { JUKECORD_DATA_DIR: dir, ...(options.token ? { JUKECORD_DISCORD_TOKEN: 'x' } : {}), ...options.env },
    dir,
  );
  const cache = new MediaCache({
    dir: path.join(dir, 'cache'),
    maxBytes: 1024 ** 3,
    log: createLogger({ level: 'error', sinks: [] }),
  });
  cache.init();
  const ffmpeg = {
    about: async () => ({ version: 'ffmpeg version 7.1.2', opus: options.opus ?? true, mp3: true }),
  } as Ffmpeg;
  const ytdlp = { version: async () => options.ytdlp ?? '2026.10.26' } as YtDlp;
  const directory = new FakeDirectory();
  return {
    dir,
    cache,
    run: async () =>
      runDoctor({
        config,
        store: options.store ?? (await memoryStore()),
        cache,
        ytdlp,
        ffmpeg,
        discordReady: () => options.ready ?? true,
        directory: () => directory,
        discordLogin: options.discordLogin ?? false,
        latestYtDlp: async () => (options.latest === undefined ? '2026.10.26' : options.latest),
        backupFailure: () => options.failure ?? null,
        // A clock on UTC, whatever this machine's: the times of day are said in its zone.
        env: { TZ: 'UTC' },
        offsets: [0, 0],
      }),
  };
}

describe('the doctor on the link of an SSO login to a Discord user', () => {
  const SSO = {
    JUKECORD_OIDC_ISSUER: 'https://sso.example.com/realms/home',
    JUKECORD_OIDC_CLIENT_ID: 'jukecord',
    JUKECORD_OIDC_CLIENT_SECRET: 'secret',
    JUKECORD_OIDC_READ_GROUPS: '*',
  };
  const linkCheck = async (env: Record<string, string>, discordLogin: boolean) => {
    const { dir, run } = setup({ env: { ...SSO, ...env }, discordLogin });
    try {
      return (await run()).checks.find((check) => check.name === 'sso discord link') ?? null;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it('says the claim links nobody without Discord login, and with it that it must be an attribute people cannot change', async () => {
    assert.equal(await linkCheck({}, true), null);
    const off = await linkCheck({ JUKECORD_OIDC_DISCORD_CLAIM: 'discord_id' }, false);
    assert.equal(off?.status, 'warn');
    assert.match(off?.detail ?? '', /links nobody: Discord login is off/);
    const on = await linkCheck({ JUKECORD_OIDC_DISCORD_CLAIM: 'discord_id' }, true);
    assert.equal(on?.status, 'ok');
    assert.match(on?.detail ?? '', /logs in with Discord as them/);
    assert.match(on?.detail ?? '', /discord_id must be an attribute people cannot change on their own account/);
  });
});

describe('runDoctor', () => {
  it('passes a healthy setup and shows the settings without secrets', async () => {
    const { dir, run } = setup({ token: true });
    try {
      const report = await run();
      assert.equal(report.ok, true);
      assert.deepEqual(
        report.checks.map((check) => [check.name, check.status]),
        [
          ['data directory', 'ok'],
          ['database', 'ok'],
          ['ffmpeg', 'ok'],
          ['yt-dlp', 'ok'],
          ['media cache', 'ok'],
          ['discord', 'ok'],
          ['panel login', 'ok'],
          ['backups', 'ok'],
        ],
      );
      assert.equal(report.checks.find((check) => check.name === 'discord')?.detail, 'connected, in 2 servers');
      assert.equal(report.settings['discord token'], 'set');
      assert.ok(!JSON.stringify(report).includes('"x"'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says one track as one, and sizes and durations in their units', async () => {
    const { dir, cache, run } = setup({
      env: { JUKECORD_VOICE_IDLE: '90s', JUKECORD_REST_AFTER: '2m', JUKECORD_LOG_FILES: '1' },
    });
    try {
      // One track in the media cache, kept as a fetch keeps it.
      const source = 'https://example.com/watch?v=v1';
      const key = MediaCache.keyOf(source);
      const tmp = cache.tmpPath(key);
      fs.writeFileSync(tmp, Buffer.alloc(1024));
      cache.commit(key, tmp, { source, durationMs: 1000, loudness: null });
      const report = await run();
      assert.match(report.checks.find((check) => check.name === 'media cache')?.detail ?? '', /^1 track, /);
      assert.deepEqual(
        [
          report.settings['cache limit'],
          report.settings['fetch timeout'],
          report.settings['longest track'],
          report.settings['log rotation'],
          report.settings['leave voice when alone after'],
          report.settings['pause with nobody listening after'],
        ],
        ['2 GiB', '1 min', '3 h', '1 file of 5 MiB', '90 s', '2 min'],
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails for an ffmpeg without Opus or a bot that cannot connect, and warns for an old yt-dlp', async () => {
    const { dir, run } = setup({ opus: false, token: true, ready: false, ytdlp: '2026.03.17' });
    try {
      const report = await run();
      assert.equal(report.ok, false);
      const status = Object.fromEntries(report.checks.map((check) => [check.name, check.status]));
      assert.equal(status.ffmpeg, 'fail');
      assert.equal(status.discord, 'fail');
      assert.equal(status['yt-dlp'], 'warn');
      assert.match(report.checks.find((check) => check.name === 'ffmpeg')?.detail ?? '', /no libopus/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails a yt-dlp too old for YouTube, and says only what the host can do about a newer one', async () => {
    // A distribution's (from source): too old for YouTube, with what to do.
    const debian = setup({ ytdlp: '2025.04.30' });
    try {
      const check = (await debian.run()).checks.find((entry) => entry.name === 'yt-dlp');
      assert.equal(check?.status, 'fail');
      assert.match(check?.detail ?? '', /^2025\.04\.30 is too old for YouTube, which needs 2025\.11\.12 or newer/);
    } finally {
      fs.rmSync(debian.dir, { recursive: true, force: true });
    }
    // One of the host's own, older than the newest: how to update it (no image that brings it).
    const own = setup({ ytdlp: '2026.03.17', latest: '2026.10.26' });
    try {
      const check = (await own.run()).checks.find((entry) => entry.name === 'yt-dlp');
      assert.equal(check?.status, 'warn');
      assert.match(check?.detail ?? '', /^2026\.03\.17; 2026\.10\.26 is out: update it the way it was installed/);
      assert.doesNotMatch(check?.detail ?? '', /image/);
    } finally {
      fs.rmSync(own.dir, { recursive: true, force: true });
    }
    // jukecord's own (the image's, a release folder's): it changes with jukecord, nothing for the host to do here.
    for (const binary of ['/opt/yt-dlp/yt-dlp', '/srv/jukecord-0.5.0-linux-x64/lib/yt-dlp/yt-dlp_linux']) {
      const bundled = setup({ ytdlp: '2026.03.17', latest: '2026.10.26', env: { JUKECORD_YTDLP: binary } });
      try {
        const check = (await bundled.run()).checks.find((entry) => entry.name === 'yt-dlp');
        assert.deepEqual([check?.status, check?.detail], ['ok', "2026.03.17, jukecord's own"]);
      } finally {
        fs.rmSync(bundled.dir, { recursive: true, force: true });
      }
    }
  });

  it('does not count an offline update check against yt-dlp', async () => {
    const { dir, run } = setup({ latest: null });
    try {
      const check = (await run()).checks.find((entry) => entry.name === 'yt-dlp');
      assert.deepEqual([check?.status, check?.detail], ['ok', '2026.10.26 (could not check for a newer one)']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says how old the newest backup is and the schedule, and warns when a daily one has not run for two days', async () => {
    const off = setup({});
    try {
      const none = (await off.run()).checks.find((entry) => entry.name === 'backups');
      assert.deepEqual([none?.status, none?.detail], ['ok', 'none yet; no daily backup (JUKECORD_BACKUP_AT)']);
      // A backup made three hours ago, as the backup command names it.
      fs.mkdirSync(path.join(off.dir, 'backups'));
      const made = new Date(Date.now() - 3 * 3_600_000).toISOString().replace(/[:.]/g, '-');
      fs.writeFileSync(path.join(off.dir, 'backups', `jukecord-${made}.db`), Buffer.alloc(110_592));
      const one = (await off.run()).checks.find((entry) => entry.name === 'backups');
      assert.deepEqual(
        [one?.status, one?.detail],
        ['ok', 'the newest 3 h ago (108.0 KiB), 1 kept; no daily backup (JUKECORD_BACKUP_AT)'],
      );
    } finally {
      fs.rmSync(off.dir, { recursive: true, force: true });
    }
    const daily = setup({ env: { JUKECORD_BACKUP_AT: '04:30', JUKECORD_BACKUP_KEEP: '14' } });
    try {
      fs.mkdirSync(path.join(daily.dir, 'backups'));
      const made = new Date(Date.now() - 3 * 86_400_000).toISOString().replace(/[:.]/g, '-');
      fs.writeFileSync(path.join(daily.dir, 'backups', `jukecord-${made}.db`), Buffer.alloc(2048));
      const late = (await daily.run()).checks.find((entry) => entry.name === 'backups');
      assert.deepEqual(
        [late?.status, late?.detail],
        ['warn', 'the newest 3 days ago (2.0 KiB), 1 kept; daily at 04:30 UTC, keeping 14'],
      );
    } finally {
      fs.rmSync(daily.dir, { recursive: true, force: true });
    }
  });

  it('says the newest of its own backups and how many, whatever else was put in the folder by hand', async () => {
    const { dir, run } = setup({});
    try {
      // A backup made three hours ago, as the backup command names it, and a copy someone put beside it under a name
      // of their own, months old: its name sorted first, so it was "the newest 315 days ago", one of "2 kept".
      fs.mkdirSync(path.join(dir, 'backups'));
      const made = new Date(Date.now() - 3 * 3_600_000).toISOString().replace(/[:.]/g, '-');
      fs.writeFileSync(path.join(dir, 'backups', `jukecord-${made}.db`), Buffer.alloc(110_592));
      const copy = path.join(dir, 'backups', 'jukecord-before-the-move.db');
      fs.writeFileSync(copy, Buffer.alloc(2048));
      fs.utimesSync(copy, new Date(2026, 0, 2), new Date(2026, 0, 2));
      const check = (await run()).checks.find((entry) => entry.name === 'backups');
      assert.deepEqual(
        [check?.status, check?.detail],
        ['ok', 'the newest 3 h ago (108.0 KiB), 1 kept; no daily backup (JUKECORD_BACKUP_AT)'],
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('warns when the daily backup failed after the newest one there is, or before any was made', async () => {
    const env = { JUKECORD_BACKUP_AT: '04:30' };
    const failure = { at: Date.now() - 2 * 3_600_000, reason: 'ENOSPC: no space left on device' };
    // Daily backups on, none made yet, the first one failed: "none yet" is no "ok".
    const none = setup({ env, failure });
    try {
      const check = (await none.run()).checks.find((entry) => entry.name === 'backups');
      assert.deepEqual(
        [check?.status, check?.detail],
        [
          'warn',
          'the scheduled backup failed 2 h ago: ENOSPC: no space left on device; none made yet; daily at 04:30 UTC, keeping 7',
        ],
      );
    } finally {
      fs.rmSync(none.dir, { recursive: true, force: true });
    }
    // One made a day ago, then today's failed: the newest is said with the failure.
    const older = setup({ env, failure });
    try {
      fs.mkdirSync(path.join(older.dir, 'backups'));
      const made = new Date(Date.now() - 86_400_000).toISOString().replace(/[:.]/g, '-');
      fs.writeFileSync(path.join(older.dir, 'backups', `jukecord-${made}.db`), Buffer.alloc(2048));
      const check = (await older.run()).checks.find((entry) => entry.name === 'backups');
      assert.deepEqual(
        [check?.status, check?.detail],
        [
          'warn',
          'the scheduled backup failed 2 h ago: ENOSPC: no space left on device; the newest 24 h ago (2.0 KiB), 1 kept; daily at 04:30 UTC, keeping 7',
        ],
      );
    } finally {
      fs.rmSync(older.dir, { recursive: true, force: true });
    }
    // A backup made since the failure (by hand, or the next day's): all is well again.
    const since = setup({ env, failure });
    try {
      fs.mkdirSync(path.join(since.dir, 'backups'));
      const made = new Date(Date.now() - 3_600_000).toISOString().replace(/[:.]/g, '-');
      fs.writeFileSync(path.join(since.dir, 'backups', `jukecord-${made}.db`), Buffer.alloc(2048));
      const check = (await since.run()).checks.find((entry) => entry.name === 'backups');
      assert.equal(check?.status, 'ok');
    } finally {
      fs.rmSync(since.dir, { recursive: true, force: true });
    }
  });
});

eachDatabase('the doctor on a database', (db) => {
  it('checks that the database answers, at this jukecord’s schema, and how far it is', async () => {
    const { dir, run } = setup({ store: await db.open() });
    try {
      const check = (await run()).checks.find((entry) => entry.name === 'database');
      assert.equal(check?.status, 'ok', check?.detail);
      // SQLite's says its file, as before; a server's its version, its size and the time of a round trip.
      if (db.kind === 'sqlite') assert.match(check?.detail ?? '', new RegExp(`^schema ${LATEST}, `));
      else
        assert.match(
          check?.detail ?? '',
          new RegExp(`^(PostgreSQL|MySQL|MariaDB) [\\d.]+, schema ${LATEST}, .* ms there and back$`),
        );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails a database another jukecord moved to its schema, and one that does not answer', async () => {
    const store = await db.open();
    const { dir, run } = setup({ store });
    try {
      // A newer jukecord beside this one brought the database to the schema after this one's.
      if (db.kind === 'sqlite') await store.sql.exec(`PRAGMA user_version = ${LATEST + 1}`);
      else await store.sql.run(`UPDATE ${VERSION_TABLE} SET version = ${LATEST + 1}`);
      const moved = (await run()).checks.find((entry) => entry.name === 'database');
      assert.deepEqual(
        [moved?.status, moved?.detail],
        [
          'fail',
          `the database is at schema ${LATEST + 1}, this jukecord at ${LATEST} (run the jukecord that wrote it)`,
        ],
      );
      await store.close();
      const gone = (await run()).checks.find((entry) => entry.name === 'database');
      assert.equal(gone?.status, 'fail');
      assert.match(gone?.detail ?? '', /does not answer: /);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

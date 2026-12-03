/**
 * The time zone jukecord keeps its time in: a TZ the clock does not take (a misspelt zone, a short name) left Node's
 * clock on UTC without a word, and doctor said the daily backup's time as if it were the zone's.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { runDoctor } from '../../src/app/doctor.ts';
import { loadConfig } from '../../src/config.ts';
import type { MediaCache } from '../../src/media/cache.ts';
import type { Ffmpeg } from '../../src/media/ffmpeg.ts';
import type { YtDlp } from '../../src/media/ytdlp.ts';
import { clockZone, timeZoneProblem } from '../../src/time-zone.ts';
import { nearest } from '../../src/util/near.ts';
import { memoryStore } from '../support/store.ts';

// A clock that kept UTC (no offset in January or July), and one that took Seoul's (nine hours east, all year).
const ON_UTC = [0, 0] as const;
const IN_SEOUL = [-540, -540] as const;
// What every refusal ends with, but the zone to write.
const said = (zone: string, write: string) =>
  `TZ ${zone} is not a time zone this machine's clock takes, so jukecord keeps its time in UTC (the daily backup, "today" in the statistics); write ${write}`;

describe('a TZ the clock does not take', () => {
  it('is said, with the zone to write: the nearest to a misspelt one, the one a short name or another case stands for', () => {
    assert.equal(timeZoneProblem('Asia/Seol', ON_UTC), said('Asia/Seol', 'Asia/Seoul'));
    assert.equal(timeZoneProblem('JST', ON_UTC), said('JST', 'Asia/Tokyo'));
    assert.equal(timeZoneProblem('asia/seoul', ON_UTC), said('asia/seoul', 'Asia/Seoul'));
    // A short name nothing knows: too near others to guess from.
    assert.equal(timeZoneProblem('KST', ON_UTC), said('KST', 'one it takes, by its Area/City name (Asia/Seoul, say)'));
  });

  it('is not said of a zone the clock took, of UTC, of a rule or a file the C library reads, or of none', () => {
    assert.equal(timeZoneProblem('Asia/Seoul', IN_SEOUL), null);
    for (const zone of ['UTC', 'Etc/UTC', 'GMT', 'Africa/Abidjan', 'UTC+9', ':/etc/localtime', '', undefined])
      assert.equal(timeZoneProblem(zone, ON_UTC), null, String(zone));
    // UTC in January only: a clock that has no summer of London's did not take it.
    assert.equal(timeZoneProblem('europe/london', ON_UTC), said('europe/london', 'Europe/London'));
  });

  it('is found in a real process, whose clock Node leaves on UTC', () => {
    const module = pathToFileURL(path.resolve('src/time-zone.ts')).href;
    const ask = (zone: string) =>
      spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `const m = await import(${JSON.stringify(module)}); console.log(m.timeZoneProblem(process.env.TZ) ?? 'taken')`,
        ],
        { env: { ...process.env, TZ: zone }, encoding: 'utf8' },
      ).stdout.trim();
    assert.equal(ask('Asia/Seol'), said('Asia/Seol', 'Asia/Seoul'));
    assert.equal(ask('Asia/Seoul'), 'taken');
  });

  it('makes doctor say the daily backup in the zone the clock keeps, and the TZ it did not take', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-zone-'));
    try {
      const report = await runDoctor({
        config: loadConfig({ JUKECORD_DATA_DIR: dir, JUKECORD_BACKUP_AT: '04:30' }, dir),
        store: await memoryStore(),
        cache: { count: () => 0, size: () => 0 } as unknown as MediaCache,
        ytdlp: { version: async () => '2026.11.23' } as YtDlp,
        ffmpeg: { about: async () => ({ version: 'ffmpeg version 7.1.2', opus: true, mp3: true }) } as Ffmpeg,
        discordReady: () => false,
        directory: () => null,
        discordLogin: false,
        latestYtDlp: async () => null,
        env: { TZ: 'Asia/Seol' },
        offsets: ON_UTC,
      });
      const check = (name: string) => report.checks.find((each) => each.name === name);
      // It said "daily at 04:30" of a clock on UTC.
      assert.match(check('backups')?.detail ?? '', /; daily at 04:30 UTC, keeping 7$/);
      assert.deepEqual(check('time zone'), {
        name: 'time zone',
        status: 'warn',
        detail: said('Asia/Seol', 'Asia/Seoul'),
      });
      // A zone the clock took is named as written.
      assert.equal(clockZone({ TZ: 'Asia/Seoul' }, IN_SEOUL), 'Asia/Seoul');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the nearest of some words', () => {
  it('is a letter or two away, whatever the case, and none when nothing is near', () => {
    const names = ['JUKECORD_LOG_LEVEL', 'JUKECORD_LOG_FORMAT', 'JUKECORD_PORT'];
    assert.equal(nearest('JUKECORD_LOGLEVEL', names), 'JUKECORD_LOG_LEVEL');
    assert.equal(nearest('jukecord_prot', names), 'JUKECORD_PORT');
    assert.equal(nearest('JUKECORD_QUEUE_SIZE', names), null);
    assert.equal(nearest('JUKECORD_PORT', names), null);
  });
});

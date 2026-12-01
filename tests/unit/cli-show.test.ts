/**
 * What the jukecord command prints for the API's answers, without a server: the shapes come from the API.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { COMMANDS } from '../../src/cli/commands.ts';
import { rowsLine } from '../../src/cli/db.ts';

describe('the jukecord command shows', () => {
  it('listening time in whole minutes, with the hours made from them', () => {
    const stats = { span: 30, plays: 20, playedMs: 3_599_000, tracks: 20, topTracks: [], topPeople: [] };
    // 59 min 59 s is an hour, not "0 h 60 min"; under an hour, no hours at all.
    assert.equal(COMMANDS.stats.show(stats), 'The last 30 days: 20 plays, 1 h 0 min, 20 tracks');
    assert.equal(
      COMMANDS.stats.show({ ...stats, playedMs: 3 * 3_600_000 - 20_000 }),
      'The last 30 days: 20 plays, 3 h 0 min, 20 tracks',
    );
    assert.equal(
      COMMANDS.stats.show({ ...stats, playedMs: 45 * 60_000 }),
      'The last 30 days: 20 plays, 45 min, 20 tracks',
    );
  });

  it('how long jukecord has been up, in days and hours past a day', () => {
    const status = { version: '0.2.1', mode: 'discord', discord: true, uptimeMs: 9 * 86_400_000 };
    assert.equal(COMMANDS.status.show(status).split('\n')[2], 'Up for 9 d 0 h');
    assert.equal(
      COMMANDS.status.show({ ...status, uptimeMs: 86_400_000 + 5 * 3_600_000 + 59 * 60_000 }).split('\n')[2],
      'Up for 1 d 5 h',
    );
    assert.equal(COMMANDS.status.show({ ...status, uptimeMs: 3_723_000 }).split('\n')[2], 'Up for 1:02:03');
  });

  it('which kind of database jukecord keeps its data in, by its name, when the server says', () => {
    const status = { version: '0.4.0', mode: 'discord', discord: true, uptimeMs: 60_000, database: 'mariadb' };
    assert.deepEqual(COMMANDS.status.show(status).split('\n'), [
      'jukecord 0.4.0',
      'Discord: connected',
      'Database: MariaDB',
      'Up for 1:00',
    ]);
    assert.equal(COMMANDS.status.show({ ...status, database: 'postgres' }).split('\n')[2], 'Database: PostgreSQL');
  });

  it('one of a thing as one: a playlist, the figures, an import, a limit, a copy, the guests of a link', () => {
    // "1 tracks" and "1 plays" were the plural of every count.
    assert.equal(COMMANDS.playlists.show([{ name: 'Mix', size: 1 }]), 'Mix (1 track)');
    assert.equal(
      COMMANDS.stats.show({ span: 30, plays: 1, playedMs: 180_000, tracks: 1, topTracks: [], topPeople: [] }),
      'The last 30 days: 1 play, 3 min, 1 track',
    );
    assert.equal(
      COMMANDS['playlist-import'].show({ playlist: { name: 'Mix' }, tracks: 1, leftOut: 0 }),
      'Imported Mix: 1 track',
    );
    assert.equal(COMMANDS['person-limit'].show({ personLimit: 1 }), 'Each person may have 1 track in the queue');
    const copied = { phase: 'copied', where: 'PostgreSQL (db.example.com)', rows: 1, total: 1, ms: 100, error: null };
    assert.match(
      COMMANDS['database-move-status'].show({ state: copied, lastFailure: null }),
      /: copied 1 row in 0\.1 s/,
    );
    assert.match(
      COMMANDS['database-move-status'].show({ state: { ...copied, phase: 'copying', rows: 0 }, lastFailure: null }),
      /: copying, 0 of 1 row$/,
    );
    const tested = { ok: true, where: 'SQLite (other.db)', server: 'SQLite 3.50', roundTripMs: 1, schema: 11, rows: 1 };
    assert.match(
      COMMANDS['settings-test-database'].show({ ...tested, latest: 11, newFile: false, problem: null }),
      /, 1 row$/,
    );
    const link = {
      id: 1,
      createdByName: null,
      createdBy: null,
      expiresAt: Date.UTC(2026, 10, 30),
      guests: 0,
      maxGuests: 1,
    };
    assert.match(COMMANDS['listen-links'].show([link]), /, 0 of 1 guest, made by the host$/);
    assert.match(
      COMMANDS['listen-link-create'].show({ url: 'https://music.example.com/listen#c0de', link }),
      /, up to 1 guest; it is not shown again\)$/,
    );
  });

  it('a track added that plays at once as playing, not as added at 1', () => {
    const item = (position: number, title: string) => ({
      position,
      track: { title, url: `https://example.com/watch?v=${title}`, durationMs: 180_000 },
      addedByName: null,
    });
    const none = { skippedTooLong: 0, skippedFull: 0, skippedLimit: 0, skippedNotFound: 0 };
    assert.equal(COMMANDS.add.show({ items: [item(0, 'a')], started: true, ...none }), 'Playing now: a · 3:00');
    assert.equal(COMMANDS.add.show({ items: [item(2, 'a')], started: false, ...none }), 'Added at 3: a · 3:00');
    assert.equal(
      COMMANDS['playlist-load'].show({ items: [item(0, 'a'), item(1, 'b')], started: true, ...none }),
      'Added 2 tracks; the first is playing now',
    );
    // An older jukecord does not say: as before.
    assert.equal(COMMANDS.add.show({ items: [item(0, 'a')], ...none }), 'Added at 1: a · 3:00');
  });

  it('a track whose length is not known: no colon with nothing after it, and the place alone while it plays', () => {
    const track = { title: 'Quiet Tone', url: 'https://files.example.com/tone.ogg', durationMs: null };
    const player = {
      status: 'loading',
      track,
      addedByName: null,
      positionMs: 0,
      at: Date.now(),
      durationMs: null,
      repeat: 'off',
      progress: null,
      error: null,
      notice: null,
      waiting: false,
    };
    // "Getting ready:" with nothing after it was what `jump` printed for a direct link.
    assert.equal(COMMANDS['now-playing'].show(player), 'Getting ready\nQuiet Tone');
    assert.equal(COMMANDS['now-playing'].show({ ...player, progress: 0.42 }), 'Getting ready (42%)\nQuiet Tone');
    assert.equal(
      COMMANDS['now-playing'].show({ ...player, status: 'paused', positionMs: 42_000 }),
      'Paused: 0:42\nQuiet Tone',
    );
    // Known: where it is of how long, as before.
    assert.equal(
      COMMANDS['now-playing'].show({ ...player, status: 'paused', positionMs: 42_000, durationMs: 180_000 }),
      'Paused: 0:42 / 3:00\nQuiet Tone',
    );
  });

  it('the plain sound as the panel says it, "original", and takes that word for it', async () => {
    // "Sound: off" read as the sound turned off; the panel says Original.
    assert.equal(COMMANDS.sound.show({ volume: 100, preset: 'off' }), 'Voice volume 100%, sound: original');
    const settings = {
      djRoleId: null,
      roles: [],
      alertsChannelId: null,
      channels: [],
      voteSkip: false,
      takeTurns: false,
      personLimit: 0,
      stay: false,
      volume: 100,
      sound: 'off',
    };
    assert.match(COMMANDS.settings.show(settings), /^Sound: original$/m);
    // What it shows is what it takes; off still works.
    const typed = (word: string) => ({ args: [word], flags: new Map<string, string | true>() });
    assert.deepEqual(await COMMANDS.sound.request(typed('original'), {} as never), { body: { preset: 'off' } });
    assert.deepEqual(await COMMANDS.sound.request(typed('off'), {} as never), { body: { preset: 'off' } });
  });

  it("a server's settings and jukecord's own apart, in the help and in what they print", () => {
    // `settings` (the server's) and `settings list` (jukecord's, the host's) read alike.
    assert.match(COMMANDS.settings.summary, /^This server's settings/);
    assert.match(COMMANDS['host-settings'].summary, /^jukecord's own settings/);
    const server = {
      djRoleId: null,
      roles: [],
      alertsChannelId: null,
      channels: [],
      voteSkip: false,
      takeTurns: false,
      personLimit: 0,
      stay: false,
      volume: 100,
      sound: 'off',
    };
    assert.equal(COMMANDS.settings.show(server).split('\n')[0], "This server's settings");
    const host = {
      groups: [{ id: 'media', label: { en: 'Playback' } }],
      settings: [],
      restart: { pending: [], supervisor: 'docker', refusal: null },
    };
    assert.equal(COMMANDS['host-settings'].show(host).split('\n')[0], "jukecord's own settings");
  });

  it('every time in one form, in the time zone of the machine it runs on: the log as the history', () => {
    const zone = process.env.TZ;
    try {
      process.env.TZ = 'Asia/Seoul';
      // The log said UTC as ISO ("2026-11-26T08:41:43.120Z"), the history "11/26/2026, 5:41:43 PM".
      const record = {
        time: '2026-11-26T08:41:43.120Z',
        level: 'info',
        component: 'player',
        msg: 'started',
        fields: {},
      };
      assert.equal(COMMANDS.logs.show([record]), '2026-11-26 17:41:43 info  player: started');
      const played = { track: { title: 'a', url: 'https://example.com/a', durationMs: null }, addedByName: null };
      assert.equal(
        COMMANDS.history.show([{ ...played, playedAt: Date.parse('2026-11-26T08:41:43Z') }]),
        '2026-11-26 17:41:43  a',
      );
      // The other times the command prints, in the same form.
      const token = { id: 3, name: 'script', scope: 'control', usedAt: Date.parse('2026-11-30T23:05:09Z') };
      assert.equal(COMMANDS.tokens.show([token]), '3  script (control), used 2026-12-01 08:05:09');
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it('the rows of a database one by one, one of a kind as one', () => {
    assert.equal(
      rowsLine({ tracks: 1, history: 1, queue_items: 0, playlists: 1 }),
      'Rows: 3 (1 track, 1 play, 0 queued, 1 playlist)',
    );
    assert.equal(
      rowsLine({ tracks: 4, history: 4, queue_items: 5, playlists: 3, sessions: 2 }),
      'Rows: 18 (4 tracks, 4 plays, 5 queued, 3 playlists)',
    );
  });

  it('a track that could not be played as one sentence under "Nothing is playing", as the panel says it', () => {
    const player = { status: 'idle', track: null, repeat: 'off', autoplay: 'off', notice: null, positionMs: 0 };
    // Not "Nothing is playing (Neon Rain: the site answered 404)": the track named, why in words.
    assert.equal(
      COMMANDS['now-playing'].show({ ...player, error: 'Neon Rain: the site answered 404' }),
      'Nothing is playing\nCould not play Neon Rain because the site does not have it',
    );
    assert.equal(COMMANDS['now-playing'].show({ ...player, error: null }), 'Nothing is playing');
  });
});

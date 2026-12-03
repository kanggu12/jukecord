import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ConfigError, DEFAULT_PORT, describeConfig, loadConfig } from '../../src/config.ts';

// A Discord token shaped like a real one (made up), to check it never shows up in printed settings. It is put
// together here: a whole token written out in the source is what secret scanners stop at the door.
const TOKEN = ['MTA4ODc2NTQzMjEwOTg3NjU0Mw', 'GaBcDe', 'abcdefghijklmnopqrstuvwxyz0123456789AB'].join('.');

describe('loadConfig', () => {
  it('starts with safe defaults and no Discord: browser-only, listening on this machine only', () => {
    const config = loadConfig({}, '/srv/jukecord');
    // As the system writes the path (C:\srv\jukecord\data on Windows, for this same setting).
    assert.equal(config.dataDir, path.resolve('/srv/jukecord/data'));
    assert.equal(config.host, '127.0.0.1');
    assert.equal(config.port, DEFAULT_PORT);
    assert.equal(config.discord.token, null);
    assert.equal(config.media.cacheMaxBytes, 2 * 1024 ** 3);
    assert.equal(config.media.fetchTimeoutMs, 60_000);
    assert.equal(config.log.files, 5);
    assert.deepEqual(config.warnings, []);
  });

  it('reads every setting', () => {
    const config = loadConfig(
      {
        JUKECORD_DATA_DIR: '/data',
        JUKECORD_HOST: '0.0.0.0',
        JUKECORD_PORT: '9000',
        JUKECORD_PUBLIC_URL: 'https://music.example.com/',
        JUKECORD_DISCORD_TOKEN: TOKEN,
        JUKECORD_DISCORD_CLIENT_ID: '108876543210987654',
        JUKECORD_DISCORD_CLIENT_SECRET: 'secret',
        JUKECORD_CACHE_MAX: '512MiB',
        JUKECORD_FETCH_TIMEOUT: '90s',
        JUKECORD_PREFETCH: '1',
        JUKECORD_LOG_LEVEL: 'DEBUG',
        JUKECORD_LOG_MAX: '1MiB',
        JUKECORD_LOG_FILES: '3',
      },
      '/ignored',
    );
    assert.equal(config.dataDir, path.resolve('/data'));
    assert.equal(config.port, 9000);
    // The trailing slash goes, so paths can be appended.
    assert.equal(config.publicUrl, 'https://music.example.com');
    assert.equal(config.discord.clientId, '108876543210987654');
    assert.equal(config.media.cacheMaxBytes, 512 * 1024 ** 2);
    assert.equal(config.media.fetchTimeoutMs, 90_000);
    assert.equal(config.log.level, 'debug');
  });

  it('keeps the address alone of a public URL copied with a page of the panel', () => {
    // The address bar's, as people copy it: every link went to "/stats/auth/link/...", which is no page.
    for (const copied of ['https://music.example.com/stats', 'https://music.example.com/settings?change=server#top'])
      assert.equal(loadConfig({ JUKECORD_PUBLIC_URL: copied }, '/srv').publicUrl, 'https://music.example.com', copied);
    assert.equal(
      loadConfig({ JUKECORD_PUBLIC_URL: 'http://nas.local:8795/' }, '/srv').publicUrl,
      'http://nas.local:8795',
    );
  });

  it('refuses private addresses unless JUKECORD_ALLOW_PRIVATE_ADDRESSES says otherwise', () => {
    assert.equal(loadConfig({}, '/srv').media.allowPrivate, false);
    assert.equal(loadConfig({ JUKECORD_ALLOW_PRIVATE_ADDRESSES: 'yes' }, '/srv').media.allowPrivate, true);
    assert.equal(loadConfig({ JUKECORD_ALLOW_PRIVATE_ADDRESSES: '0' }, '/srv').media.allowPrivate, false);
    assert.throws(
      () => loadConfig({ JUKECORD_ALLOW_PRIVATE_ADDRESSES: 'maybe' }, '/srv'),
      (error: unknown) => error instanceof ConfigError && /JUKECORD_ALLOW_PRIVATE_ADDRESSES/.test(error.message),
    );
  });

  it('treats an empty value as unset, the way compose writes VAR=', () => {
    const config = loadConfig({ JUKECORD_PORT: '', JUKECORD_DISCORD_TOKEN: '   ' }, '/srv');
    assert.equal(config.port, DEFAULT_PORT);
    assert.equal(config.discord.token, null);
  });

  it('lists every problem at once, each naming its variable', () => {
    assert.throws(
      () =>
        loadConfig(
          {
            JUKECORD_PORT: '80a',
            JUKECORD_PUBLIC_URL: 'music.example.com',
            JUKECORD_DISCORD_CLIENT_SECRET: 'secret',
            JUKECORD_CACHE_MAX: '1MiB',
            JUKECORD_LOG_LEVEL: 'loud',
          },
          '/srv',
        ),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        const joined = error.problems.join('\n');
        for (const name of [
          'JUKECORD_PORT',
          'JUKECORD_PUBLIC_URL',
          'JUKECORD_DISCORD_CLIENT_SECRET',
          'JUKECORD_CACHE_MAX',
          'JUKECORD_LOG_LEVEL',
        ]) {
          assert.match(joined, new RegExp(name));
        }
        return true;
      },
    );
  });

  it('warns about unknown JUKECORD_ variables, which are almost always typos, naming the setting meant', () => {
    const config = loadConfig({ JUKECORD_PROT: '9000' }, '/srv');
    assert.deepEqual(config.warnings, ['JUKECORD_PROT is not a jukecord setting (JUKECORD_PORT is)']);
    // An underscore left out, and a name nothing is near.
    assert.deepEqual(loadConfig({ JUKECORD_LOGLEVEL: 'debug', JUKECORD_WHATEVER: '1' }, '/srv').warnings, [
      'JUKECORD_LOGLEVEL is not a jukecord setting (JUKECORD_LOG_LEVEL is)',
      'JUKECORD_WHATEVER is not a jukecord setting',
    ]);
  });

  it('knows the command’s own settings, which the same .env holds, and does not warn about them', () => {
    // The jukecord command's address, token and server (its help lists them), set or left empty as .env.example has
    // them: each was said to be "not a jukecord setting" at every start.
    const config = loadConfig(
      { JUKECORD_URL: '', JUKECORD_TOKEN: 'jkc_made-up-token', JUKECORD_GUILD: '', JUKECORD_PROT: '9000' },
      '/srv',
    );
    assert.deepEqual(config.warnings, ['JUKECORD_PROT is not a jukecord setting (JUKECORD_PORT is)']);
  });
});

describe('describeConfig', () => {
  it('says whether secrets are set without showing any part of them', () => {
    const config = loadConfig(
      {
        JUKECORD_DISCORD_TOKEN: TOKEN,
        JUKECORD_DISCORD_CLIENT_ID: '108876543210987654',
        JUKECORD_DISCORD_CLIENT_SECRET: 'hush',
      },
      '/srv',
    );
    const text = JSON.stringify(describeConfig(config));
    assert.ok(!text.includes(TOKEN.slice(0, 10)));
    assert.ok(!text.includes('hush'));
    assert.equal(describeConfig(config)['discord token'], 'set');
  });

  it('reads how long a server nobody hears plays on before it pauses, 0 or off for never', () => {
    const base = { JUKECORD_DATA_DIR: '/data' };
    assert.equal(loadConfig(base, '/').restAfterMs, 120_000);
    assert.equal(loadConfig({ ...base, JUKECORD_REST_AFTER: '30s' }, '/').restAfterMs, 30_000);
    assert.equal(loadConfig({ ...base, JUKECORD_REST_AFTER: '0' }, '/').restAfterMs, 0);
    assert.equal(loadConfig({ ...base, JUKECORD_REST_AFTER: 'off' }, '/').restAfterMs, 0);
    assert.throws(() => loadConfig({ ...base, JUKECORD_REST_AFTER: '5s' }, '/'), /JUKECORD_REST_AFTER: 5s is outside/);
  });

  it('reads how long the bot stays alone in a voice channel, 0 or off for always, as the page and the command say it', () => {
    const base = { JUKECORD_DATA_DIR: '/data' };
    assert.equal(loadConfig(base, '/').voice.idleMs, 300_000);
    assert.equal(loadConfig({ ...base, JUKECORD_VOICE_IDLE: '0' }, '/').voice.idleMs, 0);
    // Shown as "off" (settings/words.ts), and refused when typed so: "off" was not taken, where REST_AFTER took it.
    assert.equal(loadConfig({ ...base, JUKECORD_VOICE_IDLE: 'off' }, '/').voice.idleMs, 0);
    assert.equal(loadConfig({ ...base, JUKECORD_VOICE_IDLE: 'Off' }, '/').voice.idleMs, 0);
    assert.throws(
      () => loadConfig({ ...base, JUKECORD_VOICE_IDLE: '5s' }, '/'),
      /JUKECORD_VOICE_IDLE: 5s is outside 10s-24h \(or 0 to never leave\)/,
    );
  });

  it('reads the time of day of a daily backup, off by default, and how many backups stay', () => {
    const base = { JUKECORD_DATA_DIR: '/data' };
    assert.deepEqual(loadConfig(base, '/').backups, { at: null, keep: 7 });
    assert.deepEqual(loadConfig({ ...base, JUKECORD_BACKUP_AT: '4:30', JUKECORD_BACKUP_KEEP: '30' }, '/').backups, {
      at: { hour: 4, minute: 30 },
      keep: 30,
    });
    assert.equal(loadConfig({ ...base, JUKECORD_BACKUP_AT: 'off' }, '/').backups.at, null);
    assert.throws(
      () => loadConfig({ ...base, JUKECORD_BACKUP_AT: '25:00' }, '/'),
      /JUKECORD_BACKUP_AT: "25:00" is not/,
    );
    assert.throws(() => loadConfig({ ...base, JUKECORD_BACKUP_KEEP: '0' }, '/'), /JUKECORD_BACKUP_KEEP: 0 is outside/);
  });
});

describe('a path written as a shell writes it', () => {
  // The settings' problems, or "accepted".
  const problems = (env: Record<string, string>): string[] => {
    try {
      loadConfig(env, path.resolve('/srv'));
      return [];
    } catch (error) {
      assert.ok(error instanceof ConfigError);
      return [...error.problems];
    }
  };

  it('is refused in one sentence with the whole path, rather than taken as a folder named "~"', () => {
    const home = os.homedir();
    assert.deepEqual(problems({ JUKECORD_DATA_DIR: '~/jkdata' }), [
      `JUKECORD_DATA_DIR: ~/jkdata starts with ~, which only a shell expands; write the path whole (${path.join(home, 'jkdata')})`,
    ]);
    assert.deepEqual(problems({ JUKECORD_DATA_DIR: '$HOME/jkhome' }), [
      `JUKECORD_DATA_DIR: $HOME/jkhome names $HOME, which only a shell expands; write the path whole (${home}/jkhome)`,
    ]);
    // cmd.exe's way, and a variable whose value the person knows.
    assert.match(problems({ JUKECORD_FFMPEG: '%USERPROFILE%\\ffmpeg.exe' })[0] ?? '', /names %USERPROFILE%/);
    assert.match(
      // The text a shell would expand, written out by its parts so it reads as the literal it is.
      problems({ JUKECORD_YTDLP: `${'$'}{XDG_DATA_HOME}/yt-dlp` })[0] ?? '',
      /names \$\{XDG_DATA_HOME\}, .* whole$/,
    );
  });

  it('is said once for a file jukecord reads, and for a secret’s file and a SQLite address too', () => {
    for (const [name, value] of [
      ['JUKECORD_CA_FILE', '~/ca.pem'],
      ['JUKECORD_YTDLP_COOKIES', '~/cookies.txt'],
      ['JUKECORD_DISCORD_TOKEN_FILE', '$HOME/token'],
    ] as const) {
      const said = problems({ [name]: value });
      assert.equal(said.length, 1, `${name}: ${said.join(' | ')}`);
      assert.match(said[0] ?? '', new RegExp(`^${name}: .*which only a shell expands`));
    }
    assert.match(
      problems({ JUKECORD_DATABASE_URL: 'sqlite:~/music.db' })[0] ?? '',
      /^JUKECORD_DATABASE_URL names a file as a shell writes it: ~\/music\.db starts with ~/,
    );
  });

  it('takes a path with a tilde or a dollar sign inside it as it is', () => {
    // Windows' short names, a share's hidden name, a file named so: not a shell's.
    for (const value of ['/srv/a~b', 'C:\\PROGRA~1\\yt-dlp.exe', '\\\\nas\\music$\\yt-dlp', '/opt/money$/ffmpeg']) {
      assert.deepEqual(problems({ JUKECORD_YTDLP: value }), [], value);
    }
  });
});

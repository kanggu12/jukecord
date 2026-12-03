/**
 * The CLI against a real server on a port: what people type, what they see, and the exit codes.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LoginChecks } from '../../src/auth/check.ts';
import { COMMANDS } from '../../src/cli/commands.ts';
import { type Here, listensElsewhere, parseLine, run, STARTING_WAIT_MS, SWITCHES, VALUED } from '../../src/cli/main.ts';
import { holdDataFolder } from '../../src/folder-hold.ts';
import { commandWord } from '../../src/reach.ts';
import { testLog } from '../support/bus.ts';
import { freePort } from '../support/port.ts';
import { exampleTrack, GUILD, HOST_TOKEN, type TestServer, testServer } from '../support/web.ts';

describe('parseLine', () => {
  it('separates words from options in both spellings, and keeps words after --', () => {
    const words = parseLine(['add', 'never', 'gonna', '--next', '--limit', '5', '--scope=read', '--', '--help']);
    assert.deepEqual(words.args, ['add', 'never', 'gonna', '--help']);
    assert.deepEqual(
      [...words.flags],
      [
        ['next', true],
        ['limit', '5'],
        ['scope', 'read'],
      ],
    );
  });
});

describe('the options every command names', () => {
  it('takes each option a usage names: one with a value as a value, a switch as a switch', () => {
    // "[--limit 20]", "[--ca <file>]", "[--password -]": an option and its value; "[--next]": a switch.
    const named: string[] = [];
    for (const command of Object.values(COMMANDS)) {
      for (const [, name, value] of command.usage.matchAll(/\[--([a-z][a-z-]*)( [^\]]+)?\]/g)) {
        named.push(name ?? '');
        if (value) assert.ok(VALUED.has(name ?? ''), `${command.name}: --${name} takes a value nothing reads`);
        else assert.ok(SWITCHES.has(name ?? ''), `${command.name}: --${name} is a switch nothing reads`);
      }
    }
    assert.ok(named.includes('ca') && named.includes('password') && named.includes('replace'));
  });

  it('hands --ca to jukecord from each test that names it', async () => {
    // A server with the host's settings and the login checks; a file that is no PEM of authorities, which jukecord
    // refuses by name: what it says is proof the file reached it.
    const server = await testServer({
      listen: true,
      hostSettings: {},
      loginChecks: new LoginChecks({
        env: {},
        cwd: '/srv',
        redirectUri: 'http://localhost:8795/auth/sso/callback',
        afterLogout: 'http://localhost:8795/login',
        log: testLog().log,
      }),
    });
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-ca-'));
    try {
      fs.writeFileSync(path.join(dataDir, 'host-token'), `${HOST_TOKEN}\n`);
      const file = path.join(dataDir, 'not-authorities.pem');
      fs.writeFileSync(file, 'not a certificate at all\n');
      for (const line of [
        ['settings', 'test-database', 'sqlite:elsewhere.db'],
        ['settings', 'test-cache', 'rediss://127.0.0.1:1'],
        ['settings', 'test-bus', 'rediss://127.0.0.1:1'],
        ['auth', 'test-oidc'],
        ['auth', 'test-ldap'],
      ]) {
        const out: string[] = [];
        const code = await run(
          [...line, '--ca', file],
          { JUKECORD_URL: server.url, JUKECORD_DATA_DIR: dataDir },
          (text) => out.push(text),
        );
        assert.deepEqual(
          [code, /it has no certificate in PEM form/.test(out.join('\n'))],
          [1, true],
          `${line.join(' ')}: ${out.join('\n')}`,
        );
      }
    } finally {
      await server.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('the jukecord command', () => {
  let server: TestServer;
  let env: NodeJS.ProcessEnv;
  let dataDir: string;

  before(async () => {
    server = await testServer({
      listen: true,
      found: { three: [exampleTrack('a'), exampleTrack('b'), exampleTrack('c')] },
    });
    // The host token is found in the data directory, as `./jukecord <command>` does it.
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-'));
    fs.writeFileSync(path.join(dataDir, 'host-token'), `${HOST_TOKEN}\n`);
    env = { JUKECORD_URL: server.url, JUKECORD_DATA_DIR: dataDir };
  });
  after(async () => {
    await server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  // Runs one command line and returns its exit code and output.
  async function cli(line: string, extra: NodeJS.ProcessEnv = {}) {
    const out: string[] = [];
    const code = await run(line.split(' ').filter(Boolean), { ...env, ...extra }, (text) => out.push(text));
    return { code, out: out.join('\n') };
  }

  it('asks which server when there are two, and uses the one named', async () => {
    const unnamed = await cli('queue');
    assert.equal(unnamed.code, 2);
    assert.match(unnamed.out, /--guild/);
    assert.match(unnamed.out, /Example Server/);
    const named = await cli('queue', { JUKECORD_GUILD: GUILD });
    assert.deepEqual(named, { code: 0, out: 'The queue is empty' });
  });

  it('adds, shows, moves and removes by the numbers people see', async () => {
    const extra = { JUKECORD_GUILD: GUILD };
    // Nothing played: the first plays at once, and the other two are 1 and 2 in the queue.
    assert.equal((await cli('add three', extra)).out, 'Added 3 tracks; the first is playing now');
    assert.equal((await cli('queue', extra)).out, '1. Track b · 3:00\n2. Track c · 3:00');
    assert.equal((await cli('move 2 1', extra)).code, 0);
    assert.equal((await cli('queue', extra)).out, '1. Track c · 3:00\n2. Track b · 3:00');
    assert.equal((await cli('remove 1', extra)).code, 0);
    assert.equal((await cli('queue', extra)).out, '1. Track b · 3:00');
    // Playing a queued track now takes it out of the queue and makes it current.
    assert.equal((await cli('jump 1', extra)).code, 0);
    assert.equal((await cli('queue', extra)).out, 'The queue is empty');
    assert.match((await cli('np', extra)).out, /Track b/);
    const missing = await cli('remove 9', extra);
    assert.equal(missing.code, 2);
    assert.match(missing.out, /no track number 9/);
    const json = await cli('np --json', extra);
    assert.equal(JSON.parse(json.out).track.title, 'Track b');
  });

  it('exits 1 with the reason when jukecord refuses, 2 for typing mistakes, 3 when nobody answers', async () => {
    const refused = await cli('skip', { JUKECORD_GUILD: '100000000000000002' });
    assert.equal(refused.code, 1);
    assert.match(refused.out, /nothing is playing/);
    assert.equal((await cli('repeat sometimes', { JUKECORD_GUILD: GUILD })).code, 2);
    assert.equal((await cli('fly')).code, 2);
    const away = await cli('status', { JUKECORD_URL: 'http://127.0.0.1:9' });
    assert.equal(away.code, 3);
    assert.match(away.out, /not answering/);
    const wrong = await cli('whoami', { JUKECORD_TOKEN: 'jkc_wrong' });
    assert.equal(wrong.code, 1);
    assert.match(wrong.out, /token was refused/);
  });

  it('exits 4 for an address held back after too many failed logins, as for every "try again later"', async () => {
    const held = await testServer({ listen: true });
    try {
      const wrong = { JUKECORD_URL: held.url, JUKECORD_TOKEN: 'jkc_wrong' };
      for (let i = 0; i < 20; i += 1) assert.equal(await run(['whoami'], wrong, () => {}), 1);
      const out: string[] = [];
      // It said "wait ten minutes" with no Retry-After, and exited 1 as for a refusal.
      assert.equal(await run(['whoami'], wrong, (text) => out.push(text)), 4);
      assert.match(out.join(''), /too many failed logins from this address; try again in 10 minutes/);
    } finally {
      await held.close();
    }
  });

  it("exits 4 for a lookup that met a moment's trouble, 1 for a yt-dlp too old and for an address with nothing", async () => {
    const troubled = await testServer({
      listen: true,
      browserOnly: true,
      failing: {
        'http://slow.example/a.ogg': 'yt-dlp took longer than 10 s',
        'https://youtu.be/ccccccccccc': 'yt-dlp 2025.04.30 is too old for YouTube, which needs 2025.11.12 or newer',
        'https://youtu.be/ddddddddddd': 'ERROR: [youtube] ddddddddddd: Video unavailable',
      },
    });
    try {
      const at = { JUKECORD_URL: troubled.url, JUKECORD_DATA_DIR: dataDir };
      const add = async (input: string) => {
        const out: string[] = [];
        const code = await run(['add', input], at, (text) => out.push(text));
        return [code, out.join('\n')];
      };
      // The time limit: try again later (it exited 1, as for an address that does not exist).
      assert.deepEqual(await add('http://slow.example/a.ogg'), [4, 'jukecord: getting it took too long']);
      // A yt-dlp too old: a refusal until the host updates it.
      const old = await add('https://youtu.be/ccccccccccc');
      assert.equal(old[0], 1);
      assert.match(String(old[1]), /yt-dlp 2025\.04\.30 is too old for YouTube/);
      assert.deepEqual(await add('https://youtu.be/ddddddddddd'), [1, 'jukecord: the video is unavailable']);
    } finally {
      await troubled.close();
    }
  });

  it('makes a token that then works on its own', async () => {
    const made = await cli('token create laptop --scope read');
    const token = made.out.split('\n')[0] ?? '';
    assert.match(token, /^jkc_/);
    assert.equal((await cli('whoami', { JUKECORD_TOKEN: token })).out, 'the host (read)');
    assert.equal((await cli('shuffle', { JUKECORD_TOKEN: token, JUKECORD_GUILD: GUILD })).code, 1);
  });

  it('says what a value may be in its own words, before asking jukecord', async () => {
    const level = await cli('logs --level nonsense');
    assert.equal(level.code, 2);
    assert.match(level.out, /^jukecord logs: --level is debug, info, warn or error$/m);
    const limit = await cli('history --limit 0', { JUKECORD_GUILD: GUILD });
    assert.equal(limit.code, 2);
    assert.match(limit.out, /^jukecord history: --limit is 1 to 200$/m);
    const days = await cli('stats --days=400', { JUKECORD_GUILD: GUILD });
    assert.equal(days.code, 2);
    assert.match(days.out, /^jukecord stats: --days is 1 to 366$/m);
    const guild = await cli('np --guild 123');
    assert.equal(guild.code, 2);
    assert.match(guild.out, /^jukecord np: --guild takes a server ID \(see node .*main\.ts servers\)$/m);
  });

  it('shows one command when asked for its help', async () => {
    const help = await cli('help add');
    // The command as a checkout types it, where these tests run (node src/cli/main.ts).
    assert.deepEqual(help, {
      code: 0,
      out: `Usage: ${commandWord(env)} add <address or words> [--next]\n  Add to the queue (plays if nothing is)`,
    });
    assert.deepEqual(await cli('add --help'), help);
    const two = await cli('help playlist save');
    assert.ok(two.out.split('\n').includes(`Usage: ${commandWord(env)} playlist save <name>`), two.out);
    const none = await cli('help fly');
    assert.equal(none.code, 2);
    assert.match(none.out, /there is no command "fly"/);
  });

  it('says a refusal under --json as JSON, and exits 4 when jukecord says to try again later', async () => {
    const out: { text: string; error: boolean }[] = [];
    const code = await run(['skip', '--json'], { ...env, JUKECORD_GUILD: '100000000000000002' }, (text, error) =>
      out.push({ text, error: Boolean(error) }),
    );
    assert.equal(code, 1);
    assert.deepEqual(out, [
      { text: JSON.stringify({ error: { code: 'conflict', message: 'nothing is playing' } }, null, 2), error: true },
    ]);
    // A typing mistake too, with its own code, whether it is found before jukecord is asked or after.
    for (const line of [
      ['repeat', 'sometimes', '--json'],
      ['fly', '--json'],
      ['np', '--jsno', '--json'],
    ]) {
      const typed: string[] = [];
      assert.equal(await run(line, env, (text) => typed.push(text)), 2, line.join(' '));
      assert.equal(JSON.parse(typed.join('')).error.code, 'usage', line.join(' '));
    }
    // Answered "try again later" (a rate, a busy moment: an answer with Retry-After): 4, apart from a refusal.
    const later = await testServer({ listen: true, rates: { changes: { perSecond: 1, burst: 1 } } });
    try {
      later.directory.join(GUILD, '300000000000000001');
      const made = await later.auth.createToken(
        { principal: { kind: 'user', userId: '300000000000000001' }, scope: 'control', via: 'token' } as never,
        'script',
        'control',
      );
      const asScript = { JUKECORD_URL: later.url, JUKECORD_TOKEN: made.token, JUKECORD_GUILD: GUILD };
      const first: string[] = [];
      assert.equal(await run(['shuffle'], asScript, (text) => first.push(text)), 0);
      const second: string[] = [];
      assert.equal(await run(['shuffle'], asScript, (text) => second.push(text)), 4);
      assert.match(second.join(''), /too many changes at once; try again in a moment/);
    } finally {
      await later.close();
    }
  });

  it('chooses where jukecord tells the server about trouble, and shows it with the settings', async () => {
    const extra = { JUKECORD_GUILD: GUILD };
    const chosen = await cli('alerts 600000000000000001', extra);
    assert.equal(chosen.code, 0);
    assert.match(chosen.out, /^Alerts: #jukecord-alerts$/m);
    assert.match(chosen.out, /^ {2}600000000000000001 {2}#jukecord-alerts$/m);
    assert.match((await cli('alerts none', extra)).out, /^Alerts: none$/m);
    assert.equal((await cli('alerts', extra)).code, 2);
  });

  it('points a word it does not know at the help as it is typed where it runs', async () => {
    // The release's launcher sets JUKECORD_SUPERVISOR=launcher for every command it runs, the front door's container
    // has docker: both are ./jukecord.
    for (const supervisor of ['launcher', 'docker']) {
      const unknown = await cli('karaoke on', { JUKECORD_SUPERVISOR: supervisor });
      assert.deepEqual(
        [unknown.code, unknown.out],
        [2, 'jukecord: there is no command "karaoke on" (see ./jukecord help)'],
      );
      const option = await cli('np --jsno', { JUKECORD_SUPERVISOR: supervisor });
      assert.equal(option.out, 'jukecord: there is no option --jsno (see ./jukecord help)');
    }
  });

  it('prints help with every command', async () => {
    const help = await cli('--help');
    assert.equal(help.code, 0);
    for (const word of ['np', 'add', 'playlist save', 'token create', 'doctor', 'link'])
      assert.ok(help.out.includes(`  ${word}`), word);
  });

  it('refuses words after a command that takes none, rather than doing what the command alone does', async () => {
    const extra = { JUKECORD_GUILD: GUILD };
    await cli('add three', extra);
    // The player as it is, to see that nothing was asked of it.
    const was = JSON.parse((await cli('np --json', extra)).out);
    // "stop after" stopped the music at once; "skip 3" skipped one track instead of going to the third.
    const stop = await cli('stop after', extra);
    assert.equal(stop.code, 2);
    assert.match(
      stop.out,
      /^jukecord stop: takes nothing after it \(to stop when this track ends: node .*main\.ts stop-after\)$/m,
    );
    const skip = await cli('skip 3', extra);
    assert.equal(skip.code, 2);
    assert.match(skip.out, /^jukecord skip: takes nothing after it \(to play number 3 now: node .*main\.ts jump 3\)$/m);
    const queue = await cli('queue everything', extra);
    assert.equal(queue.code, 2);
    assert.match(queue.out, /^jukecord queue: takes nothing after it$/m);
    assert.match(queue.out, /^Usage: node .*main\.ts queue$/m);
    const now = JSON.parse((await cli('np --json', extra)).out);
    assert.deepEqual([now.status, now.track?.id], [was.status, was.track?.id]);
    // More words than a command takes, and a word where only options are: the link logged its browser in as the host,
    // and of two numbers one was removed.
    for (const [typed, refusal] of [
      ['link read', /^jukecord link: takes options only \(node .*main\.ts link --scope read\)$/m],
      ['share 30', /^jukecord share: takes options only \(node .*main\.ts share --days 30\)$/m],
      ['remove 1 2', /^jukecord remove: takes one word: "2" is left over$/m],
      ['move 1 2 3', /^jukecord move: takes 2 words: "3" is left over$/m],
      ['token revoke 1 2', /^jukecord token revoke: takes one word: "2" is left over$/m],
      // Options with no command: what is missing, not the whole help.
      [`--guild ${GUILD}`, /^jukecord: say which command \(see /m],
      ['--foo', /^jukecord: there is no option --foo \(see /m],
    ] as const) {
      const answer = await cli(typed, extra);
      assert.equal(answer.code, 2, typed);
      assert.match(answer.out, refusal);
      assert.ok(!answer.out.includes('playlist save'), `${typed}: not the whole help`);
    }
    // That the music stops after this track is said with what plays, as the panel says it.
    await cli('stop-after', extra);
    assert.match((await cli('np', extra)).out, /^Stops after this track$/m);
    await cli('stop-after off', extra);
    assert.doesNotMatch((await cli('np', extra)).out, /Stops after/);
  });

  it('says a wrong ID or number in words, before asking jukecord', async () => {
    const extra = { JUKECORD_GUILD: GUILD };
    const join = await cli('join abc', extra);
    assert.equal(join.code, 2);
    assert.match(join.out, /^jukecord join: say a voice channel ID \(see node .*main\.ts channels\)$/m);
    const dj = await cli('dj abc', extra);
    assert.equal(dj.code, 2);
    assert.match(dj.out, /^jukecord dj: say a role ID \(see node .*main\.ts settings\) or none$/m);
    const alerts = await cli('alerts abc', extra);
    assert.equal(alerts.code, 2);
    assert.match(alerts.out, /^jukecord alerts: say a channel ID \(see node .*main\.ts settings\) or none$/m);
    const limit = await cli('limit 99999', extra);
    assert.equal(limit.code, 2);
    assert.match(limit.out, /^jukecord limit: say how many tracks, 0 to 1000 \(0 for no limit\)$/m);
    // A new place past the queue's end, in the numbers people typed (the API's answer counted from 0).
    await cli('add three', extra);
    const size = JSON.parse((await cli('queue --json', extra)).out).items.length;
    const move = await cli(`move 1 ${size + 5}`, extra);
    assert.equal(move.code, 2);
    assert.match(
      move.out,
      new RegExp(`^jukecord move: there is no number ${size + 5} in the queue \\(it has ${size}\\)$`, 'm'),
    );
  });

  it("lists a group's commands for the group's name alone", async () => {
    const help = await cli('help playlist');
    assert.equal(help.code, 0);
    assert.match(help.out, /^Usage: node .*main\.ts playlist <save\|load\|rename\|delete\|export\|import> \.\.\.$/m);
    assert.match(help.out, /^ {2}playlist save <name> +Save the current track and the queue$/m);
    assert.match(help.out, /^ {2}playlist import <name> <file>/m);
    // Typed as a command, the same list, as the typing mistake it is.
    const typed = await cli('token');
    assert.equal(typed.code, 2);
    assert.match(typed.out, /^jukecord token: say which one$/m);
    assert.match(typed.out, /^ {2}token create <name> \[--scope read\|control\|admin\]$/m);
    assert.match(typed.out, /^ +Make an API token \(shown once\)$/m);
    // The start of a word is no group: "tok" is not "token".
    assert.match((await cli('help tok')).out, /there is no command "tok"/);
  });
});

describe('the command with no token that works', () => {
  it('names the data folder it looked in, and says to give it the one jukecord runs with', async () => {
    // jukecord with its data folder given to it alone (a systemd unit's Environment=, a variable given to start only):
    // the command, typed in a shell, looks in another folder, where no host token is, or another jukecord's.
    const server = await testServer({ listen: true });
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-elsewhere-'));
    try {
      const ask = async () => {
        const err: string[] = [];
        const code = await run(
          ['servers'],
          { JUKECORD_URL: server.url, JUKECORD_DATA_DIR: elsewhere },
          (text, error) => {
            if (error) err.push(text);
          },
        );
        return { code, err: err.join('\n') };
      };
      // No host token there: it said to make a token with token create, which needs a token itself.
      const none = await ask();
      assert.equal(none.code, 1);
      assert.equal(
        none.err,
        `jukecord: needs a token, and the data folder this command looked in, ${elsewhere}, holds no host token: give it the JUKECORD_DATA_DIR jukecord runs with (.env is read by both), or a token with --token or JUKECORD_TOKEN`,
      );
      // Another jukecord's host token there (another user's own folder, say): it said only that the token was refused.
      fs.writeFileSync(path.join(elsewhere, 'host-token'), 'jkc_not-this-jukecords-host-token-0000\n');
      const other = await ask();
      assert.equal(other.code, 1);
      assert.equal(
        other.err,
        `jukecord: the host token of the data folder ${elsewhere} was refused: it is not the folder of this jukecord; give the command the JUKECORD_DATA_DIR jukecord runs with (.env is read by both)`,
      );
    } finally {
      await server.close();
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});

describe('the host token, which never leaves this machine', () => {
  // A jukecord's stand-in at an address (and at the IPv6 loopback with the same port, for localhost, when it can): it
  // lets in the host token alone, as jukecord does, and keeps what each request was sent.
  async function standIn(host: string, also: string | null = null) {
    const sent: (string | undefined)[] = [];
    const answer = (request: http.IncomingMessage, response: http.ServerResponse) => {
      sent.push(request.headers.authorization);
      response.setHeader('content-type', 'application/json');
      if (request.headers.authorization === `Bearer ${HOST_TOKEN}`) {
        response.end('[]');
        return;
      }
      response.statusCode = 401;
      response.end(JSON.stringify({ error: { code: 'unauthorized', message: 'log in first' } }));
    };
    const listening: http.Server[] = [];
    const listen = (at: string, port: number) =>
      new Promise<http.Server>((resolve, reject) => {
        const server = http.createServer(answer);
        server.once('error', reject);
        server.listen(port, at, () => resolve(server));
      });
    const first = await listen(host, 0);
    listening.push(first);
    const port = (first.address() as net.AddressInfo).port;
    // The second address on the same port, where it can be had (a system without IPv6 has the first alone).
    if (also)
      await listen(also, port).then(
        (server) => listening.push(server),
        () => {},
      );
    return {
      port,
      sent,
      close: async () => {
        for (const server of listening) {
          // fetch keeps its connection open for the next request: ended here, so the close does not wait for it.
          server.closeAllConnections();
          await new Promise((resolve) => server.close(resolve));
        }
      },
    };
  }

  // `jukecord servers` with no token, from a data folder that holds the host token.
  async function servers(url: string, here?: Here) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-host-token-'));
    try {
      fs.writeFileSync(path.join(dataDir, 'host-token'), `${HOST_TOKEN}\n`);
      const out: string[] = [];
      const err: string[] = [];
      const code = await run(
        ['servers'],
        { JUKECORD_URL: url, JUKECORD_DATA_DIR: dataDir },
        (text, error) => (error ? err : out).push(text),
        STARTING_WAIT_MS,
        here,
      );
      return { code, out, err };
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }

  // This machine's first address on a network (not the loopback), where there is one.
  const network = Object.values(os.networkInterfaces())
    .flat()
    .find((entry) => entry && !entry.internal && entry.family === 'IPv4')?.address;

  // What another machine's address gets: no token, and the words for it.
  const elsewhere = (url: string) => [
    `jukecord: needs a token made by the jukecord at ${url} (API tokens in its panel's menu): give it to the command with --token or JUKECORD_TOKEN`,
  ];

  it('is sent to the loopback, localhost, and this machine’s own addresses', async (t) => {
    for (const [what, host, at, also] of [
      ['127.0.0.1', '127.0.0.1', '127.0.0.1', null],
      ['another address of the loopback', '127.0.0.2', '127.0.0.2', null],
      ['the IPv6 loopback', '::1', '[::1]', null],
      ['localhost', '127.0.0.1', 'localhost', '::1'],
      ['an address of its own network', network, network, null],
    ] as const) {
      if (!host || !at) {
        t.diagnostic(`${what}: this machine has none`);
        continue;
      }
      const jukecord = await standIn(host, also).catch((error: NodeJS.ErrnoException) => {
        // A system without IPv6 (or without 127.0.0.2, as macOS): that address cannot be tried here.
        if (error.code === 'EADDRNOTAVAIL' || error.code === 'EAFNOSUPPORT') return null;
        throw error;
      });
      if (!jukecord) {
        t.diagnostic(`${what}: cannot listen there`);
        continue;
      }
      try {
        const got = await servers(`http://${at}:${jukecord.port}`);
        assert.deepEqual([got.code, got.out, jukecord.sent], [0, ['No servers'], [`Bearer ${HOST_TOKEN}`]], what);
      } finally {
        await jukecord.close();
      }
    }
  });

  it('is not sent to another machine’s address, and the command says to give it a token made there', async (t) => {
    if (!network) {
      t.skip('this machine has no address but the loopback');
      return;
    }
    // This machine's network address, counted as another machine's: the interfaces given are the loopback's alone.
    const loopbackOnly: Here = {
      interfaces: () => ({
        lo: Object.values(os.networkInterfaces())
          .flat()
          .filter((entry): entry is os.NetworkInterfaceInfo => entry?.internal === true),
      }),
    };
    const jukecord = await standIn(network);
    try {
      const url = `http://${network}:${jukecord.port}`;
      const got = await servers(url, loopbackOnly);
      // No token sent (the host token was, and let the command in), and the words for another machine's jukecord.
      assert.deepEqual([got.code, jukecord.sent, got.err], [1, [undefined], elsewhere(url)]);
    } finally {
      await jukecord.close();
    }
  });

  it('is not sent to a name, even one of this machine’s, and the command says how to do without it', async (t) => {
    // This machine's own name, or the IPv6 loopback's in Debian's hosts file: the first that resolves here. A name is
    // not looked up for the host token, whatever it resolves to: whoever answers for it could answer this machine to
    // that lookup, and another to the connection's own.
    let name: string | null = null;
    let found: string | null = null;
    for (const candidate of [os.hostname(), 'ip6-localhost', 'ip6-loopback']) {
      try {
        found = (await dns.lookup(candidate)).address;
        name = candidate;
        break;
      } catch {
        // Not a name this machine knows: the next.
      }
    }
    if (!name || !found) {
      t.skip('no name here resolves to this machine but localhost');
      return;
    }
    const jukecord = await standIn(found);
    try {
      const got = await servers(`http://${name}:${jukecord.port}`);
      // No token sent (the host token was, the name resolving to this machine), and how to do without it.
      assert.deepEqual(
        [got.code, jukecord.sent, got.err],
        [
          1,
          [undefined],
          [
            "jukecord: needs a token: give the command one with --token or JUKECORD_TOKEN, or reach this machine's jukecord by 127.0.0.1 or its address (the host token is not sent to a name, which a lookup could turn elsewhere)",
          ],
        ],
      );
    } finally {
      await jukecord.close();
    }
  });
});

describe('a login link that another machine cannot open as it is', () => {
  it('gives the link at the addresses other machines reach too, and says where a cluster’s localhost opens', async () => {
    // A jukecord on every address of a machine on 192.0.2.20, with no public address: its links carry localhost.
    const server = await testServer({ listen: true, elsewhere: ['http://192.0.2.20:8795'] });
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-link-'));
    try {
      fs.writeFileSync(path.join(dataDir, 'host-token'), `${HOST_TOKEN}\n`);
      const link = async (extra: NodeJS.ProcessEnv) => {
        const out: string[] = [];
        const err: string[] = [];
        const code = await run(
          ['link'],
          { JUKECORD_URL: server.url, JUKECORD_DATA_DIR: dataDir, ...extra },
          (text, error) => (error ? err : out).push(text),
        );
        return { code, out, err };
      };
      // The link alone on stdout (the launcher's and the front door's `open` take it from there), the others beside it.
      const here = await link({});
      assert.equal(here.code, 0);
      assert.equal(here.out.length, 1);
      const code = /\/auth\/link\/(\S+)$/.exec(here.out[0] ?? '')?.[1];
      assert.match(here.out[0] ?? '', /^http:\/\/localhost:8795\/auth\/link\/\S+$/);
      assert.deepEqual(here.err, [`From another machine: http://192.0.2.20:8795/auth/link/${code}`]);
      // `open`, the guides' word for logging in, taken as link from source too (it was "no command"): the link on
      // stdout as link gives it, and a word to open it, since the command opens no browser of its own.
      const opened = await (async () => {
        const out: string[] = [];
        const err: string[] = [];
        const code = await run(['open'], { JUKECORD_URL: server.url, JUKECORD_DATA_DIR: dataDir }, (text, error) =>
          (error ? err : out).push(text),
        );
        return { code, out, err };
      })();
      assert.equal(opened.code, 0, opened.err.join('\n'));
      assert.match(opened.out.join('\n'), /^http:\/\/localhost:8795\/auth\/link\/\S+$/);
      assert.equal(opened.err.at(-1), 'jukecord: open the link above in a browser on this machine to log in');
      // In a cluster's pod: where the localhost of the link opens, and what to do through an Ingress.
      const pod = await link({ KUBERNETES_SERVICE_HOST: '10.96.0.1' });
      assert.match(
        pod.err.at(-1) ?? '',
        /^jukecord: no public address is set \(publicUrl\): this link opens through kubectl port-forward \S+ 8795; through an Ingress, open \/auth\/link\/\S+ at its address$/,
      );
    } finally {
      await server.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('a jukecord of this data folder that listens elsewhere than asked', () => {
  it('is said at once, with where to ask it, where the command waited half a minute and quoted its log', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-elsewhere-'));
    // A jukecord that has run for a while on one port; the command's environment names another.
    const listening = await freePort();
    const asked = await freePort();
    const hold = await holdDataFolder(dataDir, { what: 'jukecord', listen: `127.0.0.1:${listening}` });
    try {
      // What it logged since its start: up, then a track that could not be played (no part of any start).
      fs.mkdirSync(path.join(dataDir, 'logs'));
      const line = (level: string, msg: string) =>
        JSON.stringify({ time: new Date().toISOString(), level, component: 'jukecord', msg, fields: {} });
      fs.writeFileSync(
        path.join(dataDir, 'logs', 'jukecord.log'),
        `${line('info', 'the panel and the API are up')}\n${line('warn', 'skipping a track that could not be got ready')}\n`,
      );
      const err: string[] = [];
      const began = Date.now();
      const code = await run(
        ['np'],
        {
          JUKECORD_URL: `http://127.0.0.1:${asked}`,
          JUKECORD_DATA_DIR: dataDir,
          JUKECORD_TOKEN: 'jkc_not-a-real-token',
        },
        (text, error) => {
          if (error) err.push(text);
        },
        20_000,
      );
      assert.equal(code, 3);
      // At once: no wait for a start that is not one.
      assert.ok(Date.now() - began < 10_000);
      assert.deepEqual(err, [
        `jukecord runs here, listening on 127.0.0.1:${listening}, not at http://127.0.0.1:${asked}: give the command JUKECORD_URL=http://127.0.0.1:${listening} (or the same JUKECORD_PORT)`,
      ]);
    } finally {
      hold.release();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('tells where it listens from what its hold says', () => {
    // Another port, on the loopback or on every address (its loopback to ask then).
    assert.deepEqual(listensElsewhere('127.0.0.1:8795', 'http://127.0.0.1:8796'), {
      listen: '127.0.0.1:8795',
      address: 'http://127.0.0.1:8795',
    });
    assert.deepEqual(listensElsewhere('0.0.0.0:8795', 'http://localhost:9000')?.address, 'http://127.0.0.1:8795');
    assert.deepEqual(listensElsewhere('[::1]:8795', 'http://127.0.0.1:8795')?.address, 'http://[::1]:8795');
    // Where asked: every address, the same one, localhost for the loopback, a scheme's own port.
    assert.equal(listensElsewhere('[::]:8795', 'http://127.0.0.1:8795'), null);
    assert.equal(listensElsewhere('127.0.0.1:8795', 'http://localhost:8795'), null);
    assert.equal(listensElsewhere('192.168.1.5:80', 'http://192.168.1.5'), null);
    // Nothing known: no listen said, or a port the system picked.
    assert.equal(listensElsewhere(null, 'http://127.0.0.1:8795'), null);
    assert.equal(listensElsewhere('127.0.0.1:0', 'http://127.0.0.1:8795'), null);
  });
});

describe('a jukecord that is starting here', () => {
  it('is waited for, and the command runs once it answers', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-starting-'));
    // This test's process holds the data folder, as a jukecord does from its start, before its port is open.
    const hold = await holdDataFolder(dataDir, { what: 'jukecord', listen: '127.0.0.1:0' });
    const port = await freePort();
    // The port opens a moment later, answering the command as jukecord would.
    const asked: string[] = [];
    const server = http.createServer((request, response) => {
      asked.push(request.url ?? '');
      response.setHeader('content-type', 'application/json');
      response.end('[]');
    });
    const opening = setTimeout(() => server.listen(port, '127.0.0.1'), 1500);
    try {
      const out: string[] = [];
      const err: string[] = [];
      const code = await run(
        ['servers'],
        {
          JUKECORD_URL: `http://127.0.0.1:${port}`,
          JUKECORD_DATA_DIR: dataDir,
          JUKECORD_TOKEN: 'jkc_not-a-real-token',
        },
        (text, error) => (error ? err : out).push(text),
        20_000,
      );
      assert.equal(code, 0, err.join('\n'));
      assert.deepEqual(out, ['No servers']);
      // Said once, however many tries it took.
      assert.deepEqual(err, [`jukecord is starting (pid ${process.pid}); waiting for it to answer`]);
      assert.deepEqual(asked, ['/api/v1/guilds']);
    } finally {
      clearTimeout(opening);
      server.close();
      hold.release();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('is waited for when its start has not taken its data folder yet, the instant it was started', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-starting-'));
    const port = await freePort();
    // A start a moment old: its Node still loading, its data folder not held yet. It holds it 300 ms later, and its
    // port opens a second after that.
    let hold: { release(): void } | null = null;
    const holding = setTimeout(() => {
      void holdDataFolder(dataDir, { what: 'jukecord', listen: '127.0.0.1:0' }).then((held) => {
        hold = held;
      });
    }, 300);
    const server = http.createServer((_request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end('[]');
    });
    const opening = setTimeout(() => server.listen(port, '127.0.0.1'), 1300);
    try {
      const out: string[] = [];
      const err: string[] = [];
      const code = await run(
        ['servers'],
        {
          JUKECORD_URL: `http://127.0.0.1:${port}`,
          JUKECORD_DATA_DIR: dataDir,
          JUKECORD_TOKEN: 'jkc_not-a-real-token',
        },
        (text, error) => (error ? err : out).push(text),
        20_000,
      );
      // It said at once that jukecord was not running here (and how to start it, which was under way).
      assert.equal(code, 0, err.join('\n'));
      assert.deepEqual(out, ['No servers']);
      assert.deepEqual(err, [`jukecord is starting (pid ${process.pid}); waiting for it to answer`]);
    } finally {
      clearTimeout(holding);
      clearTimeout(opening);
      server.close();
      (hold as { release(): void } | null)?.release();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('is sent the host token its first start makes meanwhile, when the command was given none', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-starting-'));
    // A first start: its data folder held, no host token in it yet (made once the database is open), its port closed.
    const hold = await holdDataFolder(dataDir, { what: 'jukecord', listen: '127.0.0.1:0' });
    const port = await freePort();
    // The host token made 800 ms later, and the port opened 500 ms after that, answering that token alone.
    const token = 'jkc_made-by-this-first-start';
    const making = setTimeout(() => fs.writeFileSync(path.join(dataDir, 'host-token'), `${token}\n`), 800);
    const sent: (string | undefined)[] = [];
    const server = http.createServer((request, response) => {
      sent.push(request.headers.authorization);
      response.setHeader('content-type', 'application/json');
      if (request.headers.authorization === `Bearer ${token}`) {
        response.end('[]');
        return;
      }
      response.statusCode = 401;
      response.end(JSON.stringify({ error: { code: 'unauthorized', message: 'a login is needed' } }));
    });
    const opening = setTimeout(() => server.listen(port, '127.0.0.1'), 1300);
    try {
      const out: string[] = [];
      const err: string[] = [];
      // No token given: the command looks in the data folder for the host token.
      const code = await run(
        ['servers'],
        { JUKECORD_URL: `http://127.0.0.1:${port}`, JUKECORD_DATA_DIR: dataDir },
        (text, error) => (error ? err : out).push(text),
        20_000,
      );
      // It was sent with none (read once, before the start made it), refused, and told the folder held none.
      assert.equal(code, 0, err.join('\n'));
      assert.deepEqual(out, ['No servers']);
      assert.deepEqual(err, [`jukecord is starting (pid ${process.pid}); waiting for it to answer`]);
      assert.deepEqual(sent, [`Bearer ${token}`]);
    } finally {
      clearTimeout(making);
      clearTimeout(opening);
      server.close();
      hold.release();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('is sent what the standard input gave, read once however many tries it took', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-starting-'));
    // Held by this test's process, as a jukecord holds it from its start, before its port is open.
    const hold = await holdDataFolder(dataDir, { what: 'jukecord', listen: '127.0.0.1:0' });
    const port = await freePort();
    // What jukecord is sent once its port opens, a moment later: each request's method, path and body.
    const sent: string[] = [];
    const server = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => {
        body += String(chunk);
      });
      request.on('end', () => {
        sent.push(`${request.method} ${request.url} ${body}`);
        response.setHeader('content-type', 'application/json');
        response.end('{}');
      });
    });
    const opening = setTimeout(() => server.listen(port, '127.0.0.1'), 1500);
    try {
      // The command as its own process, as a setup script runs it right after starting jukecord (printf %s "$VALUE" |
      // jukecord settings set ... -): the standard input is a pipe that ends after the value.
      const cli = fileURLToPath(new URL('../../src/cli/main.ts', import.meta.url));
      const child = spawn(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', cli, 'settings', 'set', 'log-level', '-', '--json'],
        {
          env: {
            PATH: process.env.PATH ?? '',
            HOME: os.tmpdir(),
            JUKECORD_URL: `http://127.0.0.1:${port}`,
            JUKECORD_DATA_DIR: dataDir,
            JUKECORD_TOKEN: 'jkc_not-a-real-token',
          },
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
      child.stdin.end('warn\n');
      let err = '';
      child.stderr.on('data', (chunk) => {
        err += String(chunk);
      });
      const code = await new Promise<number | null>((resolve) => child.once('exit', resolve));
      assert.equal(code, 0, err);
      // The value the first try read, sent by the try that reached jukecord (a second read found the input empty).
      assert.deepEqual(sent, ['PATCH /api/v1/settings {"values":{"JUKECORD_LOG_LEVEL":"warn"}}']);
    } finally {
      clearTimeout(opening);
      server.close();
      hold.release();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('quotes no warning its log has after it said it was up: that is no part of its start', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-starting-'));
    const hold = await holdDataFolder(dataDir, { what: 'jukecord', listen: '127.0.0.1:0' });
    try {
      fs.mkdirSync(path.join(dataDir, 'logs'));
      // This run's lines: up, then a track that could not be played.
      const line = (level: string, msg: string) =>
        JSON.stringify({ time: new Date().toISOString(), level, component: 'player', msg, fields: { reason: 'x' } });
      fs.writeFileSync(
        path.join(dataDir, 'logs', 'jukecord.log'),
        `${line('info', 'the panel and the API are up')}\n${line('warn', 'skipping a track that could not be got ready')}\n`,
      );
      const port = await freePort();
      const err: string[] = [];
      const code = await run(
        ['servers'],
        {
          JUKECORD_URL: `http://127.0.0.1:${port}`,
          JUKECORD_DATA_DIR: dataDir,
          JUKECORD_TOKEN: 'jkc_not-a-real-token',
        },
        (text, error) => {
          if (error) err.push(text);
        },
        1500,
      );
      assert.equal(code, 3);
      assert.equal(
        err.at(-1),
        `jukecord is still starting and does not answer at http://127.0.0.1:${port} yet; try again in a moment (its log: ${path.join(dataDir, 'logs', 'jukecord.log')})`,
      );
    } finally {
      hold.release();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('is said to be starting, with what its log said last, when it does not answer within the wait', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-starting-'));
    const hold = await holdDataFolder(dataDir, { what: 'jukecord', listen: '127.0.0.1:0' });
    try {
      // What a jukecord waiting for its database writes in its log, after an earlier run's lines: up, then a warning
      // of its playing, neither of which is this start's (an earlier run's warning was quoted as why it was starting).
      fs.mkdirSync(path.join(dataDir, 'logs'));
      const record = {
        time: new Date().toISOString(),
        level: 'warn',
        component: 'database',
        msg: 'the database does not answer yet; trying again',
        fields: { reason: 'db.example.internal:5432 did not answer in time (a firewall, or the wrong address)' },
      };
      const earlier = (level: string, msg: string) =>
        JSON.stringify({ time: '2020-01-01T00:00:00.000Z', level, component: 'player', msg, fields: {} });
      fs.writeFileSync(
        path.join(dataDir, 'logs', 'jukecord.log'),
        `${earlier('info', 'the panel and the API are up')}\n${earlier('warn', 'skipping a track that could not be got ready')}\n${JSON.stringify(record)}\n`,
      );
      const port = await freePort();
      const err: string[] = [];
      const code = await run(
        ['servers'],
        {
          JUKECORD_URL: `http://127.0.0.1:${port}`,
          JUKECORD_DATA_DIR: dataDir,
          JUKECORD_TOKEN: 'jkc_not-a-real-token',
        },
        (text, error) => {
          if (error) err.push(text);
        },
        1500,
      );
      assert.equal(code, 3);
      assert.equal(
        err.at(-1),
        `jukecord is still starting and does not answer at http://127.0.0.1:${port} yet: the database does not answer yet; trying again (db.example.internal:5432 did not answer in time (a firewall, or the wrong address)); try again in a moment (its log: ${path.join(dataDir, 'logs', 'jukecord.log')})`,
      );
    } finally {
      hold.release();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
    // Nothing holds the folder: nothing is starting there, and nothing is waited for (it is said not to run here, with
    // how to start it: see the next describe).
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-starting-'));
    try {
      const err: string[] = [];
      const code = await run(
        ['servers'],
        { JUKECORD_URL: `http://127.0.0.1:${await freePort()}`, JUKECORD_DATA_DIR: empty, JUKECORD_TOKEN: 'jkc_x' },
        (text, error) => {
          if (error) err.push(text);
        },
        20_000,
      );
      assert.equal(code, 3);
      assert.match(
        err.join('\n'),
        /^jukecord is not running here \(nothing answers at http:\/\/127\.0\.0\.1:\d+: .*ECONNREFUSED/,
      );
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe('a jukecord that is not running here', () => {
  it('is said not to run, with how the host starts it where the command runs', async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-stopped-'));
    // Each way jukecord runs, and what its host types to start it: none in a pod, which the cluster starts.
    const ways: [string | undefined, string | null][] = [
      ['launcher', process.platform === 'win32' ? '.\\jukecord start' : './jukecord start'],
      ['docker', './jukecord up'],
      // A checkout: these tests run in its folder, where npm's script starts it.
      [undefined, 'npm start'],
      ['kubernetes', null],
    ];
    try {
      for (const [supervisor, start] of ways) {
        const port = await freePort();
        const err: string[] = [];
        const code = await run(
          ['servers'],
          {
            JUKECORD_URL: `http://127.0.0.1:${port}`,
            JUKECORD_DATA_DIR: empty,
            JUKECORD_TOKEN: 'jkc_not-a-real-token',
            ...(supervisor ? { JUKECORD_SUPERVISOR: supervisor } : {}),
          },
          (text, error) => {
            if (error) err.push(text);
          },
          20_000,
        );
        assert.equal(code, 3, supervisor);
        // Nothing holds its data folder: no jukecord of this machine is starting, so none runs. It said only "not
        // answering", before the first start too, with no word of how to start it.
        assert.match(
          err.join('\n'),
          start === null
            ? new RegExp(`^jukecord is not answering at http://127\\.0\\.0\\.1:${port} \\(.*ECONNREFUSED.*\\)$`)
            : new RegExp(
                `^jukecord is not running here \\(nothing answers at http://127\\.0\\.0\\.1:${port}: .*ECONNREFUSED.*\\); start it with ${start.replace(/[.\\]/g, '\\$&')}$`,
              ),
          supervisor,
        );
      }
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe('the jukecord command as its host types it', () => {
  // A command line run as the release's launcher runs it (JUKECORD_SUPERVISOR=launcher): its usage lines and hints
  // name ./jukecord, which the host types there, where they named a bare jukecord.
  async function typed(line: string): Promise<{ code: number; out: string }> {
    const out: string[] = [];
    const code = await run(
      line.split(' ').filter(Boolean),
      { JUKECORD_SUPERVISOR: 'launcher', JUKECORD_DATA_DIR: os.tmpdir(), JUKECORD_URL: 'http://127.0.0.1:9' },
      (text) => out.push(text),
    );
    return { code, out: out.join('\n') };
  }
  const word = process.platform === 'win32' ? '.\\jukecord' : './jukecord';

  it('names the command in its usage lines and in its hints', async () => {
    assert.equal((await typed('help add')).out.split('\n')[0], `Usage: ${word} add <address or words> [--next]`);
    assert.match(
      (await typed('help playlist')).out,
      new RegExp(`^Usage: ${word.replace(/[.\\]/g, '\\$&')} playlist <`),
    );
    const help = (await typed('help')).out;
    assert.ok(help.includes(`Usage: ${word} [--url URL] [--token TOKEN] [--guild ID] [--json] <command>`), help);
    assert.ok(help.includes(`${word} help db says more`), help);
    const after = await typed('stop after');
    assert.equal(after.code, 2);
    assert.ok(after.out.includes(`(to stop when this track ends: ${word} stop-after)`), after.out);
    assert.ok(after.out.endsWith(`Usage: ${word} stop`), after.out);
    assert.ok((await typed('skip 3')).out.includes(`(to play number 3 now: ${word} jump 3)`));
    assert.ok(
      (await typed('settings x')).out.includes(
        `(${word} settings shows the server’s; the host’s are ${word} settings list`,
      ),
    );
    assert.equal((await typed('db')).out.split('\n')[0], `Usage: ${word} db <status|copy> ...`);
    assert.equal((await typed('help restore')).out.split('\n')[0], `Usage: ${word} restore <file>`);
    assert.equal((await typed('restore')).out, `jukecord restore: which backup? ${word} restore <file>`);
  });

  it("names the command in jukecord's own hint, where a change of the database's address is refused", async () => {
    // jukecord's refusal names the move as the API's words do, with a bare jukecord ("jukecord settings
    // move-database <address>"), which the host does not type here.
    const server = await testServer({ listen: true, hostSettings: {} });
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-move-'));
    try {
      fs.writeFileSync(path.join(dataDir, 'host-token'), `${HOST_TOKEN}\n`);
      const err: string[] = [];
      const code = await run(
        ['settings', 'set', 'database-url', 'sqlite:elsewhere.db'],
        { JUKECORD_SUPERVISOR: 'launcher', JUKECORD_DATA_DIR: dataDir, JUKECORD_URL: server.url },
        (text, error) => {
          if (error) err.push(text);
        },
      );
      assert.equal(code, 1);
      assert.deepEqual(err, [
        `jukecord: JUKECORD_DATABASE_URL changes by moving the database, which copies its rows there first: ${word} settings move-database <address>, or POST /api/v1/settings/database-move`,
      ]);
    } finally {
      await server.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('refuses a database move where nothing would start jukecord again, before a row is copied, naming the copy', async () => {
    // jukecord run by hand in a terminal: nothing starts it again after the move's switch, which is a restart.
    const server = await testServer({ listen: true, hostSettings: { supervisor: 'none' } });
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-alone-'));
    try {
      fs.writeFileSync(path.join(dataDir, 'host-token'), `${HOST_TOKEN}\n`);
      const err: string[] = [];
      const code = await run(
        ['settings', 'move-database', 'sqlite:moved.db'],
        { JUKECORD_SUPERVISOR: 'launcher', JUKECORD_DATA_DIR: dataDir, JUKECORD_URL: server.url },
        (text, error) => {
          if (error) err.push(text);
        },
      );
      assert.equal(code, 1);
      assert.deepEqual(err, [
        `jukecord: a database move ends in a restart, and nothing would start jukecord again here (it runs without a supervisor, as in a terminal): stop it and copy with ${word} db copy`,
      ]);
    } finally {
      await server.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('a reset of several settings', () => {
  it('puts back the ones it may, says the one it left out with the command that changes it, and fails', async () => {
    const server = await testServer({ listen: true, hostSettings: {} });
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-reset-'));
    const env = { JUKECORD_SUPERVISOR: 'launcher', JUKECORD_DATA_DIR: dataDir, JUKECORD_URL: server.url };
    const word = commandWord(env);
    try {
      fs.writeFileSync(path.join(dataDir, 'host-token'), `${HOST_TOKEN}\n`);
      const quiet = () => {};
      assert.equal(await run(['settings', 'set', 'log-level', 'warn'], env, quiet), 0);
      const out: string[] = [];
      const err: string[] = [];
      const code = await run(['settings', 'reset', 'database-url', 'log-level'], env, (text, error) =>
        (error ? err : out).push(text),
      );
      // The level put back, the database's address said as left out (it failed them all), and a refusal's exit code.
      assert.equal(code, 1);
      assert.match(out.join('\n'), /^JUKECORD_LOG_LEVEL: /);
      assert.deepEqual(err, [
        `jukecord: not reset: JUKECORD_DATABASE_URL changes by moving the database, which copies its rows there first: ${word} settings move-database <address>, or POST /api/v1/settings/database-move`,
      ]);
    } finally {
      await server.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('the jukecord command without a Discord bot', () => {
  it("says jukecord's own refusals once, without its name twice", async () => {
    const server = await testServer({ listen: true, browserOnly: true });
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-cli-'));
    try {
      fs.writeFileSync(path.join(dataDir, 'host-token'), `${HOST_TOKEN}\n`);
      const out: string[] = [];
      const code = await run(['join'], { JUKECORD_URL: server.url, JUKECORD_DATA_DIR: dataDir }, (text) =>
        out.push(text),
      );
      assert.equal(code, 1);
      assert.deepEqual(out, ['jukecord runs without a Discord bot here, so it cannot join voice']);
    } finally {
      await server.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

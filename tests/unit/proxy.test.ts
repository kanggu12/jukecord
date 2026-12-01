/**
 * The proxy the environment names (src/media/proxy.ts), read as curl reads it, and jukecord's requests through it: the
 * address guard's tunnels and plain requests for yt-dlp, the covers, the links: each still checked first (an address
 * on a private network refused before the proxy hears of it), a name this machine cannot look up asked of the proxy,
 * a host NO_PROXY names reached directly, and a proxy's refusal said as one; a proxy that does not answer said by a
 * lookup its time limit ends, and by doctor.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { runDoctor } from '../../src/app/doctor.ts';
import { loadConfig } from '../../src/config.ts';
import { plainReason } from '../../src/core/reasons.ts';
import { createLogger } from '../../src/log.ts';
import { NoAnswerError } from '../../src/media/address.ts';
import type { MediaCache } from '../../src/media/cache.ts';
import { fetchPicture } from '../../src/media/covers.ts';
import { type EgressGuard, startEgressGuard } from '../../src/media/egress.ts';
import { publicFetch } from '../../src/media/fetch.ts';
import type { Ffmpeg } from '../../src/media/ffmpeg.ts';
import { proxyRules } from '../../src/media/proxy.ts';
import { YtDlp } from '../../src/media/ytdlp.ts';
import { memoryStore } from '../support/store.ts';

// A PNG's first bytes, which the covers take for a picture.
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

describe('the proxy the environment names', () => {
  it('reads HTTPS_PROXY for https and HTTP_PROXY for http, lowercase first, and ALL_PROXY when its own is not set', () => {
    const rules = proxyRules({
      HTTPS_PROXY: 'http://upper.example:3128',
      https_proxy: 'squid.example:3128',
      HTTP_PROXY: 'http://plain.example:8080',
    });
    // No scheme is http://, as curl takes it.
    assert.equal(rules.forTarget('https:', 'music.example.com', 443)?.url.href, 'http://squid.example:3128/');
    assert.equal(rules.forTarget('http:', 'music.example.com', 80)?.url.href, 'http://plain.example:8080/');
    const all = proxyRules({ ALL_PROXY: 'http://all.example:3128' });
    assert.equal(all.forTarget('https:', 'music.example.com', 443)?.url.host, 'all.example:3128');
    assert.equal(proxyRules({}).forTarget('https:', 'music.example.com', 443), null);
    // Empty counts as unset, as jukecord's own settings.
    assert.equal(proxyRules({ HTTPS_PROXY: '' }).described, null);
  });

  it('keeps the user and password out of the address, in a header of their own', () => {
    const rules = proxyRules({ HTTPS_PROXY: 'http://mina:pa%40ss@squid.example:3128' });
    const proxy = rules.forTarget('https:', 'music.example.com', 443);
    assert.equal(proxy?.url.href, 'http://squid.example:3128/');
    assert.equal(proxy?.authorization, `Basic ${Buffer.from('mina:pa@ss').toString('base64')}`);
    assert.doesNotMatch(rules.described ?? '', /mina|pa@ss|pa%40ss/);
  });

  it('says a SOCKS proxy is not one it speaks, and connects directly', () => {
    const rules = proxyRules({ HTTPS_PROXY: 'socks5://socks.example:1080' });
    assert.equal(rules.forTarget('https:', 'music.example.com', 443), null);
    assert.match(rules.problems[0] ?? '', /^HTTPS_PROXY names a SOCKS5 proxy, which jukecord does not speak/);
  });

  it('reaches what NO_PROXY names directly: names and the names under them, addresses, ranges, ports, and "*"', () => {
    const rules = proxyRules({
      HTTPS_PROXY: 'http://squid.example:3128',
      NO_PROXY: 'localhost, .internal.example,lan.example ,10.0.0.0/8,192.0.2.7,[2001:db8::]/32,music.example.com:8443',
    });
    const direct = (host: string, port = 443) => rules.forTarget('https:', host, port) === null;
    assert.equal(direct('localhost'), true);
    assert.equal(direct('db.internal.example'), true);
    assert.equal(direct('internal.example'), true);
    assert.equal(direct('nas.lan.example'), true);
    assert.equal(direct('notlan.example'), false);
    assert.equal(direct('10.20.30.40'), true);
    assert.equal(direct('11.0.0.1'), false);
    assert.equal(direct('192.0.2.7'), true);
    assert.equal(direct('2001:db8::5'), true);
    assert.equal(direct('2001:db9::5'), false);
    assert.equal(direct('music.example.com', 8443), true);
    assert.equal(direct('music.example.com', 443), false);
    assert.equal(direct('www.youtube.com'), false);
    assert.equal(
      proxyRules({ HTTPS_PROXY: 'http://squid.example:3128', no_proxy: '*' }).forTarget('https:', 'a.b', 443),
      null,
    );
  });
});

describe('jukecord’s requests through the proxy', () => {
  // The proxy of the test's network: it records what it is asked, answers plain requests itself (as the internet's
  // sites would), and tunnels every CONNECT to the echo server below, whatever host it names; one host it refuses.
  const asked: string[] = [];
  let proxy: http.Server;
  let echo: net.Server;
  let guard: EgressGuard;
  let proxyUrl = '';
  let guardPort = 0;

  before(async () => {
    echo = net.createServer((socket) => socket.pipe(socket));
    await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
    const echoPort = (echo.address() as net.AddressInfo).port;
    proxy = http.createServer((request, response) => {
      asked.push(`${request.method} ${request.url} auth=${request.headers['proxy-authorization'] ?? '-'}`);
      // A site it lets nobody reach without a login of the proxy's own (407), as a proxy that wants one answers.
      if (request.url?.startsWith('http://login.test/')) {
        response.writeHead(407, 'Proxy Authentication Required').end();
        return;
      }
      // A picture for a cover's address, a page for anything else.
      if (request.url?.endsWith('.png')) {
        response.writeHead(200, { 'content-type': 'image/png' });
        response.end(PNG);
        return;
      }
      response.end(`from the proxy: ${request.url} host=${request.headers.host}`);
    });
    proxy.on('connect', (request: http.IncomingMessage, socket: net.Socket) => {
      asked.push(`CONNECT ${request.url}`);
      if (request.url?.startsWith('refused.test:')) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      const far = net.connect(echoPort, '127.0.0.1', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        far.pipe(socket);
        socket.pipe(far);
      });
      far.on('error', () => socket.destroy());
      socket.on('error', () => far.destroy());
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    proxyUrl = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`;
    guard = await startEgressGuard({
      log: createLogger({ level: 'error', sinks: [] }),
      // "public.test" is on the internet; "inside.test" on a private network; "unknown.test" this machine's name
      // servers do not answer for (only the proxy reaches the internet's).
      lookup: async (host) => {
        if (host === 'inside.test') return ['10.0.0.1'];
        if (host === 'unknown.test') throw new NoAnswerError('no name server answered for unknown.test');
        return ['203.0.113.10'];
      },
      allowed: (address) => address === '203.0.113.10',
      proxy: proxyRules({ HTTPS_PROXY: proxyUrl, HTTP_PROXY: proxyUrl, NO_PROXY: 'direct.test' }),
    });
    guardPort = Number(new URL(guard.url).port);
  });

  after(async () => {
    await guard.close();
    proxy.close();
    echo.close();
  });

  // A CONNECT through the guard, as yt-dlp sends one: the status line the guard answers, and the tunnel's echo.
  const connect = (authority: string) =>
    new Promise<{ status: string; echoed: string }>((resolve) => {
      const socket = net.connect(guardPort, '127.0.0.1', () => {
        socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
      });
      let text = '';
      socket.on('data', (chunk: Buffer) => {
        text += chunk.toString('latin1');
        const end = text.indexOf('\r\n\r\n');
        if (end < 0) return;
        const status = text.slice(0, text.indexOf('\r\n'));
        if (!status.includes(' 200 ')) {
          socket.destroy();
          resolve({ status, echoed: '' });
          return;
        }
        // The tunnel: what goes in comes back from the echo at its far end.
        if (text.length === end + 4) socket.write('hello through the tunnel');
        if (text.endsWith('hello through the tunnel')) {
          socket.destroy();
          resolve({ status, echoed: text.slice(end + 4) });
        }
      });
      socket.on('error', () => resolve({ status: 'error', echoed: '' }));
    });

  it('tunnels yt-dlp’s connection through the proxy by name, after checking where it leads', async () => {
    asked.length = 0;
    const through = await connect('public.test:443');
    assert.deepEqual(through, {
      status: 'HTTP/1.1 200 Connection Established',
      echoed: 'hello through the tunnel',
    });
    assert.deepEqual(asked, ['CONNECT public.test:443']);
    // A name this machine's name servers do not answer for: asked of the proxy, which looks it up.
    asked.length = 0;
    assert.equal((await connect('unknown.test:443')).echoed, 'hello through the tunnel');
    assert.deepEqual(asked, ['CONNECT unknown.test:443']);
  });

  it('refuses an address on a private network before the proxy hears of it', async () => {
    asked.length = 0;
    for (const authority of ['inside.test:443', '10.1.2.3:443', '[::1]:443']) {
      assert.equal(
        (await connect(authority)).status,
        'HTTP/1.1 403 jukecord does not fetch from private networks',
        authority,
      );
    }
    assert.deepEqual(asked, []);
  });

  it('says a proxy’s refusal as jukecord not reaching the internet, with the proxy’s words', async () => {
    const refused = await connect('refused.test:443');
    assert.equal(
      refused.status,
      `HTTP/1.1 502 jukecord cannot reach the internet: the proxy ${proxyUrl} answered 403 Forbidden for refused.test:443`,
    );
  });

  it('says a proxy’s refusal of a plain request as its own, not as the site’s answer', async () => {
    const answer = await new Promise<{ status: number; words: string }>((resolve, reject) => {
      const request = http.request(
        { host: '127.0.0.1', port: guardPort, path: 'http://login.test/stream', headers: { host: 'login.test' } },
        (response) => {
          response.resume();
          resolve({ status: response.statusCode ?? 0, words: response.statusMessage ?? '' });
        },
      );
      request.on('error', reject);
      request.end();
    });
    // It passed the proxy's 407 on as the site's ("the site refused it"); a site never answers 407.
    assert.deepEqual(answer, {
      status: 502,
      words: `jukecord cannot reach the internet: the proxy ${proxyUrl} answered 407 Proxy Authentication Required for login.test`,
    });
    // As yt-dlp passes it on, it is said by the proxy's own words.
    assert.equal(
      plainReason(`ERROR: [generic] stream: Unable to download webpage: HTTP Error 502: ${answer.words}`),
      `the proxy at ${new URL(proxyUrl).host} answered 407 Proxy Authentication Required`,
    );
  });

  it('sends a plain request through the proxy with its whole address', async () => {
    asked.length = 0;
    const body = await new Promise<string>((resolve, reject) => {
      const request = http.request(
        { host: '127.0.0.1', port: guardPort, path: 'http://public.test/track.ogg', headers: { host: 'public.test' } },
        (response) => {
          let text = '';
          response.on('data', (chunk: Buffer) => {
            text += chunk.toString('utf8');
          });
          response.on('end', () => resolve(text));
        },
      );
      request.on('error', reject);
      request.end();
    });
    assert.equal(body, 'from the proxy: http://public.test/track.ogg host=public.test');
    assert.deepEqual(asked, ['GET http://public.test/track.ogg auth=-']);
  });

  it('fetches jukecord’s own requests through it too: other services’ pages and the covers', async () => {
    const rules = proxyRules({ HTTP_PROXY: proxyUrl.replace('http://', 'http://mina:secret@') });
    const lookup = async (host: string) => (host === 'inside.test' ? ['10.0.0.1'] : ['203.0.113.10']);
    const allowed = (address: string) => address === '203.0.113.10';
    asked.length = 0;
    const get = publicFetch({ lookup, allowed, proxy: rules });
    const page = await get('http://links.test/album/1');
    assert.equal(page.text, 'from the proxy: http://links.test/album/1 host=links.test');
    // The proxy's user and password, in the header the proxy reads.
    assert.deepEqual(asked, [
      `GET http://links.test/album/1 auth=Basic ${Buffer.from('mina:secret').toString('base64')}`,
    ]);
    // An address on a private network: refused before the proxy hears of it.
    asked.length = 0;
    await assert.rejects(get('http://inside.test/page'), /private network/);
    assert.deepEqual(asked, []);
    // A cover, through the same proxy.
    const picture = await fetchPicture('http://covers.test/cover.png', { lookup, allowed, proxy: rules });
    assert.equal(picture.type, 'png');
    assert.match(String(asked.at(-1)), /^GET http:\/\/covers\.test\/cover\.png /);
  });
});

describe('a proxy that does not answer', () => {
  // A proxy at an address that takes connections and never says a word, as one on a network that drops them does: each
  // tunnel through it ends at the guard's time limit for a connection.
  let silent: net.Server;
  let guard: EgressGuard;
  let proxyUrl = '';
  const held = new Set<net.Socket>();
  // A folder of this test's own, for the stand-in of yt-dlp.
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-proxy-away-'));

  before(async () => {
    silent = net.createServer((socket) => {
      held.add(socket);
      socket.on('close', () => held.delete(socket));
    });
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    proxyUrl = `http://127.0.0.1:${(silent.address() as net.AddressInfo).port}`;
    guard = await startEgressGuard({
      log: createLogger({ level: 'error', sinks: [] }),
      // Every name on the internet, none looked up for real.
      lookup: async () => ['203.0.113.10'],
      allowed: () => true,
      proxy: proxyRules({ HTTPS_PROXY: proxyUrl }),
      connectMs: 500,
    });
  });

  after(async () => {
    await guard.close();
    for (const socket of held) socket.destroy();
    silent.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it('is kept by the guard, and said by a lookup its time limit ends meanwhile, where it was "took too long"', {
    skip: process.platform === 'win32',
  }, async () => {
    const began = Date.now();
    // yt-dlp's stand-in: it says its version, and otherwise asks the guard for a tunnel to YouTube again and again
    // (yt-dlp tries again, quietly), as long as it is let run.
    const program = path.join(folder, 'yt-dlp');
    fs.writeFileSync(
      program,
      [
        '#!/usr/bin/env node',
        "const net = require('node:net');",
        "if (process.argv.includes('--version')) { console.log('2026.11.23'); process.exit(0); }",
        "const proxy = new URL(process.argv[process.argv.indexOf('--proxy') + 1]);",
        'const again = () => {',
        '  const socket = net.connect(Number(proxy.port), proxy.hostname, () =>',
        "    socket.write('CONNECT www.youtube.com:443 HTTP/1.1\\r\\nHost: www.youtube.com:443\\r\\n\\r\\n'));",
        '  socket.on("data", () => socket.destroy());',
        '  socket.on("close", () => setTimeout(again, 100));',
        '  socket.on("error", () => {});',
        '};',
        'again();',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    const ytdlp = new YtDlp({
      binary: program,
      jsRuntime: `node:${process.execPath}`,
      timeoutMs: 4_000,
      maxPlaylist: 10,
      proxy: guard.url,
      proxyTrouble: (since) => guard.troubleSince(since),
    });
    const failed = await ytdlp.lookup({ kind: 'search', query: 'some words' }).then(
      () => assert.fail('the lookup did not fail'),
      (error: unknown) => error as Error,
    );
    // The proxy named, and that it did not answer, where the time limit said only that it took too long.
    assert.match(failed.message, / took longer than 4 s, while the proxy http:\/\/127\.0\.0\.1:\d+ did not answer/);
    assert.equal(plainReason(failed.message), `the proxy at ${new URL(proxyUrl).host} did not answer`);
    // What the guard keeps: the proxy's words since the lookup began, none for a time after them.
    assert.match(guard.troubleSince(began) ?? '', /^the proxy http:\/\/127\.0\.0\.1:\d+ did not answer \(/);
    assert.equal(guard.troubleSince(Date.now() + 60_000), null);
  });

  it('fails doctor, asked with a short limit, where doctor found nothing wrong', async () => {
    const report = await runDoctor({
      config: loadConfig({ JUKECORD_DATA_DIR: folder }, folder),
      store: await memoryStore(),
      cache: { count: () => 0, size: () => 0 } as unknown as MediaCache,
      ytdlp: { version: async () => '2026.11.23' } as YtDlp,
      ffmpeg: { about: async () => ({ version: 'ffmpeg version 7.1.2', opus: true, mp3: true }) } as Ffmpeg,
      discordReady: () => false,
      directory: () => null,
      discordLogin: false,
      latestYtDlp: async () => null,
      proxies: proxyRules({ HTTPS_PROXY: proxyUrl }),
      proxyMs: 500,
    });
    const check = report.checks.find((each) => each.name === 'proxy');
    assert.equal(check?.status, 'fail');
    assert.match(
      check?.detail ?? '',
      new RegExp(
        `^the proxy ${proxyUrl.replaceAll('.', '\\.')} did not answer \\(.+\\); every fetch of yt-dlp goes through it: check HTTPS_PROXY$`,
      ),
    );
    assert.equal(report.ok, false);
    // No proxy named for https: no such check.
    const direct = await runDoctor({
      config: loadConfig({ JUKECORD_DATA_DIR: folder }, folder),
      store: await memoryStore(),
      cache: { count: () => 0, size: () => 0 } as unknown as MediaCache,
      ytdlp: { version: async () => '2026.11.23' } as YtDlp,
      ffmpeg: { about: async () => ({ version: 'ffmpeg version 7.1.2', opus: true, mp3: true }) } as Ffmpeg,
      discordReady: () => false,
      directory: () => null,
      discordLogin: false,
      latestYtDlp: async () => null,
    });
    assert.equal(
      direct.checks.some((each) => each.name === 'proxy'),
      false,
    );
  });
});

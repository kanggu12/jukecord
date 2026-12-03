import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLogger } from '../../src/log.ts';
import {
  AddressError,
  isPrivateAddress,
  NoAnswerError,
  publicAddressesOnly,
  resolveAll,
} from '../../src/media/address.ts';
import { BusyError } from '../../src/media/busy.ts';
import { proxyRules } from '../../src/media/proxy.ts';
import { Resolver } from '../../src/media/resolver.ts';
import type { YtDlp } from '../../src/media/ytdlp.ts';
import { memoryStore } from '../support/store.ts';

describe('isPrivateAddress', () => {
  it('knows the private, loopback, link-local and shared ranges of both families', () => {
    for (const address of [
      '10.1.2.3',
      '127.0.0.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      '::',
      'fd12::1',
      'fe80::1',
      '::ffff:10.0.0.1',
      // The same, as a URL writes it, and 127.0.0.1 likewise: these reached this machine before.
      '::ffff:a00:1',
      '::ffff:7f00:1',
      '::127.0.0.1',
      '64:ff9b::a00:1',
      '64:ff9b:1::c0a8:1',
      '2002:a00:1::',
      'ff02::1',
      'fec0::1',
      'fe80::1%eth0',
      'not-an-ip',
    ]) {
      assert.equal(isPrivateAddress(address), true, address);
    }
    for (const address of [
      '8.8.8.8',
      '172.32.0.1',
      '142.250.1.1',
      '2606:4700::1111',
      '::ffff:8.8.8.8',
      '::ffff:808:808',
      '64:ff9b::808:808',
      '2002:808:808::1',
      '2a00:1450:4001::200e',
    ]) {
      assert.equal(isPrivateAddress(address), false, address);
    }
  });
});

describe('publicAddressesOnly', () => {
  it('refuses names that point inside and addresses that are not web pages, and remembers answers for ten minutes', async () => {
    let asked = 0;
    let now = 0;
    const answers: Record<string, string[]> = {
      'router.example': ['192.168.0.1'],
      'site.example': ['93.184.216.34'],
      'split.example': ['93.184.216.34', '10.0.0.5'],
    };
    const check = publicAddressesOnly(
      async (host) => {
        asked += 1;
        const found = answers[host];
        if (!found) throw new Error('ENOTFOUND');
        return found;
      },
      () => now,
    );
    await check(new URL('https://site.example/watch'));
    await assert.rejects(check(new URL('http://router.example/')), AddressError);
    // One private answer among public ones is enough to refuse.
    await assert.rejects(check(new URL('http://split.example/')), AddressError);
    await assert.rejects(check(new URL('http://127.0.0.1:8795/api/v1/me')), /private network/);
    await assert.rejects(check(new URL('http://[::1]/')), AddressError);
    // A URL writes [::ffff:127.0.0.1] as [::ffff:7f00:1]; it is this machine all the same.
    await assert.rejects(check(new URL('http://[::ffff:127.0.0.1]:8795/')), AddressError);
    await assert.rejects(check(new URL('file:///etc/passwd')), /http and https/);
    // A name that does not resolve is let through (yt-dlp says why it cannot reach it).
    await check(new URL('https://nowhere.example/'));
    const before = asked;
    await check(new URL('https://site.example/other'));
    assert.equal(asked, before, 'the answer was not remembered');
    now += 600_001;
    await check(new URL('https://site.example/other'));
    assert.equal(asked, before + 1);
  });

  it('says at once that no name server answers, where a name that does not resolve is let through', async () => {
    const check = publicAddressesOnly(async (host) => {
      throw new NoAnswerError(`no name server answered for ${host}`);
    });
    // Nothing can be fetched then: said, not let through to fail later (an import asked again for every entry).
    await assert.rejects(check(new URL('https://site.example/a')), NoAnswerError);
  });

  it('lets an address that goes through a proxy through when no name server here answers: the proxy looks it up', async () => {
    const proxies = proxyRules({ HTTPS_PROXY: 'http://proxy.example.internal:3128', NO_PROXY: 'direct.example' });
    let asked: string[] = ['93.184.216.34'];
    const check = publicAddressesOnly(
      async (host) => {
        if (host === 'inside.example') return asked;
        throw new NoAnswerError(`no name server answered for ${host}`);
      },
      Date.now,
      proxies,
    );
    // An office whose own name servers know nothing outside it: every address added was refused as no internet.
    await check(new URL('https://site.example/a'));
    // Not through the proxy (an exception of it, a scheme it is not for): nothing can be fetched, said as before.
    await assert.rejects(check(new URL('https://direct.example/a')), NoAnswerError);
    await assert.rejects(check(new URL('http://site.example/a')), NoAnswerError);
    // A name the name servers here place on a private network is refused all the same.
    asked = ['10.0.0.7'];
    await assert.rejects(check(new URL('https://inside.example/a')), AddressError);
  });
});

describe('Resolver limits', () => {
  it('refuses an address on a private network before yt-dlp runs, and a fifth lookup while four run', async () => {
    const store = await memoryStore();
    const waiting: (() => void)[] = [];
    let runs = 0;
    const ytdlp = {
      lookup: () =>
        new Promise((resolve) => {
          runs += 1;
          waiting.push(() => resolve([]));
        }),
    } as unknown as YtDlp;
    const resolver = new Resolver({
      ytdlp,
      tracks: store.tracks,
      log: createLogger({ level: 'error', sinks: [] }),
      checkAddress: async (url) => {
        if (url.hostname === 'router.example') throw new AddressError('router.example is on a private network');
      },
    });
    await assert.rejects(resolver.resolve('http://router.example/x'), AddressError);
    assert.equal(runs, 0);
    const four = [1, 2, 3, 4].map((n) => resolver.resolve(`song ${n}`));
    await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(resolver.resolve('song 5'), BusyError);
    for (const release of waiting) release();
    await Promise.all(four);
    // Room again once they are done.
    const fifth = resolver.resolve('song 5');
    await new Promise((resolve) => setImmediate(resolve));
    waiting.at(-1)?.();
    await fifth;
  });

  it('keeps a playlist’s entries whose site no name server answers for just now, and leaves out the private ones', async () => {
    const store = await memoryStore();
    const entry = (host: string) => ({
      source: `https://${host}/a`,
      url: `https://${host}/a`,
      title: host,
      uploader: null,
      durationMs: 1000,
      thumbnail: null,
    });
    const resolver = new Resolver({
      ytdlp: {
        lookup: async () => [entry('site.example'), entry('slow.example'), entry('router.example')],
      } as unknown as YtDlp,
      tracks: store.tracks,
      log: createLogger({ level: 'error', sinks: [] }),
      checkAddress: async (url) => {
        if (url.hostname === 'router.example') throw new AddressError('router.example is on a private network');
        if (url.hostname === 'slow.example') throw new NoAnswerError('no name server answered for slow.example');
      },
    });
    // The list itself came, so the network is there: an entry was left out as "on a private network" for a question
    // that got no answer.
    assert.deepEqual(
      (await resolver.resolve('https://list.example/playlist')).map((track) => track.title),
      ['site.example', 'slow.example'],
    );
  });

  it('lets one person have two lookups running, not all four', async () => {
    const store = await memoryStore();
    const waiting: (() => void)[] = [];
    const ytdlp = {
      lookup: () => new Promise((resolve) => waiting.push(() => resolve([]))),
    } as unknown as YtDlp;
    const resolver = new Resolver({ ytdlp, tracks: store.tracks, log: createLogger({ level: 'error', sinks: [] }) });
    const two = [resolver.resolve('a', undefined, 'alice'), resolver.resolve('b', undefined, 'alice')];
    await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(resolver.resolve('c', undefined, 'alice'), BusyError);
    // Someone else, and the host, still get in.
    const other = resolver.resolve('d', undefined, 'bob');
    const host = resolver.resolve('e');
    await new Promise((resolve) => setImmediate(resolve));
    for (const release of waiting) release();
    await Promise.all([...two, other, host]);
    // Alice's turn again once hers are done.
    const again = resolver.resolve('f', undefined, 'alice');
    await new Promise((resolve) => setImmediate(resolve));
    waiting.at(-1)?.();
    await again;
  });

  it('lets one server have three lookups running, so another server still gets one', async () => {
    const store = await memoryStore();
    const waiting: (() => void)[] = [];
    const ytdlp = {
      lookup: () => new Promise((resolve) => waiting.push(() => resolve([]))),
    } as unknown as YtDlp;
    const resolver = new Resolver({ ytdlp, tracks: store.tracks, log: createLogger({ level: 'error', sinks: [] }) });
    // Three people of one busy server, each within their own share.
    const busy = [
      resolver.resolve('a', undefined, 'alice', 'server-1'),
      resolver.resolve('b', undefined, 'bob', 'server-1'),
      resolver.resolve('c', undefined, 'carol', 'server-1'),
    ];
    await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(resolver.resolve('d', undefined, 'dave', 'server-1'), BusyError);
    // The fourth place is left for another server.
    const other = resolver.resolve('e', undefined, 'erin', 'server-2');
    await new Promise((resolve) => setImmediate(resolve));
    for (const release of waiting) release();
    await Promise.all([...busy, other]);
    // The busy server's share comes back once its lookups are done.
    const again = resolver.resolve('f', undefined, 'dave', 'server-1');
    await new Promise((resolve) => setImmediate(resolve));
    waiting.at(-1)?.();
    await again;
  });
});

describe('resolveAll', () => {
  // Name servers that answer each question with an error code, or the root's servers with an answer.
  const servers = (codes: { names: string; root: string | null }) => {
    const fail = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));
    return {
      resolve4: () => fail(codes.names),
      resolve6: () => fail(codes.names),
      resolveNs: () => (codes.root ? fail(codes.root) : Promise.resolve(['a.root-servers.net'])),
    } as never;
  };

  it("tells a site's broken DNS (SERVFAIL, the internet reachable) from no network", async () => {
    // A name server answered that it failed for this name, and the root's servers answer: the site's DNS is broken.
    await assert.rejects(
      resolveAll('broken.example', false, servers({ names: 'ESERVFAIL', root: null })),
      (error: unknown) => !(error instanceof NoAnswerError) && /does not resolve/.test(String(error)),
    );
    // A resolver in between that reaches nothing upstream (Docker's, systemd's) answers SERVFAIL for every name, the
    // root's included: no network.
    await assert.rejects(
      resolveAll('site.example', false, servers({ names: 'ESERVFAIL', root: 'ESERVFAIL' })),
      (error: unknown) => error instanceof NoAnswerError,
    );
  });

  it('tells a site whose name servers are silent (a dead domain) from no network', async () => {
    // Nothing answered for this name, and the root's servers answer: the site's own name servers are gone. Taken for no
    // network, one such address in a file refused the whole file's import, every time.
    await assert.rejects(
      resolveAll('dead.example', false, servers({ names: 'ETIMEOUT', root: null })),
      (error: unknown) => !(error instanceof NoAnswerError) && /does not resolve/.test(String(error)),
    );
    // A small resolver that has no list of the root's servers answers all the same.
    await assert.rejects(
      resolveAll('dead.example', false, servers({ names: 'ETIMEOUT', root: 'ENODATA' })),
      (error: unknown) => !(error instanceof NoAnswerError),
    );
    // Nothing answers for the root either: this machine reaches no name server.
    for (const names of ['ETIMEOUT', 'ECONNREFUSED'])
      await assert.rejects(
        resolveAll('site.example', false, servers({ names, root: names })),
        (error: unknown) => error instanceof NoAnswerError,
      );
  });

  it('takes an answer about com for the internet where the root is never answered (WSL2)', async () => {
    const fail = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));
    const wsl = {
      resolve4: () => fail('ETIMEOUT'),
      resolve6: () => fail('ETIMEOUT'),
      resolveNs: (zone: string) => (zone === 'com' ? Promise.resolve(['a.gtld-servers.net']) : fail('ETIMEOUT')),
    } as never;
    await assert.rejects(
      resolveAll('dead.example', false, wsl),
      (error: unknown) => !(error instanceof NoAnswerError) && /does not resolve/.test(String(error)),
    );
  });

  it('asks once a minute for a name that goes through a proxy and gets no answer, and never for the root', async () => {
    const asked: string[] = [];
    const silent = (name: string) => {
      asked.push(name);
      return Promise.reject(Object.assign(new Error('ETIMEOUT'), { code: 'ETIMEOUT' }));
    };
    const inside = {
      resolve4: silent,
      resolve6: silent,
      resolveNs: () => silent('the root'),
    } as never;
    for (let entry = 0; entry < 3; entry += 1)
      await assert.rejects(resolveAll('site.example', true, inside), NoAnswerError);
    // Each of its two questions, once.
    assert.deepEqual(asked, ['site.example', 'site.example']);
    // Another name says nothing of itself by that: it is asked, for it may be a private one.
    await assert.rejects(resolveAll('other.example', true, inside), NoAnswerError);
    assert.deepEqual(asked.slice(2), ['other.example', 'other.example']);
    // An address that goes out directly is looked up as always.
    await assert.rejects(resolveAll('site.example', false, inside), NoAnswerError);
    assert.equal(asked.filter((name) => name === 'site.example').length, 4);
  });

  it("asks for the root's servers once for names that fail together", async () => {
    let asked = 0;
    const silent = () => Promise.reject(Object.assign(new Error('ETIMEOUT'), { code: 'ETIMEOUT' }));
    const offline = {
      resolve4: silent,
      resolve6: silent,
      resolveNs: () => {
        asked += 1;
        return silent();
      },
    } as never;
    const answers = await Promise.allSettled(
      ['a.example', 'b.example', 'c.example'].map((n) => resolveAll(n, false, offline)),
    );
    assert.ok(answers.every((answer) => answer.status === 'rejected' && answer.reason instanceof NoAnswerError));
    await assert.rejects(resolveAll('d.example', false, offline), NoAnswerError);
    // One question for the root's and one for com's, whatever number of names failed.
    assert.equal(asked, 2);
  });
});

// Where the command line connects, and with what key, from its options and the environment. A copied .env.example
// leaves every default as an empty variable (NAME=), which the guides say counts as unset.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { address, connection, type Here, ownAddress } from '../../src/cli/main.ts';

describe('the command line’s connection', () => {
  it('takes empty variables as unset, as a copied .env.example has them', async () => {
    // A data folder of its own with the host's token in it, where the empty JUKECORD_TOKEN must send the search.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-connection-'));
    try {
      fs.writeFileSync(path.join(dir, 'host-token'), 'the-host-token\n');
      const got = await connection(new Map(), {
        JUKECORD_URL: '',
        JUKECORD_PORT: '',
        JUKECORD_TOKEN: '',
        JUKECORD_DATA_DIR: dir,
      });
      // The default port, not port 80 at "http://127.0.0.1:".
      assert.equal(got.url, 'http://127.0.0.1:8795');
      // The host token from the data folder, not an empty key.
      assert.equal(got.token, 'the-host-token');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses a port and an address that are set, and an option before either', async () => {
    // A port alone makes the local address with it.
    assert.equal(address(new Map(), { JUKECORD_PORT: '9001' }), 'http://127.0.0.1:9001');
    // A whole address wins over the port, and spaces around a value from a file do not count.
    assert.equal(
      address(new Map(), { JUKECORD_URL: ' http://music.example.net ', JUKECORD_PORT: '9001' }),
      'http://music.example.net',
    );
    // The --url and --token options come first.
    const flags = new Map<string, string | true>([
      ['url', 'http://127.0.0.1:7000'],
      ['token', 'from-the-option'],
    ]);
    const got = await connection(flags, {
      JUKECORD_URL: 'http://music.example.net',
      JUKECORD_TOKEN: 'from-the-environment',
    });
    // A token given: no data folder looked in for the host's.
    assert.deepEqual(got, { url: 'http://127.0.0.1:7000', token: 'from-the-option', folder: null, elsewhere: false });
  });
});

describe('the host token, sent to this machine alone', () => {
  // An interface's address as os.networkInterfaces() gives it.
  const entry = (address: string, internal = false): os.NetworkInterfaceInfo =>
    address.includes(':')
      ? {
          address,
          family: 'IPv6',
          netmask: 'ffff:ffff:ffff:ffff::',
          mac: '00:00:00:00:00:00',
          internal,
          cidr: `${address}/64`,
          scopeid: 0,
        }
      : {
          address,
          family: 'IPv4',
          netmask: '255.255.255.0',
          mac: '00:00:00:00:00:00',
          internal,
          cidr: `${address}/24`,
        };
  // A machine on a network of its own (192.0.2.20, 2001:db8::20), with names that resolve as written here; the names
  // looked up are kept.
  const names: Record<string, string[]> = {
    localhost: ['127.0.0.1', '::1'],
    // The machine's own name, which Debian's hosts file gives 127.0.1.1.
    jukebox: ['127.0.1.1'],
    'jukebox.lan': ['192.0.2.20', '2001:db8::20'],
    'music.example.net': ['203.0.113.7'],
    // A name with an address of this machine's and another's: the connection may take either.
    'both.example.net': ['192.0.2.20', '203.0.113.7'],
  };
  const asked: string[] = [];
  const here: Here = {
    interfaces: () => ({
      lo: [entry('127.0.0.1', true), entry('::1', true)],
      eth0: [entry('192.0.2.20'), entry('2001:db8::20')],
    }),
    lookup: async (name) => {
      asked.push(name);
      const found = names[name];
      if (!found) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${name}`), { code: 'ENOTFOUND' });
      return found;
    },
    lookupMs: 200,
  };

  it('counts the loopback, localhost, its own network addresses and names that resolve to them alone as its own', async () => {
    for (const url of [
      'http://127.0.0.1:8795',
      'http://127.0.1.1:8795',
      'http://[::1]:8795',
      'http://[::ffff:127.0.0.1]:8795',
      'http://localhost:8795',
      'http://jukebox:8795',
      'http://192.0.2.20:8795',
      'http://[2001:db8::20]:8795',
      'https://jukebox.lan',
    ])
      assert.equal(await ownAddress(url, here), true, url);
  });

  it('counts every other address as another machine’s, and a name not found, or found with one of them', async () => {
    for (const url of [
      'http://192.0.2.21:8795',
      'http://[2001:db8::21]:8795',
      'http://[::ffff:203.0.113.7]:8795',
      'https://music.example.net',
      'https://both.example.net',
      'http://nowhere.invalid:8795',
      'not an address',
    ])
      assert.equal(await ownAddress(url, here), false, url);
  });

  it('looks a name up once, an address written as one not at all, and gives up on a lookup that takes too long', async () => {
    asked.length = 0;
    await ownAddress('http://192.0.2.20:8795', here);
    await ownAddress('https://jukebox.lan', here);
    assert.deepEqual(asked, ['jukebox.lan']);
    // A name whose lookup never ends (a resolver that does not answer): another machine's, within the limit.
    const started = Date.now();
    assert.equal(
      await ownAddress('http://silent.example.net:8795', { ...here, lookup: () => new Promise(() => {}) }),
      false,
    );
    assert.ok(Date.now() - started < 1000, 'within the limit');
  });

  it('knows the loopback as its own where the system does not say its interfaces', async () => {
    // As Node says it in a sandbox that forbids asking (Termux on Android, a strict seccomp profile).
    const silent: Here = {
      ...here,
      interfaces: () => {
        throw new Error('A system error occurred: uv_interface_addresses returned Unknown system error 13');
      },
    };
    assert.deepEqual(
      [await ownAddress('http://127.0.0.1:8795', silent), await ownAddress('http://192.0.2.20:8795', silent)],
      [true, false],
    );
  });

  it('reads no host token for another machine’s address, and sends a token given wherever it is aimed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-connection-'));
    try {
      fs.writeFileSync(path.join(dir, 'host-token'), 'the-host-token\n');
      const own = (url: string) => ownAddress(url, here);
      // Another machine's: the host token stays here, and none is sent (it was this jukecord's admin login, sent there).
      assert.deepEqual(
        await connection(new Map(), { JUKECORD_URL: 'https://music.example.net', JUKECORD_DATA_DIR: dir }, own),
        { url: 'https://music.example.net', token: null, folder: null, elsewhere: true },
      );
      // This machine's, by its name on the network: the host token.
      assert.deepEqual(
        await connection(new Map(), { JUKECORD_URL: 'http://jukebox.lan:8795', JUKECORD_DATA_DIR: dir }, own),
        { url: 'http://jukebox.lan:8795', token: 'the-host-token', folder: dir, elsewhere: false },
      );
      // A token given goes where the command is aimed, with nothing looked up.
      asked.length = 0;
      assert.deepEqual(
        await connection(
          new Map(),
          { JUKECORD_URL: 'https://music.example.net', JUKECORD_TOKEN: 'jkc_given', JUKECORD_DATA_DIR: dir },
          own,
        ),
        { url: 'https://music.example.net', token: 'jkc_given', folder: null, elsewhere: false },
      );
      assert.deepEqual(asked, []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

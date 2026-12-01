// Where the command line connects, and with what key, from its options and the environment. A copied .env.example
// leaves every default as an empty variable (NAME=), which the guides say counts as unset.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { address, connection, destination, type Here, listening, run } from '../../src/cli/main.ts';
import type { Holder } from '../../src/folder-hold.ts';

describe('the command line’s connection', () => {
  it('takes empty variables as unset, as a copied .env.example has them', () => {
    // A data folder of its own with the host's token in it, where the empty JUKECORD_TOKEN must send the search.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-connection-'));
    try {
      fs.writeFileSync(path.join(dir, 'host-token'), 'the-host-token\n');
      const got = connection(new Map(), {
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

  it('uses a port and an address that are set, and an option before either', () => {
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
    const got = connection(flags, {
      JUKECORD_URL: 'http://music.example.net',
      JUKECORD_TOKEN: 'from-the-environment',
    });
    // A token given: no data folder looked in for the host's.
    assert.deepEqual(got, { url: 'http://127.0.0.1:7000', token: 'from-the-option', folder: null, withheld: null });
  });
});

describe('a port or an address the command cannot connect to', () => {
  it('is said as the setting’s or the option’s mistake, before anything is asked', async () => {
    // As jukecord's start says them: a letter O for a zero, a port past the last.
    assert.throws(() => address(new Map(), { JUKECORD_PORT: '88O3' }), {
      name: 'SettingMistake',
      message: 'JUKECORD_PORT: "88O3" is not a whole number',
    });
    assert.throws(() => address(new Map(), { JUKECORD_PORT: '70000' }), {
      message: 'JUKECORD_PORT: 70000 is outside 1-65535',
    });
    // An address without its http://, and one that is none, by what gave it.
    assert.throws(() => address(new Map(), { JUKECORD_URL: 'localhost:8795' }), {
      message: 'JUKECORD_URL: "localhost:8795" is not an http:// or https:// address',
    });
    assert.throws(() => address(new Map([['url', 'http://[x']]), {}), {
      message: '--url: "http://[x" is not an address (http://127.0.0.1:8795, say)',
    });
    // The command says it as a typing mistake (exit 2), in its words alone: it was "Invalid URL", exit 3.
    for (const json of [false, true]) {
      const said: string[] = [];
      const code = await run(['status', ...(json ? ['--json'] : [])], { JUKECORD_PORT: '88O3' }, (text) =>
        said.push(text),
      );
      assert.equal(code, 2);
      assert.deepEqual(
        said,
        json
          ? [
              JSON.stringify(
                { error: { code: 'usage', message: 'JUKECORD_PORT: "88O3" is not a whole number' } },
                null,
                2,
              ),
            ]
          : ['jukecord: JUKECORD_PORT: "88O3" is not a whole number'],
      );
    }
  });
});

describe('where the command finds the jukecord of this machine', () => {
  // settings.json's entries as jukecord saves them (the panel's Server and network sheet, `settings set`).
  const saved = (values: Record<string, string | null>) =>
    new Map(Object.entries(values).map(([name, value]) => [name, { name, value, revision: 1, updatedAt: 0 }]));
  // A jukecord that holds the data folder, listening where its hold's row says.
  const holding = (listen: string | null, what: Holder['what'] = 'jukecord'): Holder => ({
    pid: process.pid,
    what,
    listen,
    since: 0,
  });

  it('takes the port and the address saved from the panel, under the environment, over the defaults', () => {
    const known = { saved: saved({ JUKECORD_PORT: '8802', JUKECORD_HOST: '0.0.0.0' }) };
    // Saved: jukecord listens on every address there, which this machine reaches on its loopback.
    assert.deepEqual(listening({}, known), {
      host: '0.0.0.0',
      port: '8802',
      saved: ['JUKECORD_HOST', 'JUKECORD_PORT'],
    });
    assert.equal(address(new Map(), {}, known), 'http://127.0.0.1:8802');
    // The environment wins over what is saved, as at jukecord's start; an empty variable is none.
    assert.equal(address(new Map(), { JUKECORD_PORT: '9001', JUKECORD_HOST: ' ' }, known), 'http://127.0.0.1:9001');
    // An address of this machine's own network, saved: reached there, where jukecord alone listens.
    assert.equal(address(new Map(), {}, { saved: saved({ JUKECORD_HOST: '192.0.2.20' }) }), 'http://192.0.2.20:8795');
    assert.equal(address(new Map(), {}, { saved: saved({ JUKECORD_HOST: '::1' }) }), 'http://[::1]:8795');
    // Put back to the default (null), or a port the start refuses (written by hand): left out, as the start does.
    for (const value of [null, '88O3', '70000'])
      assert.equal(address(new Map(), {}, { saved: saved({ JUKECORD_PORT: value }) }), 'http://127.0.0.1:8795');
    // A split's services take settings.json's from their environment alone.
    assert.equal(address(new Map(), { JUKECORD_ROLE: 'edge' }, known), 'http://127.0.0.1:8795');
    // An address named wins over anything found here.
    assert.equal(address(new Map(), { JUKECORD_URL: 'http://music.example.net' }, known), 'http://music.example.net');
  });

  it('takes where a running jukecord listens over a port saved for its next restart', () => {
    const known = { holder: holding('[::]:8803'), saved: saved({ JUKECORD_PORT: '8804' }) };
    assert.deepEqual(listening({}, known), { host: '::', port: '8803', saved: [] });
    assert.equal(address(new Map(), {}, known), 'http://127.0.0.1:8803');
    assert.equal(address(new Map(), {}, { holder: holding('192.0.2.20:8803') }), 'http://192.0.2.20:8803');
    // The environment's port still wins; a restore's hold, and a row with no port of use, say nothing of a port.
    assert.equal(address(new Map(), { JUKECORD_PORT: '9001' }, known), 'http://127.0.0.1:9001');
    for (const holder of [holding(null), holding('127.0.0.1:0'), holding('127.0.0.1:8803', 'restore')])
      assert.equal(
        address(new Map(), {}, { holder, saved: saved({ JUKECORD_PORT: '8804' }) }),
        'http://127.0.0.1:8804',
      );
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
  // A machine on a network of its own (192.0.2.20, 2001:db8::20).
  const here: Here = {
    interfaces: () => ({
      lo: [entry('127.0.0.1', true), entry('::1', true)],
      eth0: [entry('192.0.2.20'), entry('2001:db8::20')],
    }),
  };

  it('sends it to the loopback, localhost and this machine’s own addresses, written as such', () => {
    for (const url of [
      'http://127.0.0.1:8795',
      'http://127.0.1.1:8795',
      'http://[::1]:8795',
      'http://[::ffff:127.0.0.1]:8795',
      'http://localhost:8795',
      'http://LOCALHOST:8795',
      'http://192.0.2.20:8795',
      'http://[2001:db8::20]:8795',
    ])
      assert.equal(destination(url, here), 'this machine', url);
  });

  it('sends it to no other address, and to no other name, whatever the name resolves to', () => {
    for (const url of ['http://192.0.2.21:8795', 'http://[2001:db8::21]:8795', 'http://[::ffff:203.0.113.7]:8795'])
      assert.equal(destination(url, here), 'another machine', url);
    // A name is not looked up: the machine's own name (Debian's hosts file gives it 127.0.1.1) as any other. Whoever
    // answers for a name could answer this machine to one lookup, and another to the connection's.
    for (const url of [
      'http://jukebox:8795',
      'http://jukebox.lan:8795',
      'https://music.example.net',
      'http://localhost.:8795',
      'http://app.localhost:8795',
    ])
      assert.equal(destination(url, here), 'a name', url);
    // Nothing to connect to: nothing sent.
    assert.equal(destination('not an address', here), 'another machine');
  });

  it('knows the loopback as this machine where the system does not say its interfaces', () => {
    // As Node says it in a sandbox that forbids asking (Termux on Android, a strict seccomp profile).
    const silent: Here = {
      interfaces: () => {
        throw new Error('A system error occurred: uv_interface_addresses returned Unknown system error 13');
      },
    };
    assert.deepEqual(
      [destination('http://127.0.0.1:8795', silent), destination('http://192.0.2.20:8795', silent)],
      ['this machine', 'another machine'],
    );
  });

  it('reads no host token for another machine or a name, and sends a token given wherever it is aimed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-connection-'));
    try {
      fs.writeFileSync(path.join(dir, 'host-token'), 'the-host-token\n');
      const at = (url: string, token = '') =>
        connection(new Map(), { JUKECORD_URL: url, JUKECORD_TOKEN: token, JUKECORD_DATA_DIR: dir }, here);
      // Another machine's address, and a name: the host token stays here, and none is sent (it was this jukecord's
      // admin login, sent there).
      assert.deepEqual(at('http://192.0.2.21:8795'), {
        url: 'http://192.0.2.21:8795',
        token: null,
        folder: null,
        withheld: 'another machine',
      });
      assert.deepEqual(at('http://jukebox:8795'), {
        url: 'http://jukebox:8795',
        token: null,
        folder: null,
        withheld: 'a name',
      });
      // This machine's address on its network: the host token.
      assert.deepEqual(at('http://192.0.2.20:8795'), {
        url: 'http://192.0.2.20:8795',
        token: 'the-host-token',
        folder: dir,
        withheld: null,
      });
      // A token given goes where the command is aimed.
      assert.deepEqual(at('https://music.example.net', 'jkc_given'), {
        url: 'https://music.example.net',
        token: 'jkc_given',
        folder: null,
        withheld: null,
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

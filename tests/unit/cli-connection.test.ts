// Where the command line connects, and with what key, from its options and the environment. A copied .env.example
// leaves every default as an empty variable (NAME=), which the guides say counts as unset.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { connection } from '../../src/cli/main.ts';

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
    assert.equal(connection(new Map(), { JUKECORD_PORT: '9001' }).url, 'http://127.0.0.1:9001');
    // A whole address wins over the port, and spaces around a value from a file do not count.
    assert.equal(
      connection(new Map(), { JUKECORD_URL: ' http://music.example.net ', JUKECORD_PORT: '9001' }).url,
      'http://music.example.net',
    );
    // The --url and --token options come first.
    const flags = new Map<string, string | true>([
      ['url', 'http://127.0.0.1:7000'],
      ['token', 'from-the-option'],
    ]);
    const got = connection(flags, { JUKECORD_URL: 'http://music.example.net', JUKECORD_TOKEN: 'from-the-environment' });
    // A token given: no data folder looked in for the host's.
    assert.deepEqual(got, { url: 'http://127.0.0.1:7000', token: 'from-the-option', folder: null });
  });
});

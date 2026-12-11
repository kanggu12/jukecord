/**
 * How a password reaches MySQL 8 (src/store/mysql.ts, mysqlConnection): over TLS or a socket as it is; over plain TCP
 * encrypted with the server's RSA public key, the one the address names (server-public-key-path) or else one the
 * server is asked for. mysql2 3.26 stopped asking by itself: a jukecord on MySQL 8 without TLS (a Compose network)
 * could not log in once the server forgot its password, as after a restart. FLUSH PRIVILEGES makes it forget here.
 * MariaDB, PostgreSQL and SQLite log in without such a key.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { ServerAddress } from '../../src/store/address.ts';
import { mysqlConnection } from '../../src/store/mysql.ts';
import { ConnectionError, tlsOptions } from '../../src/store/network.ts';
import { openExecutor } from '../../src/store/open.ts';
import { eachDatabase } from '../support/databases.ts';

// A MySQL address of nothing in particular, without TLS: what mysqlConnection makes of it is looked at, not used.
const plain: ServerAddress = {
  kind: 'mysql',
  product: 'MySQL',
  host: 'db.example.com',
  port: 3306,
  socket: null,
  user: 'jukecord',
  password: null,
  database: 'jukecord',
  schema: null,
  tls: 'disable',
  tlsFiles: { ca: null, cert: null, key: null },
  serverPublicKeyFile: null,
  connectTimeoutMs: 10_000,
};

// A public key of RSA's, as MySQL writes its own (PEM, SubjectPublicKeyInfo); not the server's.
function anotherKey(): string {
  return crypto
    .generateKeyPairSync('rsa', { modulusLength: 2048 })
    .publicKey.export({ type: 'spki', format: 'pem' })
    .toString();
}

// A file of its own holding `text`, removed with its folder by the caller.
function written(text: string): { file: string; done: () => void } {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-key-'));
  const file = path.join(folder, 'public_key.pem');
  fs.writeFileSync(file, text);
  return { file, done: () => fs.rmSync(folder, { recursive: true, force: true }) };
}

describe('a MySQL connection’s way of sending its password', () => {
  it('asks the server for its key only without TLS and without a key of the address’s own', () => {
    // Plain TCP, nothing named: asked for, as before mysql2 3.26.
    const asked = mysqlConnection(plain, null);
    assert.equal(asked.allowPublicKeyRetrieval, true);
    assert.equal(asked.serverPublicKey, undefined);
    // TLS: the password goes over it, and nothing is asked for.
    const secure = { ...plain, tls: 'require' as const };
    const overTls = mysqlConnection(secure, tlsOptions(secure));
    assert.equal(overTls.allowPublicKeyRetrieval, undefined);
    assert.ok(overTls.ssl);
    // A key named: used, and never asked for.
    const key = written(anotherKey());
    try {
      const named = mysqlConnection({ ...plain, serverPublicKeyFile: key.file }, null);
      assert.equal(named.serverPublicKey, fs.readFileSync(key.file, 'utf8'));
      assert.equal(named.allowPublicKeyRetrieval, undefined);
    } finally {
      key.done();
    }
  });

  it('says a key file that cannot be read by its name and what it is, as a failure that waiting does not mend', () => {
    assert.throws(
      () => mysqlConnection({ ...plain, serverPublicKeyFile: '/nowhere/public_key.pem' }, null),
      (error) =>
        error instanceof ConnectionError &&
        !error.transient &&
        /server public key \(server-public-key-path\) file \/nowhere\/public_key\.pem/.test(error.message),
    );
  });
});

eachDatabase('logging in to MySQL 8 without TLS once the server forgot the password', (db) => {
  it('logs in with the key the server is asked for, with the key the address names, and not with another key', {
    skip: db.kind !== 'mysql' && 'only MySQL hashes a password with SHA-256 by default',
  }, async (t) => {
    const admin = (await db.address()) as ServerAddress;
    const { default: mysql } = await import('mysql2/promise');
    const root = await mysql.createConnection(mysqlConnection(admin, null));
    // A user of its own, with MySQL 8's default way of hashing a password, on the test's database.
    const user = `jkt_sha2_${process.pid}_${Date.now() % 100_000}`;
    const password = 'made-up-password-for-a-test';
    let serverKey = '';
    try {
      const [version] = await root.query('SELECT VERSION() AS v');
      if (/mariadb/i.test(String((version as { v?: unknown }[])[0]?.v))) {
        t.skip('MariaDB logs in without the server’s key');
        return;
      }
      await root.query(`CREATE USER '${user}'@'%' IDENTIFIED WITH caching_sha2_password BY '${password}'`);
      await root.query(`GRANT ALL ON \`${admin.database}\`.* TO '${user}'@'%'`);
      const [status] = await root.query("SHOW STATUS LIKE 'Caching_sha2_password_rsa_public_key'");
      serverKey = String((status as { Value?: unknown }[])[0]?.Value ?? '');
      assert.match(serverKey, /BEGIN PUBLIC KEY/, 'the server has a key to log in with');
      const address: ServerAddress = { ...admin, user, password, tls: 'disable' };
      // Forgotten by the server (its cache of passwords emptied), then tried: the server's key is asked for.
      const loginWith = async (serverPublicKeyFile: string | null) => {
        await root.query('FLUSH PRIVILEGES');
        const sql = await openExecutor({ ...address, serverPublicKeyFile });
        try {
          return (await sql.get('SELECT 1 AS one'))?.one;
        } finally {
          await sql.close();
        }
      };
      assert.equal(await loginWith(null), 1);
      // The server's own key, named in the address: used as it is.
      const right = written(serverKey);
      try {
        assert.equal(await loginWith(right.file), 1);
      } finally {
        right.done();
      }
      // Another key named: the password goes encrypted with that one, which the server cannot read, so it is
      // refused (the key named is the one used, never one asked for in its place).
      const wrong = written(anotherKey());
      try {
        await assert.rejects(
          loginWith(wrong.file),
          (error) => error instanceof ConnectionError && /password was refused/.test(error.message),
        );
      } finally {
        wrong.done();
      }
    } finally {
      await root.query(`DROP USER IF EXISTS '${user}'@'%'`).catch(() => {});
      await root.end();
    }
  });
});

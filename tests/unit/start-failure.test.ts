/**
 * A start that fails on the commonest reasons says so in one sentence with what to do (src/start-failure.ts,
 * src/store/refusals.ts): a data folder that cannot be made or written, a port another program holds, an address the
 * machine does not have, a full disk, a SQLite file that is no database, a database user that may not make tables.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { dataFolderProblem, fileInTheWay, startFailure } from '../../src/start-failure.ts';
import type { ServerAddress } from '../../src/store/address.ts';
import { openStore } from '../../src/store/open.ts';
import { rightsRefusal } from '../../src/store/refusals.ts';
import { StoreError } from '../../src/store/sql.ts';

const folders: string[] = [];
after(() => {
  for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true });
});
function folder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-fail-'));
  folders.push(dir);
  return dir;
}

// An error as Node's net module makes one for a listen that failed.
function listenError(code: string, address: string, port: number): Error {
  return Object.assign(new Error(`listen ${code}: ${address}:${port}`), { code, syscall: 'listen', address, port });
}

describe('the data folder at the start', () => {
  it('is made and written once, and said as itself when a file is in its place', () => {
    const dir = folder();
    assert.equal(dataFolderProblem(path.join(dir, 'new', 'data')), null);
    assert.ok(fs.statSync(path.join(dir, 'new', 'data')).isDirectory());
    // Nothing is left of the write.
    assert.deepEqual(fs.readdirSync(path.join(dir, 'new', 'data')), []);
    const file = path.join(dir, 'a-file');
    fs.writeFileSync(file, 'not a folder');
    const problem = dataFolderProblem(file);
    assert.equal(problem?.setting, true);
    assert.match(problem?.message ?? '', /^the data folder .+a-file is a file, not a folder; set JUKECORD_DATA_DIR/);
    // A file on the way to it.
    const deeper = dataFolderProblem(path.join(file, 'data'));
    assert.match(deeper?.message ?? '', /^the data folder .+ cannot be made: a file is in the way/);
  });
});

describe('a file where the data folder would be', () => {
  it('is said before anything is made, and a folder that is not there yet is no problem', () => {
    const dir = folder();
    const file = path.join(dir, 'a-file');
    fs.writeFileSync(file, 'not a folder');
    assert.match(fileInTheWay(file) ?? '', /^the data folder .+a-file is a file, not a folder/);
    assert.match(fileInTheWay(path.join(file, 'data')) ?? '', /cannot be made: a file is in the way \(.+a-file\)/);
    assert.equal(fileInTheWay(path.join(dir, 'not', 'yet')), null);
    // Nothing was made by looking.
    assert.equal(fs.existsSync(path.join(dir, 'not')), false);
  });
});

describe('a failed start, in a sentence', () => {
  const context = {
    ports: new Map([
      [8795, 'JUKECORD_PORT'],
      [8796, 'JUKECORD_INTERNAL_PORT'],
    ]),
    command: './jukecord',
  };

  it('names a port in use, the setting of that port and the command that asks what runs there', () => {
    assert.equal(
      startFailure(listenError('EADDRINUSE', '127.0.0.1', 8795), context),
      '127.0.0.1:8795 is in use by another program (another jukecord? ./jukecord status says); set JUKECORD_PORT to a free port',
    );
    assert.match(
      startFailure(listenError('EADDRINUSE', '::', 8796), context) ?? '',
      /^\[::\]:8796 .+JUKECORD_INTERNAL_PORT/,
    );
  });

  it('names an address this machine does not have, and a port only the administrator may open', () => {
    assert.equal(
      startFailure(listenError('EADDRNOTAVAIL', '192.0.2.1', 8795), context),
      'JUKECORD_HOST 192.0.2.1 is not an address of this machine; 0.0.0.0 listens on all of them, 127.0.0.1 on this machine alone',
    );
    assert.match(startFailure(listenError('EACCES', '0.0.0.0', 80), context) ?? '', /^port 80 .+ 1024 or above$/);
  });

  it('says where a value saved from the panel is changed while jukecord does not start: the environment, or .env', () => {
    // The port and the address saved from the panel (or settings set), which no command can change before a start.
    const saved = { ...context, saved: new Set(['JUKECORD_PORT', 'JUKECORD_HOST']) };
    const wayOut = (name: string, where: string) =>
      `; ${name} is saved from the panel or settings set, which cannot change it while jukecord does not start: set it in ${where}, which wins over the saved value`;
    assert.equal(
      startFailure(listenError('EADDRINUSE', '127.0.0.1', 8795), { ...saved, environment: '.env or the environment' }),
      `127.0.0.1:8795 is in use by another program (another jukecord? ./jukecord status says); set JUKECORD_PORT to a free port${wayOut('JUKECORD_PORT', '.env or the environment')}`,
    );
    // Where the start does not say where the environment is given, the environment it starts with.
    assert.ok(
      startFailure(listenError('EACCES', '127.0.0.1', 80), saved)?.endsWith(wayOut('JUKECORD_PORT', 'the environment')),
    );
    assert.ok(
      startFailure(listenError('EADDRNOTAVAIL', '192.0.2.1', 8795), saved)?.endsWith(
        wayOut('JUKECORD_HOST', 'the environment'),
      ),
    );
    // A core's internal port is never saved: its sentence is as it was.
    assert.ok(!startFailure(listenError('EADDRINUSE', '127.0.0.1', 8796), saved)?.includes('saved'));
  });

  it('names a JUKECORD_HOST that nothing can look up, where it ended on a stack trace', () => {
    // As Node's listen says a name it could not look up (no such name, or no name server answering).
    for (const code of ['ENOTFOUND', 'EAI_AGAIN']) {
      const error = Object.assign(new Error(`getaddrinfo ${code} no-such-host.invalid`), {
        code,
        syscall: 'getaddrinfo',
        hostname: 'no-such-host.invalid',
      });
      assert.equal(
        startFailure(error, context),
        'JUKECORD_HOST no-such-host.invalid names nothing this machine can look up; write one of its addresses (0.0.0.0 listens on all of them, 127.0.0.1 on this machine alone)',
        code,
      );
    }
  });

  it('says a full disk and a file this user may not use, and leaves anything else to its trace', () => {
    const full = Object.assign(new Error('ENOSPC: no space left on device, write'), {
      code: 'ENOSPC',
      syscall: 'write',
      path: path.join(os.tmpdir(), 'host-token'),
    });
    assert.match(startFailure(full, context) ?? '', /^the disk is full \(writing .+host-token.*\); free some space/);
    const denied = Object.assign(new Error('EACCES: permission denied, open'), {
      code: 'EACCES',
      syscall: 'open',
      path: '/srv/jukecord/host-token',
    });
    assert.match(startFailure(denied, context) ?? '', /^the user .+ may not use \/srv\/jukecord\/host-token; give it/);
    assert.equal(startFailure(new TypeError('a fault of jukecord’s own'), context), null);
  });
});

describe('a database that cannot be used', () => {
  it('says a SQLite file that is no database, and what to do', async () => {
    const dir = folder();
    const file = path.join(dir, 'jukecord.db');
    fs.writeFileSync(file, 'these bytes are no SQLite database, only text long enough to look like a header\n');
    await assert.rejects(
      openStore({ kind: 'sqlite', file }),
      (error) =>
        error instanceof StoreError &&
        error.message ===
          `${file} is not a SQLite database: move it away and jukecord makes a new one, or put a backup in its place`,
    );
  });

  it('says a database user that may not make tables, with the statement that gives the right', () => {
    const address: ServerAddress = {
      kind: 'postgres',
      product: 'PostgreSQL',
      host: 'db.example.internal',
      port: 5432,
      socket: null,
      user: 'limited',
      password: null,
      database: 'limdb',
      schema: null,
      tls: 'disable',
      tlsFiles: { ca: null, cert: null, key: null },
      serverPublicKeyFile: null,
      connectTimeoutMs: 10_000,
    };
    // PostgreSQL's words and SQLSTATE for it, as pg gives them.
    const postgres = Object.assign(new Error('permission denied for schema public'), { code: '42501' });
    assert.equal(
      rightsRefusal(postgres, address)?.message,
      "the user limited may not make jukecord's tables in schema public of database limdb (permission denied for schema public): make it the database's owner (ALTER DATABASE limdb OWNER TO limited)",
    );
    // MySQL's number for it, as mysql2 gives it.
    const mysql = Object.assign(new Error("CREATE command denied to user 'limited'@'10.0.0.5' for table 'tracks'"), {
      errno: 1142,
      code: 'ER_TABLEACCESS_DENIED_ERROR',
    });
    assert.match(
      rightsRefusal(mysql, { ...address, kind: 'mysql', product: 'MySQL', port: 3306 })?.message ?? '',
      /^the user limited may not make jukecord's tables in database limdb \(.+\): give it every right on it \(GRANT ALL PRIVILEGES ON limdb\.\* TO 'limited'@'%'\)$/,
    );
    // Another error of the server's is not this.
    assert.equal(rightsRefusal(Object.assign(new Error('syntax error'), { code: '42601' }), address), null);
  });
});

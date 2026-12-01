/**
 * A running jukecord's hold on its database (src/store/hold.ts), on SQLite and each server of JUKECORD_TEST_DATABASES:
 * every service holds it at once, a copy takes it alone and is refused while one holds it, with the database named,
 * and a service that starts while a copy holds it waits for the copy to end, before its schema is brought up to date.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { it } from 'node:test';
import { createLogger, MemorySink } from '../../src/log.ts';
import { type DatabaseHold, holdDatabase, lockFileOf, takeDatabase } from '../../src/store/hold.ts';
import { openExecutor, openStore } from '../../src/store/open.ts';
import { MIGRATIONS } from '../../src/store/schema.ts';
import { StoreError } from '../../src/store/sql.ts';
import { schemaVersionOf } from '../../src/store/store.ts';
import { eachDatabase } from '../support/databases.ts';

// A logger whose lines a test reads.
function testLog() {
  const sink = new MemorySink();
  return { log: createLogger({ level: 'debug', sinks: [sink] }), said: () => sink.records.map((record) => record.msg) };
}

eachDatabase('a running jukecord’s hold on its database', (db) => {
  it('lets every service hold it at once, and refuses a copy into it while one does, naming the database', async () => {
    // The test's database exists (a SQLite file is made by opening it once).
    await db.open();
    const address = await db.address();
    const { log } = testLog();
    // A core and an edge on one database.
    const core = await holdDatabase(address, log);
    const edge = await holdDatabase(address, log);
    try {
      await assert.rejects(
        takeDatabase(address),
        (error) =>
          error instanceof StoreError &&
          /^a running jukecord uses (SQLite|PostgreSQL|MySQL|MariaDB) \(.+\): stop it before copying into it$/.test(
            error.message,
          ),
      );
      // One service stopped: the other still holds it.
      await core.release();
      await assert.rejects(takeDatabase(address), StoreError);
    } finally {
      await core.release();
      await edge.release();
    }
    // None runs: the copy takes it, and gives it back.
    const copy = await takeDatabase(address);
    await copy.release();
    if (address.kind === 'sqlite' && process.platform !== 'win32') {
      // The lock's file beside the database, empty and this user's alone.
      const stat = fs.statSync(lockFileOf(address.file));
      assert.equal(stat.size, 0);
      assert.equal(stat.mode & 0o777, 0o600);
    }
  });

  it('keeps a service that starts during a copy waiting until the copy is over, and says so once', async () => {
    await db.open();
    const address = await db.address();
    const { log, said } = testLog();
    const copy = await takeDatabase(address);
    let holding = false;
    const starting = holdDatabase(address, log).then((hold) => {
      holding = true;
      return hold;
    });
    // A while: the service still waits, said once.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(holding, false);
    assert.deepEqual(
      said().filter((line) => line.startsWith('jukecord db copy is copying')),
      ['jukecord db copy is copying into this database; jukecord waits for it before it starts'],
    );
    await copy.release();
    const hold = await starting;
    try {
      assert.ok(said().includes('the copy into the database is over; jukecord goes on starting'));
      await assert.rejects(takeDatabase(address), StoreError);
    } finally {
      await hold.release();
    }
  });

  it('opens a database a copy holds, and brings its schema up to date only once the copy is over', async () => {
    // An empty database, as a copy into a new one finds it, taken by the copy.
    const address = await db.another();
    const copy = await takeDatabase(address);
    const { log, said } = testLog();
    // What a start does (src/main.ts): the database held once it answers, before its schema is brought up to date.
    let hold: DatabaseHold = { release: async () => {} };
    let opened = false;
    const opening = openStore(address, {
      log,
      beforeSchema: async () => {
        hold = await holdDatabase(address, log);
      },
    }).then((store) => {
      opened = true;
      return store;
    });
    // The copy given back once, however the test ends.
    let copying = true;
    const copied = async () => {
      if (copying) await copy.release();
      copying = false;
    };
    try {
      // A while: the start waits, said once, and has made nothing in the database (it made its tables beside the
      // copy's, which PostgreSQL refused with a duplicate in its catalog).
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.equal(opened, false);
      assert.ok(
        said().includes('jukecord db copy is copying into this database; jukecord waits for it before it starts'),
      );
      const look = await openExecutor(address);
      try {
        assert.equal(await schemaVersionOf(look), 0);
      } finally {
        await look.close();
      }
      // The copy over: brought up to date, and held.
      await copied();
      const store = await opening;
      assert.equal(await store.schemaVersion(), MIGRATIONS.at(-1)?.version);
      await assert.rejects(takeDatabase(address), StoreError);
    } finally {
      await copied();
      // Closed whatever the test found: a store left open keeps the test's database from being dropped after it.
      await (await opening.catch(() => null))?.close();
      await hold.release();
    }
  });

  it('holds a database apart from another of the same server', {
    skip: db.kind === 'sqlite' && 'a file is its own',
  }, async () => {
    await db.open();
    const { log } = testLog();
    const hold = await holdDatabase(await db.address(), log);
    try {
      // Another database of the server (empty, never opened by a jukecord) is not held by it.
      const other = await db.another();
      const copy = await takeDatabase(other);
      await copy.release();
    } finally {
      await hold.release();
    }
  });
});

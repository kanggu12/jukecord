/**
 * A running jukecord's holds on its database (src/store/hold.ts), on SQLite and each server of JUKECORD_TEST_DATABASES:
 * every service holds it at once, a copy takes it alone and is refused while one holds it, with the database named,
 * and a service that starts while a copy holds it waits for the copy to end, before its schema is brought up to date.
 * One jukecord at a time acts on a database: a second is refused, with the database and what to do, or waits (a core);
 * a copy is refused while one acts. A hold lost with its connection is taken again at once, and one found taken by then
 * (a copy, another jukecord acting) is said to the service.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { it } from 'node:test';
import { createLogger, MemorySink } from '../../src/log.ts';
import type { ServerAddress } from '../../src/store/address.ts';
import {
  ActingElsewhere,
  type DatabaseHold,
  holdActing,
  holdDatabase,
  lockFileOf,
  takeDatabase,
} from '../../src/store/hold.ts';
import { openExecutor, openStore } from '../../src/store/open.ts';
import { MIGRATIONS } from '../../src/store/schema.ts';
import { StoreError } from '../../src/store/sql.ts';
import { schemaVersionOf } from '../../src/store/store.ts';
import { eachDatabase } from '../support/databases.ts';
import { cut } from '../support/holds.ts';

// A logger whose lines a test reads.
function testLog() {
  const sink = new MemorySink();
  return { log: createLogger({ level: 'debug', sinks: [sink] }), said: () => sink.records.map((record) => record.msg) };
}

// Waits until a check holds, for a few seconds at most.
async function soon(check: () => boolean, what: string, ms = 5000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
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
  it('lets one jukecord at a time act on a database: another is refused with it and what to do, then acts', async () => {
    await db.open();
    const address = await db.address();
    const { log } = testLog();
    const first = await holdActing(address, log, { wait: false });
    try {
      await assert.rejects(
        holdActing(address, log, { wait: false }),
        (error) =>
          error instanceof ActingElsewhere &&
          /^another jukecord acts on (SQLite|PostgreSQL|MySQL|MariaDB) \(.+\): stop it, or (give this one a database of its own \(JUKECORD_DATABASE_URL\)|run this one as an edge of a split beside it \(JUKECORD_ROLE=edge\))$/.test(
            error.message,
          ),
      );
      // A database alone each: a SQLite file names its own, a server's database the edges a split can add.
      assert.match(
        String(await holdActing(address, log, { wait: false }).catch((error: Error) => error.message)),
        db.kind === 'sqlite' ? /JUKECORD_DATABASE_URL/ : /JUKECORD_ROLE=edge/,
      );
      // The services of a split beside it hold the running hold, as before.
      const edge = await holdDatabase(address, log);
      await edge.release();
    } finally {
      await first.release();
    }
    // The first stopped: the next acts.
    const next = await holdActing(address, log, { wait: false });
    await next.release();
  });

  it('keeps a core waiting while another jukecord acts, said once, and lets it act once the other stops', async () => {
    await db.open();
    const address = await db.address();
    const { log, said } = testLog();
    const first = await holdActing(address, log, { wait: false });
    let acting: DatabaseHold | null = null;
    const waiting = holdActing(address, log, { wait: true, retryMs: 100 }).then((hold) => {
      acting = hold;
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 800));
      assert.equal(acting, null);
      assert.deepEqual(
        said().filter((line) => line.startsWith('another jukecord acts')),
        ['another jukecord acts on this database; this core waits until it stops (only one may act on it)'],
      );
    } finally {
      await first.release();
    }
    await waiting;
    await (acting as DatabaseHold | null)?.release();
  });

  it('refuses a copy into a database a jukecord acts on, even with nothing else held', async () => {
    await db.open();
    const address = await db.address();
    const acting = await holdActing(address, testLog().log, { wait: false });
    try {
      await assert.rejects(takeDatabase(address), StoreError);
    } finally {
      await acting.release();
    }
    const copy = await takeDatabase(address);
    // And a jukecord cannot act while a copy holds the database: it is the copy's to fill.
    try {
      await assert.rejects(holdActing(address, testLog().log, { wait: false }), ActingElsewhere);
    } finally {
      await copy.release();
    }
  });

  it('takes a hold lost with its connection again at once, saying so, and a copy is refused again', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no connection to lose',
  }, async () => {
    await db.open();
    const address = (await db.address()) as ServerAddress;
    const { log, said } = testLog();
    const hold = await holdDatabase(address, log);
    try {
      await cut(address, 'running', false);
      await soon(
        () => said().includes('the database is held again for jukecord db copy'),
        'the hold taken again',
        3000,
      );
      assert.ok(
        said().some((line) => line.startsWith('the hold on the database that keeps jukecord db copy out was lost')),
      );
      await assert.rejects(takeDatabase(address), StoreError);
    } finally {
      await hold.release();
    }
  });

  it('tells the service when a copy took its database while its hold was lost', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no connection to lose',
  }, async () => {
    await db.open();
    const address = (await db.address()) as ServerAddress;
    const { log, said } = testLog();
    const taken: string[] = [];
    const hold = await holdDatabase(address, log, { taken: () => taken.push('copy') });
    const copy = await cut(address, 'running', true);
    try {
      await soon(() => taken.length > 0, 'the service told');
      assert.deepEqual(taken, ['copy']);
      assert.ok(said().some((line) => line.startsWith('jukecord db copy took the database while its hold was lost')));
    } finally {
      await copy?.end();
      await hold.release();
    }
  });

  it('tells the jukecord that acts when another took the database while its acting hold was lost', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no connection to lose',
  }, async () => {
    await db.open();
    const address = (await db.address()) as ServerAddress;
    const { log } = testLog();
    const taken: string[] = [];
    const acting = await holdActing(address, log, { wait: false, events: { taken: () => taken.push('acting') } });
    const other = await cut(address, 'acting', true);
    try {
      await soon(() => taken.length > 0, 'the jukecord told');
      assert.deepEqual(taken, ['acting']);
    } finally {
      await other?.end();
      await acting.release();
    }
  });
});

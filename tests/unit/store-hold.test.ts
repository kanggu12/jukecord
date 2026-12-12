/**
 * A running jukecord's holds on its database (src/store/hold.ts), on SQLite and each server of JUKECORD_TEST_DATABASES:
 * every service holds it at once, a copy takes it alone and is refused while one holds it, with the database named,
 * and a service that starts while a copy holds it waits for the copy to end, before its schema is brought up to date.
 * One jukecord at a time acts on a database: a second is refused, with the database and what to do, or waits (a core);
 * a copy is refused while one acts. A hold lost with its connection is taken again at once, and one found taken by then
 * (a copy, another jukecord acting) is said to the service. A connection cut on the jukecord's side alone (a proxy, a
 * load balancer or a NAT forgetting the flow) leaves its session to the server: the acting hold ends that session of
 * its own and takes its lock again, a start after it waits for the server to end it, and the server ends either hold's
 * such session after its idle limit (the server's own, when shorter), so a copy gets in. The acting hold is sure only
 * while its lock was found on its own session lately: not from the moment its connection is lost (the database
 * restarting) until it is had again, nor while a pooler hands its statements to another session. Every hold keys its
 * lock by the database its server says it reaches, whatever the address's spelling.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { createLogger, MemorySink } from '../../src/log.ts';
import type { DatabaseAddress, ServerAddress } from '../../src/store/address.ts';
import {
  ActingElsewhere,
  type DatabaseHold,
  holdActing,
  holdDatabase,
  lockFileOf,
  takeDatabase,
} from '../../src/store/hold.ts';
import { tlsOptions } from '../../src/store/network.ts';
import { openExecutor, openStore } from '../../src/store/open.ts';
import { MIGRATIONS } from '../../src/store/schema.ts';
import { StoreError } from '../../src/store/sql.ts';
import { schemaVersionOf } from '../../src/store/store.ts';
import { eachDatabase } from '../support/databases.ts';
import { halfProxy } from '../support/halfproxy.ts';
import { cut, letGo } from '../support/holds.ts';
import { quickIdleDatabase } from '../support/idle.ts';
import { poolerProxy } from '../support/poolerproxy.ts';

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

// A way to a server on which each connection, by its number from 1, waits for `before` until it reaches the server, and
// on which one can be cut on the client's side alone (the server keeps its session) or ended on the server's.
async function gated(address: ServerAddress, before: (connection: number) => Promise<void>) {
  const pairs: { client: net.Socket; server: net.Socket | null; cut: boolean }[] = [];
  const listener = net.createServer(async (client) => {
    const pair: (typeof pairs)[number] = { client, server: null, cut: false };
    pairs.push(pair);
    client.on('error', () => {});
    await before(pairs.length);
    const server = net.connect(address.port, address.host);
    pair.server = server;
    server.on('error', () => {});
    client.on('data', (data) => server.write(data));
    server.on('data', (data) => {
      if (!client.destroyed) client.write(data);
    });
    client.on('close', () => {
      if (!pair.cut) server.destroy();
    });
    server.on('close', () => client.destroy());
  });
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const through: ServerAddress = {
    ...address,
    host: '127.0.0.1',
    port: (listener.address() as net.AddressInfo).port,
  };
  return {
    address: through,
    cutClient: (connection: number) => {
      const pair = pairs[connection - 1];
      if (!pair) return;
      pair.cut = true;
      pair.client.resetAndDestroy();
    },
    endServer: (connection: number) => pairs[connection - 1]?.server?.destroy(),
    close: () => {
      listener.close();
      for (const pair of pairs) {
        pair.client.destroy();
        pair.server?.destroy();
      }
    },
  };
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
    let hold: DatabaseHold = { sure: () => true, release: async () => {} };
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
  it('leaves no journal file beside a SQLite database while a service, the acting jukecord or a copy holds it', {
    skip: db.kind !== 'sqlite',
  }, async () => {
    const address = await db.address();
    if (address.kind !== 'sqlite') return;
    const { log } = testLog();
    const journal = `${lockFileOf(address.file)}-journal`;
    const running = await holdDatabase(address, log);
    const acting = await holdActing(address, log, { wait: false });
    // Beside the database: its lock file, and nothing SQLite made for it (it made the journal of a write begun).
    assert.equal(fs.existsSync(journal), false);
    await acting.release();
    await running.release();
    const copy = await takeDatabase(address);
    assert.equal(fs.existsSync(journal), false);
    await copy.release();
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
  it('takes its acting hold back when its connection was cut on its side alone, ending the session the server kept', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no connection to cut',
  }, async () => {
    await db.open();
    const address = (await db.address()) as ServerAddress;
    // The jukecord reaches the database through something that forgets flows (a proxy, a load balancer, a NAT).
    const proxy = await halfProxy(address.host, address.port);
    const through: ServerAddress = { ...address, host: '127.0.0.1', port: proxy.port };
    const { log, said } = testLog();
    const taken: string[] = [];
    const acting = await holdActing(through, log, { wait: false, events: { taken: () => taken.push('acting') } });
    try {
      // Cut on the jukecord's side: the server keeps the session, and its lock.
      proxy.cutClients();
      await soon(
        () => said().includes('this jukecord acts on the database alone again'),
        'the hold taken again',
        10_000,
      );
      // Its own session, not another jukecord's: it did not stop.
      assert.deepEqual(taken, []);
      assert.ok(said().some((line) => line.startsWith('the database still kept this jukecord’s hold')));
      // It holds it, and nobody else may.
      await assert.rejects(holdActing(address, testLog().log, { wait: false }), ActingElsewhere);
    } finally {
      await acting.release();
      await proxy.close();
    }
    // Given back, and the session the server kept was ended: the next takes it at once (not a minute later).
    const next = await holdActing(address, testLog().log, { wait: false });
    await next.release();
  });

  it('waits at a start for its own earlier session that the server kept, rather than take it for another jukecord', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no connection to cut',
  }, async () => {
    await db.open();
    const address = (await db.address()) as ServerAddress;
    const proxy = await halfProxy(address.host, address.port);
    const through: ServerAddress = { ...address, host: '127.0.0.1', port: proxy.port };
    // The data folder's record of the session that holds it, and a server that ends a silent session in 3 s.
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-acting-'));
    const record = path.join(folder, 'acting.json');
    const quick = { silentForS: 3 };
    try {
      const earlier = testLog();
      const first = await holdActing(through, earlier.log, { wait: false, record, events: quick });
      // Its connection cut on its side, and the jukecord gone before it could take its hold again (nothing passes
      // the proxy any more): the server keeps the session, and the lock with it.
      proxy.refuse();
      proxy.cutClients();
      await soon(() => earlier.said().some((line) => line.includes('was lost with its connection')), 'the cut noticed');
      await first.release();
      assert.ok(fs.existsSync(record), 'the record of the session the server may still keep');
      // Started again: its own earlier session holds the lock, which the server ends once it has heard nothing on it.
      const { log, said } = testLog();
      const started = Date.now();
      const again = await holdActing(address, log, { wait: false, record, events: quick });
      try {
        assert.equal(
          said().filter((line) =>
            line.startsWith('this jukecord’s own earlier connection to the database still holds it'),
          ).length,
          1,
        );
        assert.ok(Date.now() - started < 30_000);
      } finally {
        await again.release();
      }
      // Given back on its connection: nothing written down any more.
      assert.equal(fs.existsSync(record), false);
    } finally {
      await proxy.close();
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('takes a lock let go between its try and its question whose it is, rather than refuse to start', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no session to ask about',
  }, async () => {
    await db.open();
    const address = (await db.address()) as ServerAddress;
    const other = await holdActing(address, testLog().log, { wait: false });
    // The start's first connection finds the lock held. Its second, the question, reaches the server only once the lock
    // was let go, as when the server ends the session that held it just then.
    const gate = await gated(address, async (connection) => {
      if (connection !== 2) return;
      await other.release();
      await letGo(address);
    });
    try {
      const hold = await holdActing(gate.address, testLog().log, { wait: false });
      assert.ok(hold.sure());
      await hold.release();
    } finally {
      await other.release();
      gate.close();
    }
  });

  it('takes its hold back when the server ends its cut session between the try and the question, rather than stop', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no connection to cut',
  }, async () => {
    await db.open();
    const address = (await db.address()) as ServerAddress;
    // The first connection holds the lock; the second, taking it again, finds it held by the session the server kept;
    // the third, the question whose it is, reaches the server only once it ended that session itself.
    const gate = await gated(address, async (connection) => {
      if (connection !== 3) return;
      gate.endServer(1);
      await letGo(address);
    });
    const { log, said } = testLog();
    const taken: string[] = [];
    const acting = await holdActing(gate.address, log, {
      wait: false,
      events: { taken: () => taken.push('acting') },
    });
    try {
      gate.cutClient(1);
      await soon(
        () => said().includes('this jukecord acts on the database alone again'),
        'the hold taken again',
        10_000,
      );
      // It did not stop for another jukecord, and says nothing of a session it ended: the server did.
      assert.deepEqual(taken, []);
      assert.ok(!said().some((line) => line.startsWith('the database still kept this jukecord’s hold')));
    } finally {
      await acting.release();
      gate.close();
    }
  });

  it('hears at once of another that takes its hold in the moment nobody had it, rather than seconds later', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no connection to cut',
  }, async () => {
    await db.open();
    const address = (await db.address()) as ServerAddress;
    let other: DatabaseHold | null = null;
    // As in the test before, the question whose the lock is finds it nobody's; before the fourth connection, the next
    // try, reaches the server, another jukecord has it.
    const gate = await gated(address, async (connection) => {
      if (connection === 3) {
        gate.endServer(1);
        await letGo(address);
      }
      if (connection === 4) other = await holdActing(address, testLog().log, { wait: false });
    });
    const taken: string[] = [];
    const acting = await holdActing(gate.address, testLog().log, {
      wait: false,
      events: { taken: () => taken.push('acting') },
    });
    try {
      gate.cutClient(1);
      await soon(() => other !== null, 'the other jukecord acting');
      // Told as its next try fails, not once the five seconds it tries its own lock for are over.
      await soon(() => taken.length > 0, 'the jukecord told', 2500);
      assert.deepEqual(taken, ['acting']);
    } finally {
      await acting.release();
      await (other as DatabaseHold | null)?.release();
      gate.close();
    }
  });

  it('gives the running hold the server’s idle limit too: a session cut on the jukecord’s side lets a copy in', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no connection to cut',
  }, async () => {
    await db.open();
    const address = (await db.address()) as ServerAddress;
    const proxy = await halfProxy(address.host, address.port);
    const through: ServerAddress = { ...address, host: '127.0.0.1', port: proxy.port };
    try {
      const running = await holdDatabase(through, testLog().log, { silentForS: 3 });
      // Cut on its side, and gone: its session stays at the server, holding the database for a while.
      proxy.refuse();
      proxy.cutClients();
      await running.release();
      // A copy gets in once the server ended that session (it waited for TCP's own keepalive, hours by default).
      const until = Date.now() + 30_000;
      for (;;) {
        const copy = await takeDatabase(address).catch(() => null);
        if (copy) {
          await copy.release();
          break;
        }
        if (Date.now() > until) assert.fail('the session cut on the jukecord’s side still holds the database');
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    } finally {
      await proxy.close();
    }
  });

  it('takes two spellings of one database for one, as its server says it is: a second acting hold is refused there', {
    skip: db.kind === 'mysql' && 'a MySQL database is named as it is written (its server says the same name)',
  }, async () => {
    await db.open();
    const address = await db.address();
    // The same database written another way: a PostgreSQL schema in capitals (the server folds a name not quoted),
    // a SQLite file through a link to it.
    let other: DatabaseAddress;
    if (address.kind === 'sqlite') {
      const link = path.join(path.dirname(address.file), `the-same-${path.basename(address.file)}`);
      fs.symlinkSync(address.file, link);
      other = { kind: 'sqlite', file: link };
    } else {
      other = { ...address, schema: (address.schema ?? 'public').toUpperCase() } as DatabaseAddress;
    }
    const acting = await holdActing(address, testLog().log, { wait: false });
    try {
      // Another jukecord on the other spelling: refused, and so is a copy into it.
      await assert.rejects(holdActing(other, testLog().log, { wait: false }), ActingElsewhere);
      await assert.rejects(takeDatabase(other), StoreError);
    } finally {
      await acting.release();
    }
    // Given back: the other spelling acts on it now, and the first is refused in turn.
    const second = await holdActing(other, testLog().log, { wait: false });
    try {
      await assert.rejects(holdActing(address, testLog().log, { wait: false }), ActingElsewhere);
    } finally {
      await second.release();
    }
  });

  it('is not sure of its acting hold from the moment its database goes, and hears of another that took it within seconds of its return', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no connection to lose',
  }, async () => {
    await db.open();
    const address = (await db.address()) as ServerAddress;
    // The jukecord reaches its database through something that can act out the database restarting, for it alone.
    const proxy = await halfProxy(address.host, address.port);
    const through: ServerAddress = { ...address, host: '127.0.0.1', port: proxy.port };
    const taken: number[] = [];
    const { log, said } = testLog();
    const acting = await holdActing(through, log, { wait: false, events: { taken: () => taken.push(Date.now()) } });
    let other: DatabaseHold | null = null;
    // Whether it was ever sure from the moment its database went until it heard of the other.
    let sureMeanwhile = false;
    const watch = setInterval(() => {
      if (acting.sure()) sureMeanwhile = true;
    }, 20);
    try {
      assert.equal(acting.sure(), true);
      // The database restarts for this jukecord: its session ends (its lock let go), and it cannot reach it a while.
      proxy.down();
      sureMeanwhile = false;
      await soon(() => !acting.sure(), 'the hold not sure', 2000);
      sureMeanwhile = false;
      // Another jukecord waiting to act takes the database meanwhile (it reaches it: the database is up for it).
      other = await holdActing(address, testLog().log, { wait: true, retryMs: 100 });
      // Down for this one long enough that a hold tried again ever less often would come back long after.
      await new Promise((resolve) => setTimeout(resolve, 8000));
      const back = Date.now();
      proxy.up();
      await soon(() => taken.length > 0, 'told that another took it', 10_000);
      // Told within a few seconds of the database answering it again (it is tried every second)...
      assert.ok((taken[0] ?? 0) - back < 4000, `told ${(taken[0] ?? 0) - back} ms after the database was back`);
      // ...and never sure all the while: nothing it would write went in beside the other's.
      assert.equal(sureMeanwhile, false);
      assert.ok(said().some((line) => line.endsWith('nothing is written until it is taken again')));
    } finally {
      clearInterval(watch);
      await other?.release();
      await acting.release();
      await proxy.close();
    }
  });

  it('takes its lock found on another session for lost, as a pooler that hands statements to other sessions leaves it, and takes it back', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no session',
  }, async (t) => {
    await db.open();
    const address = (await db.address()) as ServerAddress;
    if (tlsOptions(address) !== null) return t.skip('a connection with TLS cannot be handed to another session here');
    // Between the jukecord and its database, a pooler of transactions (see tests/support/poolerproxy.ts).
    const pooler = await poolerProxy(address);
    const through: ServerAddress = { ...address, host: '127.0.0.1', port: pooler.port };
    const { log, said } = testLog();
    const taken: string[] = [];
    const acting = await holdActing(through, log, { wait: false, events: { taken: () => taken.push('acting') } });
    try {
      // Its statements go to another session now; the lock stays on the one it had, which the pooler keeps.
      await pooler.handOver();
      await soon(
        () => said().some((line) => line.includes('is not on its connection’s own session')),
        'the lock found on another session',
        5000,
      );
      // Taken back: the session it had is this jukecord's own, ended, and the lock had again.
      await soon(
        () => said().includes('this jukecord acts on the database alone again'),
        'the hold taken back',
        15_000,
      );
      assert.deepEqual(taken, []);
      await soon(() => acting.sure(), 'the hold sure again', 3000);
      await assert.rejects(holdActing(address, testLog().log, { wait: false }), ActingElsewhere);
    } finally {
      await acting.release();
      await pooler.close();
    }
  });

  it('takes no session for its own earlier one by its id alone: refused at once where another jukecord has that id', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no session',
  }, async () => {
    await db.open();
    const address = (await db.address()) as ServerAddress;
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jukecord-acting-'));
    try {
      // Another jukecord acts on the database; its record says which session holds its lock.
      const theirs = path.join(folder, 'theirs.json');
      const other = await holdActing(address, testLog().log, { wait: false, record: theirs });
      try {
        const record = JSON.parse(fs.readFileSync(theirs, 'utf8')) as { session: { id: number; since: unknown } };
        // This jukecord's record names a session of that id, as one of its own the server ended may have had it before
        // the server started again (MySQL and MariaDB count their ids from the start again): by the id alone, or from
        // a start of the server's before this one.
        for (const since of [null, 'a start of the server before this one']) {
          const ours = path.join(folder, 'ours.json');
          fs.writeFileSync(ours, JSON.stringify({ ...record, session: { id: record.session.id, since } }));
          const started = Date.now();
          await assert.rejects(
            holdActing(address, testLog().log, { wait: false, record: ours, events: { silentForS: 10 } }),
            ActingElsewhere,
          );
          // Refused at once, never waited for as its own (nor ended as its own, which would end the other's hold).
          assert.ok(Date.now() - started < 5000, `refused after ${Date.now() - started} ms`);
        }
        // The other jukecord's hold untouched: it still acts there.
        await assert.rejects(holdActing(address, testLog().log, { wait: false }), ActingElsewhere);
      } finally {
        await other.release();
      }
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('tells every share held by running services from a copy holding them: one more service waits, saying so', {
    skip: db.kind !== 'mysql' && 'shares of the running hold are counted on MySQL and MariaDB alone',
  }, async () => {
    await db.open();
    const address = await db.address();
    // As many services as there are shares, each its own (fewer than HOLDERS, the count a service is given here).
    const holders = 3;
    const services: DatabaseHold[] = [];
    for (let index = 0; index < holders; index += 1)
      services.push(await holdDatabase(address, testLog().log, { holders }));
    const { log, said } = testLog();
    const late = holdDatabase(address, log, { holders });
    try {
      await soon(
        () => said().some((line) => line.startsWith(`every one of the ${holders} services`)),
        'the wait for a service said',
      );
      // Never said as a copy under way, which there is none of.
      assert.ok(!said().some((line) => line.includes('jukecord db copy is copying')));
      // One stops: the one that waited goes on.
      await services.shift()?.release();
      const hold = await late;
      await hold.release();
      assert.ok(said().includes('a service of the database stopped; jukecord goes on starting'));
    } finally {
      for (const service of services) await service.release();
    }
  });

  it('keeps the server’s shorter idle limit on its sessions: one cut on the jukecord’s side is ended that much sooner', {
    skip: db.kind === 'sqlite' && 'a file’s lock has no session',
  }, async (t) => {
    await db.open();
    // A database whose server ends a session silent for 3 s.
    const quick = await quickIdleDatabase((await db.address()) as ServerAddress, await db.url(), 3);
    if (!quick) return t.skip('the test server’s user may not make a database of its own');
    const proxy = await halfProxy(quick.address.host, quick.address.port);
    const through: ServerAddress = { ...quick.address, host: '127.0.0.1', port: proxy.port };
    const { log, said } = testLog();
    const acting = await holdActing(through, log, { wait: false });
    try {
      // Kept past the server's limit: its checks are words within it.
      await new Promise((resolve) => setTimeout(resolve, 5000));
      assert.ok(!said().some((line) => line.includes('was lost with its connection')), said().join('\n'));
      // Cut on its side, and gone: the server ends that session once it has heard nothing on it for its own 3 s, not
      // the minute the hold asks for itself.
      proxy.refuse();
      proxy.cutClients();
      await acting.release();
      const until = Date.now() + 20_000;
      for (;;) {
        const next = await holdActing(quick.address, testLog().log, { wait: false }).catch(() => null);
        if (next) {
          await next.release();
          break;
        }
        if (Date.now() > until) assert.fail('the session cut on the jukecord’s side still holds the database');
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    } finally {
      await acting.release();
      await proxy.close();
      await quick.drop();
    }
  });
});

/**
 * The holds of a running jukecord on a server database (src/store/hold.ts), as tests reach them from outside: a hold's
 * connection cut as the database restarting or the network would, and its locks taken in that very moment by someone
 * else (a copy, another jukecord).
 */

import type { ServerAddress } from '../../src/store/address.ts';
import { holdLocks } from '../../src/store/hold.ts';

// How long a lock asked for here may wait for the session that has it to end, and how long the cut waits for that ask
// to stand in the server's queue before it ends that session.
const TAKE_WAIT_S = 20;
const QUEUED_MS = 10_000;

// Waits for a check that asks the server, every 25 ms, for at most QUEUED_MS.
async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  const by = Date.now() + QUEUED_MS;
  while (!(await check())) {
    if (Date.now() > by) throw new Error(`the server never showed ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * Cuts the connection of whoever holds a hold of the database on its server, as the database restarting or the network
 * does to one service, and with `take` takes its locks in that very moment, as a copy (the running hold) or another
 * jukecord (the acting one) that came in just then: what the service finds as it takes its hold again. The connections
 * that took them, given back by its end; none without `take`.
 *
 * The locks are asked for before the cut, each on a connection of its own, and the cut waits until the server shows the
 * ask waiting behind the session that has the lock: the moment that session ends, the server gives the lock to the ask
 * that waited. Asked after the cut, the lock went to whichever came first, and a service that takes its hold again at
 * once came first now and then (on a busy runner, a copy that never got in).
 */
export async function cut(
  address: ServerAddress,
  hold: 'running' | 'acting',
  take: boolean,
): Promise<{ end(): Promise<void> } | null> {
  const locks = await holdLocks(address);
  const names = hold === 'acting' ? [locks.acting] : locks.running;
  if (address.kind === 'postgres') {
    const { default: pg } = await import('pg');
    const connect = async () => {
      const client = new pg.Client({
        host: address.host,
        port: address.port,
        user: address.user,
        ...(address.password === null ? {} : { password: address.password }),
        database: address.database,
      });
      await client.connect();
      return client;
    };
    // The connection that looks and cuts, and one for each lock asked for.
    const admin = await connect();
    const takers: InstanceType<typeof pg.Client>[] = [];
    // Their sessions, asked once at their start: a connection whose ask waits answers nothing else until it has the lock.
    const pids: number[] = [];
    const taken: Promise<unknown>[] = [];
    try {
      for (const name of names) {
        if (take) {
          const taker = await connect();
          takers.push(taker);
          const pid = Number((await taker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
          pids.push(pid);
          // Asked now; it waits behind the session that has the lock, or has it at once when nobody does.
          let got = false;
          taken.push(
            taker.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [name]).then(() => {
              got = true;
            }),
          );
          // In the queue (or granted) before the cut: a waiting ask is a lock row of its session not granted yet.
          await until(async () => {
            if (got) return true;
            const rows = await admin.query(
              `SELECT count(*)::int AS n FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND NOT granted`,
              [pid],
            );
            return Number(rows.rows[0]?.n) > 0;
          }, `the lock ${name} asked for`);
        }
        // The sessions that hold the lock, by its key (a 64-bit key is the lock's class and object numbers together),
        // but the ones asking here.
        await admin.query(
          `SELECT pg_terminate_backend(pid) FROM pg_locks
            WHERE locktype = 'advisory' AND granted AND pid <> pg_backend_pid()
              AND NOT (pid = ANY($2::int[]))
              AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)`,
          [name, pids],
        );
      }
      // Each ask has its lock now, the cut session's gone.
      await Promise.all(taken);
    } finally {
      await admin.end();
    }
    if (take) return { end: async () => void (await Promise.all(takers.map((taker) => taker.end()))) };
    return null;
  }
  const { default: mysql } = await import('mysql2/promise');
  const connect = () =>
    mysql.createConnection({
      host: address.host,
      port: address.port,
      user: address.user,
      ...(address.password === null ? {} : { password: address.password }),
      database: address.database,
    });
  const admin = await connect();
  const takers: Awaited<ReturnType<typeof connect>>[] = [];
  const taken: Promise<unknown>[] = [];
  // The sessions that hold the names: ended by the server once every ask stands behind them.
  const holders = new Set<number>();
  try {
    for (const name of names) {
      const [rows] = await admin.query('SELECT IS_USED_LOCK(?) AS id', [name]);
      const id = Number((rows as { id?: unknown }[])[0]?.id);
      if (id > 0) holders.add(id);
      if (!take) continue;
      const taker = await connect();
      takers.push(taker);
      const [mine] = await taker.query('SELECT CONNECTION_ID() AS id');
      const self = Number((mine as { id?: unknown }[])[0]?.id);
      // Asked now; it waits behind the session that has the name, or has it at once when nobody does.
      let got = false;
      taken.push(
        taker.query('SELECT GET_LOCK(?, ?) AS got', [name, TAKE_WAIT_S]).then(([answer]) => {
          got = true;
          if (Number((answer as { got?: unknown }[])[0]?.got) !== 1) throw new Error(`the lock ${name} was not had`);
        }),
      );
      // Waiting for the name before the cut: its session's state says so (MySQL and MariaDB both say "User lock").
      if (id > 0)
        await until(async () => {
          if (got) return true;
          const [state] = await admin.query(
            "SELECT COUNT(*) AS n FROM information_schema.PROCESSLIST WHERE ID = ? AND STATE LIKE '%lock%'",
            [self],
          );
          return Number((state as { n?: unknown }[])[0]?.n) > 0;
        }, `the lock ${name} asked for`);
    }
    // The connections that hold them, ended by the server; each name goes to the ask that waited for it.
    for (const id of holders) await admin.query(`KILL ${id}`);
    await Promise.all(taken);
  } finally {
    await admin.end();
  }
  if (take) return { end: async () => void (await Promise.all(takers.map((taker) => taker.end()))) };
  return null;
}

/**
 * Waits until nobody has the acting hold of the database any more, as its server says it: a session that ended lets its
 * lock go a moment after its connection closed.
 */
export async function letGo(address: ServerAddress): Promise<void> {
  const { acting } = await holdLocks(address);
  if (address.kind === 'postgres') {
    const { default: pg } = await import('pg');
    const client = new pg.Client({
      host: address.host,
      port: address.port,
      user: address.user,
      ...(address.password === null ? {} : { password: address.password }),
      database: address.database,
    });
    await client.connect();
    try {
      await until(async () => {
        const rows = await client.query(
          `SELECT count(*)::int AS n FROM pg_locks
            WHERE locktype = 'advisory' AND granted
              AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)`,
          [acting],
        );
        return Number(rows.rows[0]?.n) === 0;
      }, 'the acting hold let go');
    } finally {
      await client.end();
    }
    return;
  }
  const { default: mysql } = await import('mysql2/promise');
  const connection = await mysql.createConnection({
    host: address.host,
    port: address.port,
    user: address.user,
    ...(address.password === null ? {} : { password: address.password }),
    database: address.database,
  });
  try {
    await until(async () => {
      const [rows] = await connection.query('SELECT IS_USED_LOCK(?) AS id', [acting]);
      return !(Number((rows as { id?: unknown }[])[0]?.id) > 0);
    }, 'the acting hold let go');
  } finally {
    await connection.end();
  }
}

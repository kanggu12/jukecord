/**
 * The holds of a running jukecord on a server database (src/store/hold.ts), as tests reach them from outside: a hold's
 * connection cut as the database restarting or the network would, and its locks taken in that very moment by someone
 * else (a copy, another jukecord).
 */

import type { ServerAddress } from '../../src/store/address.ts';
import { holdLocks } from '../../src/store/hold.ts';

/**
 * Cuts the connection of whoever holds a hold of the database on its server, as the database restarting or the network
 * does to one service, and with `take` takes its locks in that very moment, as a copy (the running hold) or another
 * jukecord (the acting one) that came in just then: what the service finds as it takes its hold again. The connection
 * that took them, given back by its end; none without `take`.
 */
export async function cut(
  address: ServerAddress,
  hold: 'running' | 'acting',
  take: boolean,
): Promise<{ end(): Promise<void> } | null> {
  const locks = holdLocks(address);
  const names = hold === 'acting' ? [locks.acting] : locks.running;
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
    for (const name of names) {
      // The sessions that hold the lock, by its key (a 64-bit key is the lock's class and object numbers together).
      await client.query(
        `SELECT pg_terminate_backend(pid) FROM pg_locks
          WHERE locktype = 'advisory' AND granted AND pid <> pg_backend_pid()
            AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)`,
        [name],
      );
      // Waits for the cut session to let go, then has it, before the service's next connection can ask.
      if (take) await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [name]);
    }
    if (take) return { end: () => client.end() };
    await client.end();
    return null;
  }
  const { default: mysql } = await import('mysql2/promise');
  const connection = await mysql.createConnection({
    host: address.host,
    port: address.port,
    user: address.user,
    ...(address.password === null ? {} : { password: address.password }),
    database: address.database,
  });
  // The names nobody holds, had first: the service taking its hold again finds none of them free.
  const holders = new Map<string, number>();
  for (const name of names) {
    const [rows] = await connection.query('SELECT IS_USED_LOCK(?) AS id', [name]);
    const id = Number((rows as { id?: unknown }[])[0]?.id);
    if (id > 0) holders.set(name, id);
    else if (take) await connection.query('SELECT GET_LOCK(?, 0) AS got', [name]);
  }
  // The connections that hold the others, ended by the server; and those names, each as soon as it lets go of it.
  for (const id of new Set(holders.values())) await connection.query(`KILL ${id}`);
  if (take) for (const name of holders.keys()) await connection.query('SELECT GET_LOCK(?, 10) AS got', [name]);
  if (take) return { end: () => connection.end() };
  await connection.end();
  return null;
}

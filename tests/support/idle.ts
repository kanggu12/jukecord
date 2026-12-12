/**
 * A database of a test's own, on a server of JUKECORD_TEST_DATABASES, whose server ends a session it has heard nothing
 * on for a few seconds, as a host that set a short idle limit has it: PostgreSQL's idle_session_timeout set on the
 * database, MySQL's and MariaDB's wait_timeout given to a user of the test's own as it logs in (init_connect, which the
 * server runs for every user but its administrators, and here sets the limit for that one user alone). Nothing of it
 * reaches another test running at the same time: the database and the user are this test's, and every other test's
 * connections (the server's administrator's, as JUKECORD_TEST_DATABASES gives it) keep the server's limit.
 *
 * Null where the test server's user may not make a database (a server set up for the store's tests alone): the test
 * that needs one says so and is skipped.
 */
import type { ServerAddress } from '../../src/store/address.ts';
import { mysqlConnection } from '../../src/store/mysql.ts';

/** A database whose server ends a silent session soon, and how to reach it. */
export interface QuickIdle {
  /** Its address, as the holds and the store take it. */
  readonly address: ServerAddress;
  /** The same written out, as JUKECORD_DATABASE_URL takes it (with its password). */
  readonly url: string;
  /** Drops the database (and its user), ending whatever session is left on it. */
  drop(): Promise<void>;
}

// How many this process has made: each name is its own.
let made = 0;

// The password of the user made for a MySQL or MariaDB one: a throwaway user of a throwaway database.
const PASSWORD = 'quick-idle-test';

/**
 * Makes one on the server of `address` (the test's database, by its administrator; `url` the same written out) whose
 * server ends a session silent for `seconds`.
 */
export async function quickIdleDatabase(
  address: ServerAddress,
  url: string,
  seconds: number,
): Promise<QuickIdle | null> {
  made += 1;
  const name = `jkt_idle_${process.pid}_${made}`;
  // The test's URL with the new database in its place (and no schema: the database's own default).
  const written = new URL(url);
  written.pathname = `/${name}`;
  written.searchParams.delete('schema');
  if (address.kind === 'postgres') {
    const { default: pg } = await import('pg');
    // The administrator's connection, to the test's database (a database is made from any).
    const admin = async () => {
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
    const client = await admin();
    try {
      await client.query(`CREATE DATABASE ${name}`);
      await client.query(`ALTER DATABASE ${name} SET idle_session_timeout = '${seconds}s'`);
    } catch {
      // Not allowed to (or the server is older than PostgreSQL 14, which has no such limit).
      await client.query(`DROP DATABASE IF EXISTS ${name}`).catch(() => {});
      return null;
    } finally {
      await client.end();
    }
    return {
      address: { ...address, database: name, schema: null },
      url: written.href,
      drop: async () => {
        const again = await admin();
        try {
          // Whatever session is still on it ends with it.
          await again.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        } finally {
          await again.end();
        }
      },
    };
  }
  const { default: mysql } = await import('mysql2/promise');
  const admin = () => mysql.createConnection(mysqlConnection(address, null));
  const connection = await admin();
  // The limit for this user alone: every other login keeps its own.
  // (A whole number: MySQL 8.4 refuses the type IF() gives otherwise, and the login with it.)
  const limit = `SET SESSION wait_timeout = CAST(IF(SUBSTRING_INDEX(USER(), '@', 1) = '${name}', ${seconds}, @@session.wait_timeout) AS UNSIGNED)`;
  // Changes what the server runs for each login, which is one setting for all the test files that run at once: read and
  // written under a lock of the server's, so that none writes over what another put there in between.
  const changeLogins = async (on: typeof connection, change: (was: string) => string) => {
    await on.query("SELECT GET_LOCK('jkt_init_connect', 30)");
    try {
      const [rows] = await on.query('SELECT @@global.init_connect AS was');
      await on.query('SET GLOBAL init_connect = ?', [change(String((rows as { was?: unknown }[])[0]?.was ?? ''))]);
    } finally {
      await on.query("SELECT RELEASE_LOCK('jkt_init_connect')");
    }
  };
  try {
    await connection.query(`CREATE DATABASE ${name}`);
    await connection.query(`CREATE USER '${name}'@'%' IDENTIFIED BY '${PASSWORD}'`);
    await connection.query(`GRANT ALL ON ${name}.* TO '${name}'@'%'`);
    // Run after whatever the server ran for each login before (its own, or another test's limit).
    await changeLogins(connection, (was) => (was ? `${was};${limit}` : limit));
  } catch {
    // Not allowed to: what was made goes again.
    await connection.query(`DROP USER IF EXISTS '${name}'@'%'`).catch(() => {});
    await connection.query(`DROP DATABASE IF EXISTS ${name}`).catch(() => {});
    await connection.end();
    return null;
  }
  await connection.end();
  written.username = name;
  written.password = PASSWORD;
  return {
    address: { ...address, database: name, user: name, password: PASSWORD },
    url: written.href,
    drop: async () => {
      const again = await admin();
      try {
        // Its own limit alone is taken out again: another test's, put there since, stays until that test is over.
        await changeLogins(again, (was) => was.replace(`;${limit}`, '').replace(limit, '').replace(/^;/, ''));
        // Its sessions ended first: a user's are not ended by its removal.
        const [sessions] = await again.query('SELECT ID AS id FROM information_schema.PROCESSLIST WHERE USER = ?', [
          name,
        ]);
        for (const session of sessions as { id: number }[])
          await again.query(`KILL ${Number(session.id)}`).catch(() => {});
        await again.query(`DROP USER IF EXISTS '${name}'@'%'`);
        await again.query(`DROP DATABASE IF EXISTS ${name}`);
      } finally {
        await again.end();
      }
    },
  };
}

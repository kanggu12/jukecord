/**
 * A database server that jukecord can reach but not use, said in one sentence with what to do (src/store/refusals.ts,
 * src/store/postgres.ts), on each server of JUKECORD_TEST_DATABASES: a user that may not make tables (on PostgreSQL 15
 * and newer, the usual user a DBA hands out, without CREATE on public) ended the start on a stack trace, and a database
 * in LATIN1 was said to be one jukecord "cannot reach".
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { parseDatabaseAddress, type ServerAddress } from '../../src/store/address.ts';
import { MysqlExecutor } from '../../src/store/mysql.ts';
import { openStore } from '../../src/store/open.ts';
import { PostgresExecutor } from '../../src/store/postgres.ts';
import { type SqlExecutor, StoreError } from '../../src/store/sql.ts';

// The servers the tests may use, as databases.ts reads them (an administering user: PostgreSQL's owner, MySQL's root).
const SERVERS = (process.env.JUKECORD_TEST_DATABASES ?? '')
  .split(/\s+/)
  .filter(Boolean)
  .map((url) => parseDatabaseAddress(url, '/') as ServerAddress);

// What each test leaves to drop, with the administering connections, once the file's tests are done.
const dropping: (() => Promise<void>)[] = [];
after(async () => {
  for (const drop of dropping.splice(0).reverse()) await drop().catch(() => {});
});

// An administering connection to a server.
async function admin(address: ServerAddress): Promise<SqlExecutor> {
  const sql =
    address.kind === 'postgres'
      ? await PostgresExecutor.open(address, { pool: 2 })
      : await MysqlExecutor.open(address, { pool: 2 });
  dropping.push(() => sql.close());
  return sql;
}

// Names of this process's own, so two runs on one server do not meet.
const own = (what: string) => `jkt_${what}_${process.pid}`;

for (const server of SERVERS) {
  describe(`a database jukecord may not use (${server.kind} ${server.host}:${server.port})`, () => {
    it('says a user that may not make tables, with the statement that gives the right', async () => {
      const root = await admin(server);
      const user = own('limited');
      const password = 'not-a-real-password';
      let address: ServerAddress;
      if (server.kind === 'postgres') {
        // A schema the user may use but not make anything in: what PostgreSQL 15 and newer give a user on public of a
        // database it does not own.
        const schema = own('noright');
        await root.exec(`CREATE ROLE ${user} LOGIN PASSWORD '${password}'`);
        dropping.push(() => root.exec(`DROP ROLE IF EXISTS ${user}`));
        await root.exec(`CREATE SCHEMA ${schema}`);
        dropping.push(() => root.exec(`DROP SCHEMA IF EXISTS ${schema} CASCADE`));
        await root.exec(`GRANT USAGE ON SCHEMA ${schema} TO ${user}`);
        address = { ...server, user, password, schema };
      } else {
        // A database the user may read and nothing else.
        const database = own('noright');
        await root.exec(`CREATE DATABASE ${database}`);
        dropping.push(() => root.exec(`DROP DATABASE IF EXISTS ${database}`));
        await root.exec(`CREATE USER '${user}'@'%' IDENTIFIED BY '${password}'`);
        dropping.push(() => root.exec(`DROP USER IF EXISTS '${user}'@'%'`));
        await root.exec(`GRANT SELECT ON ${database}.* TO '${user}'@'%'`);
        address = { ...server, user, password, database };
      }
      await assert.rejects(openStore(address, { waitMs: 0, pool: 1 }), (error) => {
        assert.ok(error instanceof StoreError, String(error));
        assert.match(
          error.message,
          server.kind === 'postgres'
            ? new RegExp(
                `^the user ${user} may not make jukecord's tables in schema ${address.schema} of database ${server.database} \\(.+\\): make it the database's owner \\(ALTER DATABASE ${server.database} OWNER TO ${user}\\)$`,
              )
            : new RegExp(
                `^the user ${user} may not make jukecord's tables in database ${address.database} \\(.+\\): give it every right on it \\(GRANT ALL PRIVILEGES ON ${address.database}\\.\\* TO '${user}'@'%'\\)$`,
              ),
        );
        return true;
      });
    });

    it('says a PostgreSQL database in LATIN1 cannot be used, not that it cannot be reached', {
      skip: server.kind !== 'postgres' && 'PostgreSQL alone has a database encoding of its own',
    }, async () => {
      const root = await admin(server);
      const database = own('latin');
      await root.exec(`CREATE DATABASE ${database} ENCODING 'LATIN1' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0`);
      dropping.push(() => root.exec(`DROP DATABASE IF EXISTS ${database}`));
      await assert.rejects(
        openStore({ ...server, database, schema: null }, { waitMs: 0, pool: 1 }),
        (error) =>
          error instanceof StoreError &&
          error.message === `the database "${database}" is in LATIN1, not UTF8; make it with ENCODING 'UTF8'`,
      );
    });
  });
}

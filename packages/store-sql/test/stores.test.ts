import { afterAll, describe, expect, it } from 'vitest';
import { runStoreConformance } from '@payments-kit/core/testing';
import { createSqlStore, fromMysql2, fromPg, fromSqlite, getSchemaSql, migrate } from '../src/index';

// node:sqlite has no unprefixed name, which bundlers can mishandle; load it at runtime.
const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');

// SQLite: always runs (built into Node).
describe('sqlite', () => {
  runStoreConformance({
    create: async () => {
      const executor = fromSqlite(new DatabaseSync(':memory:'));
      await migrate(executor, 'sqlite');
      return createSqlStore({ executor, dialect: 'sqlite' });
    },
    test: { describe, it, expect },
  });
});

const uniquePrefix = () => `t${Math.random().toString(36).slice(2, 8)}_`;

// Postgres: set TEST_POSTGRES_URL=postgres://user:pass@localhost:5432/db
if (process.env.TEST_POSTGRES_URL) {
  const { default: pg } = await import('pg');
  describe('postgres', () => {
    const pool = new pg.Pool({ connectionString: process.env.TEST_POSTGRES_URL, max: 20 });
    const prefixes: string[] = [];
    afterAll(async () => {
      for (const p of prefixes) await pool.query(`DROP TABLE IF EXISTS ${p}payments, ${p}payment_events`);
      await pool.end();
    });
    runStoreConformance({
      create: async () => {
        const tablePrefix = uniquePrefix();
        prefixes.push(tablePrefix);
        const executor = fromPg(pool);
        await migrate(executor, 'postgres', tablePrefix);
        return createSqlStore({ executor, dialect: 'postgres', tablePrefix });
      },
      test: { describe, it, expect },
    });
  });
}

// MySQL / MariaDB: set TEST_MYSQL_URL=mysql://user:pass@localhost:3306/db
if (process.env.TEST_MYSQL_URL) {
  const mysql = await import('mysql2/promise');
  describe('mysql', () => {
    const url = new URL(process.env.TEST_MYSQL_URL!);
    // MySQL 8 auth needs the server's RSA key. Fetching it without TLS is only acceptable for a
    // local throwaway test database, so allow it for localhost and nothing else.
    const local = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
    const pool = mysql.createPool({
      uri: process.env.TEST_MYSQL_URL!,
      connectionLimit: 20,
      ...(local && { allowPublicKeyRetrieval: true }),
    });
    const prefixes: string[] = [];
    afterAll(async () => {
      for (const p of prefixes) await pool.query(`DROP TABLE IF EXISTS ${p}payments, ${p}payment_events`);
      await pool.end();
    });
    runStoreConformance({
      create: async () => {
        const tablePrefix = uniquePrefix();
        prefixes.push(tablePrefix);
        const executor = fromMysql2(pool);
        await migrate(executor, 'mysql', tablePrefix);
        return createSqlStore({ executor, dialect: 'mysql', tablePrefix });
      },
      test: { describe, it, expect },
    });
  });
}

describe('schema', () => {
  it('rejects unsafe table prefixes', () => {
    expect(() => getSchemaSql('sqlite', 'x; DROP TABLE y;--')).toThrow(/tablePrefix/);
  });
});

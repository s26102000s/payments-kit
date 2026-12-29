# @payments-kit/store-sql

Production storage for `@payments-kit/core` on any SQL database. You pass a tiny executor
(two functions); this package has **no** database driver dependency.

```sh
npm install @payments-kit/store-sql
# plus your driver: pg, mysql2, better-sqlite3 (or node:sqlite built into Node 22+)
```

## PostgreSQL

```js
import pg from 'pg';
import { createSqlStore, fromPg, migrate } from '@payments-kit/store-sql';

const executor = fromPg(new pg.Pool({ connectionString: process.env.DATABASE_URL }));
await migrate(executor, 'postgres');                       // creates tables + index; safe to re-run
const store = createSqlStore({ executor, dialect: 'postgres' });

const payments = createPayments({ providers: [...], store });
```

## MySQL / MariaDB

```js
import mysql from 'mysql2/promise';
const executor = fromMysql2(mysql.createPool(process.env.DATABASE_URL));
await migrate(executor, 'mysql');
const store = createSqlStore({ executor, dialect: 'mysql' });
```

MySQL 8 with its default authentication needs TLS (or `allowPublicKeyRetrieval` on trusted local networks only).

## SQLite

```js
import { DatabaseSync } from 'node:sqlite';               // or: import Database from 'better-sqlite3'
const executor = fromSqlite(new DatabaseSync('payments.db'));
await migrate(executor, 'sqlite');
const store = createSqlStore({ executor, dialect: 'sqlite' });
```

## Any other SQL database

Write an executor. SQL uses `?` placeholders; `changes` is the affected row count.

```ts
import type { SqlExecutor } from '@payments-kit/store-sql';

const executor: SqlExecutor = {
  async run(sql, params) { const r = await db.execute(sql, params); return { changes: r.rowCount }; },
  async all(sql, params) { return (await db.query(sql, params)).rows; },
};
```

Pick the closest dialect. Then run `runStoreConformance` from `@payments-kit/core/testing` against it.

## Options and helpers

| | |
|---|---|
| `createSqlStore({ executor, dialect, tablePrefix? })` | `tablePrefix` e.g. `'billing_'` (letters, digits, `_`). |
| `migrate(executor, dialect, tablePrefix?)` | `CREATE TABLE IF NOT EXISTS` for both tables and the reconciliation index. |
| `getSchemaSql(dialect, tablePrefix?)` | The DDL as strings, for Prisma / Knex / Flyway / your own migrations. |
| `fromPg(pool)`, `fromMysql2(pool)`, `fromSqlite(db)` | Ready-made executors. |

Tables: `payments` (unique on `(provider_id, idempotency_key)` and `(provider_id, provider_payment_id)`,
index on `(status, updated_at)`) and `payment_events` (primary key `(provider_id, event_id)`).

Atomicity comes from those constraints and versioned `UPDATE ... WHERE version = ?`, so it is safe across many
servers. Verified with the concurrency conformance suite on SQLite, PostgreSQL 17 and MySQL 8.

## More packages

This package is part of **payments-kit**. See all packages in the [@payments-kit organization on npm](https://www.npmjs.com/org/payments-kit).

## Source code and contributing

Source: [github.com/s26102000s/payments-kit](https://github.com/s26102000s/payments-kit). Bug reports,
gateway requests and verification reports from real test accounts are welcome; see
[CONTRIBUTING.md](https://github.com/s26102000s/payments-kit/blob/main/CONTRIBUTING.md). Security issues:
[report privately](https://github.com/s26102000s/payments-kit/security/advisories/new).
Licensed under MIT OR Apache-2.0 (see the license files in this package).
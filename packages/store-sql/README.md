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

## The payments-kit family

Browse every package: [npmjs.com/org/payments-kit](https://www.npmjs.com/org/payments-kit)

| Package | Runs on | What it does |
|---|---|---|
| [@payments-kit/core](https://www.npmjs.com/package/@payments-kit/core) | server | Provider contract, enable/disable per request, statuses, idempotency, webhooks, reconciliation |
| [@payments-kit/server](https://www.npmjs.com/package/@payments-kit/server) | server | HTTP routes with your own authentication; Express, Next.js, Hono, Bun, Workers |
| [@payments-kit/provider-stripe](https://www.npmjs.com/package/@payments-kit/provider-stripe) | server | Stripe adapter (PaymentIntents, capture, refunds, webhooks) |
| [@payments-kit/provider-razorpay](https://www.npmjs.com/package/@payments-kit/provider-razorpay) | server | Razorpay adapter (Orders, UPI, cards, capture, refunds, webhooks) |
| [@payments-kit/provider-mock](https://www.npmjs.com/package/@payments-kit/provider-mock) | server | Fake gateway for development and tests |
| [@payments-kit/store-sql](https://www.npmjs.com/package/@payments-kit/store-sql) | server | Storage on PostgreSQL, MySQL, SQLite or any SQL database |
| [@payments-kit/client](https://www.npmjs.com/package/@payments-kit/client) | browser | Browser SDK, no secrets, works with any framework |
| [@payments-kit/react](https://www.npmjs.com/package/@payments-kit/react) | browser | React hooks on top of the client |

### Which packages do I need?

| You want | Backend | Frontend |
|---|---|---|
| Stripe with React | `core` `server` `provider-stripe` `store-sql` + `stripe` | `client` `react` + `@stripe/stripe-js` |
| Razorpay (UPI, cards) with any framework | `core` `server` `provider-razorpay` `store-sql` | `client` + Razorpay Checkout script |
| Several gateways, chosen per country or tenant | `core` `server` + one `provider-*` each | `client` (+ `react`) |
| Your own gateway | `core` `server` + your adapter (see the `core` README) | `client` |
| Tests and demos | add `provider-mock` | n/a |

Every package name is `@payments-kit/<name>`. Install only what you use.
## Source code

The source repository (github.com/s26102000s/payments-kit) is **private** for now, so the Repository, Homepage and
Issues links on this page are not publicly accessible yet. The published package contains everything needed to use it,
including type definitions. Licensed under MIT OR Apache-2.0 (see the license files in this package).

# payments-kit

[![CI](https://github.com/s26102000s/payments-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/s26102000s/payments-kit/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@payments-kit/core?label=%40payments-kit%2Fcore)](https://www.npmjs.com/package/@payments-kit/core)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](#license)
[![Live demo](https://img.shields.io/badge/demo-test%20mode-brightgreen)](https://payments-kit-demo.onrender.com)

Pluggable payment gateways for Node. A small core, one adapter per gateway, and a separate browser SDK.
Secrets stay on the server. Works from TypeScript and plain JavaScript (ESM and CommonJS).

**Live demo (test mode):** [payments-kit-demo.onrender.com](https://payments-kit-demo.onrender.com). Try the mock,
Razorpay and Stripe gateways, with a live feed of webhooks, ignored duplicates and stale updates. It runs on Render's free tier, so the first visit
after idle time takes about a minute. Source in [examples/demo](examples/demo).

## Packages

| Package | Runs on | Purpose |
|---|---|---|
| `@payments-kit/core` | server | Provider contract, registry, enable/disable, normalized statuses, idempotency, webhook dedupe, store interface |
| `@payments-kit/provider-stripe` | server | Stripe adapter (PaymentIntents, capture, cancel, refund, webhooks) |
| `@payments-kit/provider-razorpay` | server | Razorpay adapter (Orders, capture, refund, webhooks), no SDK dependency |
| `@payments-kit/provider-mock` | server | In-memory gateway for development and tests |
| `@payments-kit/store-sql` | server | `PaymentStore` for any SQL database (Postgres, MySQL, SQLite) through a tiny executor interface |
| `@payments-kit/server` | server | Web-standard `Request`/`Response` handler with pluggable authentication, plus `/node` adapter for Node http and Express |
| `@payments-kit/client` | browser | Fetch-based SDK, zero dependencies, no secrets |
| `@payments-kit/react` | browser | `PaymentsProvider`, `usePaymentMethods`, `useCreatePayment`, `usePaymentsClient` |

Install only what you use. Unused gateways add no code.

## Gateway status

"Verified" means run against the gateway's real test mode, not only against fakes.

| Gateway | Create / pay | Webhooks | Capture | Refunds | `sync()` | Status |
|---|---|---|---|---|---|---|
| Stripe | Verified (API + browser) | Verified | Verified | Verified | Verified | **Verified** |
| Razorpay | Verified (API + browser) | Verified | Tested with fakes | Verified (partial and full) | Verified | **Verified** |
| Mock | n/a (in memory) | Simulated | Yes | Yes | Yes | For tests and demos |
| PhonePe, Paytm, Cashfree, PayU, BillDesk | Not built yet | | | | | [Request one](https://github.com/s26102000s/payments-kit/issues/new/choose) or build it with the provider contract |

**Docs:** each package has its own README (linked in the table below), and [docs/recipes.md](docs/recipes.md)
shows full combinations: Express + Stripe + Postgres + React, Next.js + Razorpay + MySQL, several gateways
chosen per request, your own gateway, your own database (incl. MongoDB and Cloudflare D1), CommonJS, edge
runtimes, and testing.

| README | |
|---|---|
| [core](packages/core/README.md) | API, statuses, errors, reconciliation, custom gateways, conformance suites |
| [server](packages/server/README.md) | Routes, auth, rate limiting, Express / Next.js / Hono / Bun / Workers |
| [provider-stripe](packages/provider-stripe/README.md) · [provider-razorpay](packages/provider-razorpay/README.md) · [provider-mock](packages/provider-mock/README.md) | Gateway setup, webhooks, mapping |
| [store-sql](packages/store-sql/README.md) | Postgres, MySQL, SQLite, any SQL via an executor |
| [client](packages/client/README.md) · [react](packages/react/README.md) | Browser SDK, Stripe Elements and Razorpay Checkout hand-off, hooks |

## Server

```js
import { createPayments } from '@payments-kit/core';
import { stripeProvider } from '@payments-kit/provider-stripe';
import { createPaymentsHandler } from '@payments-kit/server';
import { toNodeListener } from '@payments-kit/server/node';

const payments = createPayments({
  providers: [
    stripeProvider({
      secretKey: process.env.STRIPE_SECRET_KEY,
      webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
      publishableKey: process.env.STRIPE_PUBLISHABLE_KEY,
    }),
  ],
  enabled: ['stripe'], // or (providerId, ctx) => boolean for per-country / per-tenant rules
  // store: yourDatabaseStore,  // implement PaymentStore; the default is in-memory
});

const handler = createPaymentsHandler({
  payments,
  authenticate: bearerAuth((token) => verifyMyJwt(token)), // your method, see "Authentication" below
  // The server decides the amount. Never trust one sent by the browser.
  resolveIntent: async ({ body, principal }) => {
    const order = await db.orders.get(body.orderId, principal.id);
    return { amount: order.totalMinor, currency: order.currency, orderId: order.id };
  },
});

app.use('/payments', toNodeListener(handler)); // Express: mount BEFORE express.json()
// Next.js / Bun / Deno / Workers: export `handler` directly (Request -> Response)
```

Routes: `GET /methods`, `POST /intents`, `GET /intents/:id`, `POST /webhooks/:provider`.

## Authentication and access control

You choose the method. The handler never assumes one, and it refuses to start unless you pass
`authenticate` or explicitly set `allowAnonymous: true`.

```js
// Bearer token / JWT / session id
authenticate: bearerAuth(async (token) => {
  const claims = await verifyJwt(token);           // your JWT library
  return claims ? { id: claims.sub } : null;
}),
// API key header (service to service)
authenticate: apiKeyAuth((key) => keys.get(key) ?? null),
// Cookie session, mTLS, anything: any function (Request) => Principal | null
authenticate: async (request) => getSessionUser(request.headers.get('cookie')),
```

- A **principal** is `{ id, ...anything }`. Payments are stamped with `owner = principal.id`.
- By default only the owner can read a payment. Others get `404`, so ids cannot be probed.
- Override with `authorize({ action, principal, request, providerId?, payment? })` where `action` is
  `methods.list`, `intent.create` or `intent.read`. Return `false` to deny (403, or 404 for reads).
- `rateLimit({ action, principal, request })` returning `false` gives `429`. Plug in any limiter.
- Idempotency keys are namespaced per principal, so one user cannot replay another user's key.
- **Webhooks skip `authenticate`.** The gateway's signature is their credential.
- Cookie-based auth needs CSRF protection on `POST /intents`. That belongs to your app.

## Storage (any database)

The default store is in memory. For production, pick a store:

```js
import { createSqlStore, fromPg, migrate } from '@payments-kit/store-sql';
import pg from 'pg';

const executor = fromPg(new pg.Pool({ connectionString: process.env.DATABASE_URL }));
await migrate(executor, 'postgres');            // creates 2 tables; safe to re-run
const store = createSqlStore({ executor, dialect: 'postgres' });
createPayments({ providers: [...], store });
```

| Database | Adapter | Dialect |
|---|---|---|
| PostgreSQL (and compatible) | `fromPg(pool)` | `'postgres'` |
| MySQL / MariaDB | `fromMysql2(pool)` | `'mysql'` |
| SQLite (node:sqlite, better-sqlite3) | `fromSqlite(db)` | `'sqlite'` |
| Any other SQL database | write a `SqlExecutor`: two functions, `run` and `all` | closest dialect |
| MongoDB, DynamoDB, Redis... | implement `PaymentStore` yourself | n/a |

`getSchemaSql(dialect, prefix)` returns the DDL if you prefer your own migration tool.

**Writing your own store.** Implement `PaymentStore` and prove it:

```ts
import { runStoreConformance } from '@payments-kit/core/testing';
runStoreConformance({ create: () => new MyStore(emptyDatabase()), test: { describe, it, expect } });
```

The suite checks the guarantees the core relies on, under concurrent callers: one record per idempotency key,
exactly one winner per versioned update, and an event marked processed exactly once. These need a database
constraint or conditional write, not read-then-write in your code.

## Browser

```js
import { createPaymentsClient } from '@payments-kit/client';

const client = createPaymentsClient({ baseUrl: '/api/payments' });
const methods = await client.listMethods();                       // only enabled ones, public config only
const payment = await client.createIntent({ providerId: 'stripe', orderId });
// payment.clientAction.clientSecret + publishableKey -> hand to Stripe.js / Elements
await client.waitForSettled(payment.id);                          // webhook-confirmed status
```

## React
```sh
npm install @payments-kit/client @payments-kit/react
```
```jsx
import { createPaymentsClient } from '@payments-kit/client';
import { PaymentsProvider, usePaymentMethods, useCreatePayment, usePaymentsClient } from '@payments-kit/react';

const client = createPaymentsClient({ baseUrl: '/api/payments' });

export const App = () => (
  <PaymentsProvider client={client}>
    <Checkout orderId="order_42" />
  </PaymentsProvider>
);

function Checkout({ orderId }) {
  const { methods, loading, error, reload } = usePaymentMethods();       // enabled methods from your server
  const { create, loading: creating, error: createError, reset } = useCreatePayment();
  const client = usePaymentsClient();                                    // for getPayment / waitForSettled

  if (loading) return <p>Loading…</p>;
  if (error) return <button onClick={reload}>Retry</button>;

  return methods.map((m) => (
    <button key={m.id} disabled={creating} onClick={async () => {
      const payment = await create({ providerId: m.id, orderId });
      // hand payment.clientAction to Stripe Elements / Razorpay Checkout here
      const settled = await client.waitForSettled(payment.id);           // webhook-confirmed status
      if (settled.status === 'failed') reset();                          // next attempt gets a new idempotency key
    }}>
      Pay with {m.displayName}
    </button>
  ));
}
```
| Hook | Returns | Notes |
|---|---|---|
| `PaymentsProvider` | n/a | Takes a `client` prop and makes it available to the hooks. |
| `usePaymentMethods()` | `{ methods, loading, error, reload }` | Loads the methods your server has enabled. |
| `useCreatePayment()` | `{ create, payment, loading, error, reset }` | Sends one idempotency key per attempt, so a double click or a retry after a network error never creates two payments. Call `reset()` after a failed payment to start a new attempt with a new key. |
| `usePaymentsClient()` | the client | Throws outside a `PaymentsProvider`. |

Try it live: the [`/react` demo](https://payments-kit-demo.onrender.com/react) runs the mock, Razorpay and Stripe
flows through these hooks (source in [examples/demo/react.html](examples/demo/react.html)). More in the
[react README](packages/react/README.md).

## Framework examples

Both run in CI against a fake Razorpay API, with real signed webhooks:

- [examples/express](examples/express): Express 5. Shows why the handler goes before `express.json()`, and the
  `express.raw()` fix when it can't.
- [examples/nextjs](examples/nextjs): Next.js App Router, with route handlers and a client component using the React hooks.

## Bring your own gateway

Implement `PaymentProvider` from `@payments-kit/core` and pass it in `providers`. Verify it with the conformance suite:

```ts
import { runProviderConformance } from '@payments-kit/core/testing';
runProviderConformance({ create: () => myGateway(), invalidWebhook, test: { describe, it, expect } });
```

## Behavior to know

- **Webhooks are the source of truth.** Signatures are verified over the raw body. Duplicate events are ignored, and out-of-order events cannot move a payment backwards.
- **Disabling a provider blocks new payments only.** Its webhooks still settle in-flight payments.
- **Amounts** are integers in minor units (cents, paise).
- **Idempotency:** send an `Idempotency-Key` header (the React hook does this) and retries return the same payment.
- **Persistence:** the default store is in-memory. Use a real `PaymentStore` in production, with a unique constraint on `(providerId, idempotencyKey)`.

## Operations

**Reconciliation** repairs payments whose webhooks were lost, by asking the gateway directly:

```js
import { startReconciler } from '@payments-kit/core';
const stop = startReconciler(payments, { intervalMs: 5 * 60_000 }); // long-running servers
// Serverless: call `await payments.reconcile()` from a scheduled job (cron) instead.
```

It syncs payments stuck in `pending`, `requires_action` or `processing` for 15+ minutes and gives up after 7 days
(all configurable). Running it on several servers is safe but unnecessary.

**Logging.** `log` on the handler gets one entry per request (`method`, route pattern, `status`, `durationMs`,
`principalId`, `providerId`, and for errors `errorCode` and `errorMessage`), with no headers, bodies, query strings
or ids. `errorMessage` is the message already sent to the client, so a misconfigured key shows up as
"Razorpay rejected the API credentials" instead of a bare `provider_error`. For anything else,
`redact(value)` from core masks secret-looking fields and known formats (`sk_…`, `whsec_…`, client secrets, Bearer tokens).
The library itself never logs.

**Rate limiting.** `rateLimit: createMemoryRateLimiter({ windowMs: 60_000, max: 60 })` limits per principal, else per
client IP. It is per process; for several servers, put Redis (or similar) behind the same `(ctx) => boolean` signature.
Webhooks are not limited by default.

## Gateway notes

| | Stripe | Razorpay |
|---|---|---|
| Our `providerPaymentId` | PaymentIntent id | Order id (one order, many attempts) |
| Browser gets | `clientSecret` + publishable key | `keyId` + `orderId` (`clientAction.type === 'custom'`) |
| Cancel | yes | no (Razorpay auto-refunds uncaptured payments; reported as `canceled`) |
| Idempotency at gateway | all writes | refunds (`X-Refund-Idempotency`); orders have none, but an order can never be paid twice |
| Local webhooks | `stripe listen` | needs a public HTTPS URL; Razorpay rejects localhost and ngrok |

A failed attempt is not final: both gateways let the customer retry, so `failed` can still become `authorized` or `captured`.

## Status and production checklist

Verified:
- Unit and integration tests (memory, SQLite, PostgreSQL 17, MySQL 8), lint, typecheck, ESM + CommonJS from plain JS.
- React hooks: unit tests for loading and errors, idempotency key reuse, and a new key after `reset()`.
- Stripe against real test mode: create, capture, cancel, partial/full refund, `sync()`, real signed webhook delivery
  through the Stripe CLI, duplicate delivery ignored, forged webhook rejected, and a Payment Element checkout in a
  browser on the public demo, settled by a real webhook.
- Publish dry run: tarballs contain only `dist`, the package README and `package.json`, `workspace:` ranges are
  rewritten, exports pass publint and are-the-types-wrong for `require`, `import` and bundlers.
- Razorpay against real test mode: order creation, idempotency, error mapping, Checkout payments (including a
  failed-then-retried order) settled through `reconcile()`, real signed webhook delivery on the public demo, and a
  partial then full refund through the real refund API.

Not verified yet:
- [ ] Framework mounts other than plain Node (Express, Next.js, Hono, Bun, Deno, Workers), MongoDB and D1 stores:
      documented in [docs/recipes.md](docs/recipes.md) as sketches.

Your app still owns: a real `authenticate`, a database store, HTTPS, CSRF protection for cookie sessions,
and admin routes for capture / refund behind your own authorization.

## Development

Node 26.15.1 (pinned for Volta in `package.json`, and in `.nvmrc`) and pnpm 10.

```
volta install pnpm@10      # needs VOLTA_FEATURE_PNPM=1
pnpm install
pnpm lint && pnpm build && pnpm typecheck && pnpm test
pnpm --filter example-node-js smoke
```

Database tests run when `TEST_POSTGRES_URL` / `TEST_MYSQL_URL` are set (CI sets both).

TypeScript is pinned to 6.x because tsup's `.d.ts` bundler does not support TypeScript 7 yet.

## Contributing

Issues, gateway requests, verification reports and pull requests are welcome. The maintainer reviews every
change and makes the final decision on what is merged; see [CONTRIBUTING.md](CONTRIBUTING.md),
[SECURITY.md](SECURITY.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

Licensed under either of

- Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE) or https://www.apache.org/licenses/LICENSE-2.0)
- MIT license ([LICENSE-MIT](LICENSE-MIT) or https://opensource.org/licenses/MIT)

at your option. Both are free for any use, including commercial and closed-source products.

Unless you explicitly state otherwise, any contribution you intentionally submit for inclusion in this project,
as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.

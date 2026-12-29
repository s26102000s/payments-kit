# Recipes: putting the packages together

## Which packages do I need?

| You want | Backend | Frontend |
|---|---|---|
| Stripe, React | `core` `server` `provider-stripe` `store-sql` + `stripe` | `client` `react` + `@stripe/stripe-js` |
| Razorpay, any framework | `core` `server` `provider-razorpay` `store-sql` | `client` + Razorpay Checkout script |
| Several gateways | `core` `server` + one `provider-*` per gateway | `client` (+ `react`) |
| Your own gateway | `core` `server` + your adapter | `client` |
| Your own database | `core` + your `PaymentStore` (or `store-sql` with your executor) | n/a |
| Backend only, own HTTP layer | `core` + `provider-*` (call `payments.*` and `handleWebhook` yourself) | n/a |
| Tests and demos | add `provider-mock` | n/a |

`@payments-kit/` is omitted above; every package is `@payments-kit/<name>`.

Status of each recipe: **Run** means it was executed in this repo; **Sketch** means it follows the documented
APIs but has not been run, so test it before relying on it.

---

## 1. Express + Stripe + PostgreSQL + React (Run)

The Express wiring runs in CI in [`examples/express`](../examples/express), with Razorpay and real signed
webhooks. Wiring is the same for every gateway. Stripe, PostgreSQL and the React hooks are tested on their own.

**Mount order matters.** Mount `toNodeListener(handler)` before `express.json()`. A JSON parser re-encodes the
body, the bytes no longer match the gateway's signature, and every genuine webhook is rejected with 400. If a
global parser must come first, give the payments path the raw bytes:

```js
app.use('/payments', express.raw({ type: '*/*' })); // before express.json()
app.use(express.json());
app.use('/payments', toNodeListener(handler));
```

Both the failure and this fix are covered by the example's test.

```js
// server.js
import express from 'express';
import pg from 'pg';
import { createPayments, startReconciler, redact } from '@payments-kit/core';
import { stripeProvider } from '@payments-kit/provider-stripe';
import { createSqlStore, fromPg, migrate } from '@payments-kit/store-sql';
import { createPaymentsHandler, bearerAuth, createMemoryRateLimiter } from '@payments-kit/server';
import { toNodeListener } from '@payments-kit/server/node';

const executor = fromPg(new pg.Pool({ connectionString: process.env.DATABASE_URL }));
await migrate(executor, 'postgres');

const payments = createPayments({
  providers: [stripeProvider({
    secretKey: process.env.STRIPE_SECRET_KEY,
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
    publishableKey: process.env.STRIPE_PUBLISHABLE_KEY,
  })],
  store: createSqlStore({ executor, dialect: 'postgres' }),
  onEvent: async (event, payment) => {
    if (payment.status === 'captured') await orders.markPaid(payment.orderId);
  },
});
startReconciler(payments);

const handler = createPaymentsHandler({
  payments,
  authenticate: bearerAuth(async (token) => {
    const user = await sessions.verify(token);
    return user && { id: user.id };
  }),
  resolveIntent: async ({ body, principal }) => {
    const order = await orders.get(body.orderId, principal.id);   // throws if not theirs
    return { amount: order.totalCents, currency: 'USD', orderId: order.id };
  },
  rateLimit: createMemoryRateLimiter({ max: 30 }),
  log: (e) => logger.info(e),
  onError: (e) => logger.error(redact(e)),
});

const app = express();
app.use('/payments', toNodeListener(handler)); // BEFORE express.json()
app.use(express.json());
app.post('/admin/refund/:id', requireAdmin, async (req, res) => res.json(await payments.refund(req.params.id)));
app.listen(3000);
```

```jsx
// Checkout.jsx
import { loadStripe } from '@stripe/stripe-js';
import { createPaymentsClient } from '@payments-kit/client';
import { PaymentsProvider, useCreatePayment, usePaymentsClient } from '@payments-kit/react';

const client = createPaymentsClient({ baseUrl: '/payments', headers: () => ({ authorization: `Bearer ${token()}` }) });

function PayButton({ orderId }) {
  const { create, loading } = useCreatePayment();
  const api = usePaymentsClient();
  return (
    <button disabled={loading} onClick={async () => {
      const p = await create({ providerId: 'stripe', orderId });
      const stripe = await loadStripe(p.clientAction.publishableKey);
      const elements = stripe.elements({ clientSecret: p.clientAction.clientSecret });
      elements.create('payment').mount('#payment');
      // ...on the form's submit:
      await stripe.confirmPayment({ elements, redirect: 'if_required', confirmParams: { return_url: location.href } });
      alert((await api.waitForSettled(p.id)).status);
    }}>Pay</button>
  );
}
export default ({ orderId }) => <PaymentsProvider client={client}><PayButton orderId={orderId} /></PaymentsProvider>;
```

## 2. Next.js App Router + Razorpay + MySQL (Run)

[`examples/nextjs`](../examples/nextjs) runs in CI. The test does a production build, runs `next start`, and sends
signed Razorpay webhooks to the route handler. Route handlers get the raw body untouched, so no extra setup is needed.
The example uses an in-memory store; the MySQL store below is tested on its own in `store-sql`.

Two details from the example worth copying:
- Create the payments instance lazily (on first request), so `next build` does not need your secrets.
- Keep it on `globalThis`, so all route handlers in a process (and dev-mode reloads) share one instance.

```js
// lib/payments.js
import mysql from 'mysql2/promise';
import { createPayments } from '@payments-kit/core';
import { razorpayProvider } from '@payments-kit/provider-razorpay';
import { createSqlStore, fromMysql2 } from '@payments-kit/store-sql';
import { createPaymentsHandler } from '@payments-kit/server';

const executor = fromMysql2(mysql.createPool(process.env.DATABASE_URL));
// run `migrate(executor, 'mysql')` once from a deploy script
export const payments = createPayments({
  providers: [razorpayProvider({
    keyId: process.env.RAZORPAY_KEY_ID,
    keySecret: process.env.RAZORPAY_KEY_SECRET,
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET,
  })],
  store: createSqlStore({ executor, dialect: 'mysql' }),
});
export const handler = createPaymentsHandler({
  payments,
  basePath: '/api/payments',
  authenticate: async (request) => getSessionUser(request),        // your auth (NextAuth, Clerk, ...)
  resolveIntent: async ({ body, principal }) => {
    const cart = await carts.get(principal.id);
    return { amount: cart.totalPaise, currency: 'INR', orderId: cart.id };
  },
});
```

```js
// app/api/payments/[...path]/route.js
import { handler } from '@/lib/payments';
export const runtime = 'nodejs';
export const GET = (request) => handler(request);
export const POST = (request) => handler(request);
```

```js
// app/api/cron/reconcile/route.js (schedule with Vercel Cron or similar; protect with a secret)
import { payments } from '@/lib/payments';
export const GET = async () => Response.json(await payments.reconcile());
```

## 3. Several gateways, chosen per request (Run: core logic; HTTP wiring: Sketch)

Stripe for international customers, Razorpay for India, with a kill switch per gateway:

```js
const flags = { stripe: true, razorpay: true };                    // e.g. from your feature-flag service

const payments = createPayments({
  providers: [stripeProvider({ ... }), razorpayProvider({ ... })],
  enabled: (id, ctx) => flags[id] && (ctx?.country === 'IN' ? id === 'razorpay' : id === 'stripe'),
});

const handler = createPaymentsHandler({
  payments,
  authenticate,
  resolveContext: async ({ principal }) => ({ country: await users.country(principal.id) }),
  resolveIntent: async ({ body, providerId, principal }) => {
    const order = await orders.get(body.orderId, principal.id);
    return providerId === 'razorpay'
      ? { amount: order.totalPaise, currency: 'INR', orderId: order.id }
      : { amount: order.totalCents, currency: 'USD', orderId: order.id };
  },
});
```

`GET /payments/methods` then returns only the gateways allowed for that user, and `POST /payments/intents`
refuses the others with 403. Webhooks of every registered gateway keep working.

The frontend branches on `clientAction.type`: `client_secret` (Stripe), `custom` with `data.provider === 'razorpay'`,
`redirect` (hosted pages).

## 4. Bring your own gateway (Run: the pattern, via the mock and conformance suites)

Write a `PaymentProvider` (template in the `@payments-kit/core` README), then prove it:

```ts
// my-gateway.test.ts
import { describe, it, expect } from 'vitest';
import { runProviderConformance } from '@payments-kit/core/testing';
import { myGateway } from './my-gateway';

runProviderConformance({
  create: () => myGateway({ apiKey: 'test', webhookSecret: 'test', fetch: fakeFetch }),
  invalidWebhook: { rawBody: '{}', headers: { 'x-my-signature': 'bad' } },
  test: { describe, it, expect },
});
```

Register it next to the built-in ones: `providers: [stripeProvider({...}), myGateway({...})]`.
Its webhooks arrive at `/payments/webhooks/<its id>`.

## 5. Your own database

**Another SQL database**: write a two-function `SqlExecutor` (see `@payments-kit/store-sql`). Example for
Cloudflare D1 (Sketch):

```js
const executor = {
  async run(sql, params) { const r = await env.DB.prepare(sql).bind(...params).run(); return { changes: r.meta.changes }; },
  async all(sql, params) { return (await env.DB.prepare(sql).bind(...params).all()).results; },
};
const store = createSqlStore({ executor, dialect: 'sqlite' });
```

**MongoDB** (Sketch): implement `PaymentStore`. The atomic parts rely on unique indexes and conditional updates:

```js
// indexes: payments { providerId: 1, idempotencyKey: 1 } unique, { providerId: 1, providerPaymentId: 1 } unique,
//          { status: 1, updatedAt: 1 }; events use _id = `${providerId}:${eventId}`
const toRecord = (d) => d && (({ _id, ...rest }) => ({ id: _id, ...rest }))(d);
const isDup = (e) => e?.code === 11000;

export const mongoStore = (db) => {
  const payments = db.collection('payments'), events = db.collection('payment_events');
  return {
    async insert(r) {
      const { id, ...rest } = r;
      try { await payments.insertOne({ _id: id, ...rest }); return r; }
      catch (e) {
        if (!isDup(e)) throw e;
        const existing = await payments.findOne({ providerId: r.providerId, idempotencyKey: r.idempotencyKey });
        if (existing) return toRecord(existing);
        throw e;
      }
    },
    get: async (id) => toRecord(await payments.findOne({ _id: id })),
    findByProviderPaymentId: async (p, pid) => toRecord(await payments.findOne({ providerId: p, providerPaymentId: pid })),
    findByIdempotencyKey: async (p, k) => toRecord(await payments.findOne({ providerId: p, idempotencyKey: k })),
    async update(id, patch, expectedVersion) {
      const filter = expectedVersion === undefined ? { _id: id } : { _id: id, version: expectedVersion };
      const doc = await payments.findOneAndUpdate(filter, { $set: patch, $inc: { version: 1 } }, { returnDocument: 'after' });
      if (doc) return toRecord(doc);
      if (!(await payments.findOne({ _id: id }))) throw new Error(`Payment ${id} not found`);
      return null;
    },
    listStale: async ({ statuses, updatedBefore, createdAfter, limit }) =>
      (await payments.find({ status: { $in: statuses }, updatedAt: { $lt: updatedBefore }, createdAt: { $gt: createdAfter } })
        .sort({ updatedAt: 1 }).limit(limit).toArray()).map(toRecord),
    async markEventProcessed(p, e) {
      try { await events.insertOne({ _id: `${p}:${e}`, at: new Date() }); return true; }
      catch (err) { if (isDup(err)) return false; throw err; }
    },
    unmarkEventProcessed: async (p, e) => { await events.deleteOne({ _id: `${p}:${e}` }); },
  };
};
```

Run `runStoreConformance` against it on a real MongoDB before using it.

## 6. Plain JavaScript with CommonJS (Run)

```js
const { createPayments } = require('@payments-kit/core');
const { razorpayProvider } = require('@payments-kit/provider-razorpay');
const { createPaymentsHandler } = require('@payments-kit/server');
const { toNodeListener } = require('@payments-kit/server/node');
// same API as the ESM examples
```

## 7. Edge runtimes: Hono on Cloudflare Workers + Stripe (Sketch)

```js
import { Hono } from 'hono';
import Stripe from 'stripe';
import { createPayments } from '@payments-kit/core';
import { stripeProvider } from '@payments-kit/provider-stripe';
import { createPaymentsHandler } from '@payments-kit/server';

const app = new Hono();
app.all('/payments/*', (c) => {
  const payments = createPayments({
    providers: [stripeProvider({
      secretKey: c.env.STRIPE_SECRET_KEY, webhookSecret: c.env.STRIPE_WEBHOOK_SECRET, publishableKey: c.env.STRIPE_PUBLISHABLE_KEY,
      client: new Stripe(c.env.STRIPE_SECRET_KEY, { httpClient: Stripe.createFetchHttpClient() }),
    })],
    store: d1Store(c.env.DB),                                   // recipe 5
  });
  return createPaymentsHandler({ payments, authenticate, resolveIntent })(c.req.raw);
});
export default app;
```

## 8. Testing your app (Run)

```js
import { createPayments, createMemoryStore } from '@payments-kit/core';
import { mockProvider } from '@payments-kit/provider-mock';

const mock = mockProvider();
const payments = createPayments({ providers: [mock], store: createMemoryStore() });
const p = await payments.createPayment('mock', { amount: 500, currency: 'USD', orderId: 'o1' });
await payments.handleWebhook('mock', mock.simulate(p.providerPaymentId, 'captured'));
// assert your onEvent side effects (order marked paid, email sent...)
```

To test your **real** HTTP stack, register the mock in your test environment and POST `mock.simulate(...)`
to `/payments/webhooks/mock`.

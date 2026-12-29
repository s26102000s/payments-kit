# @payments-kit/provider-mock

A fake payment gateway that runs in memory. Use it for local development, demos and your own tests:
no account, no keys, no network.

```sh
npm install -D @payments-kit/provider-mock
```

## Usage

```js
import { createPayments } from '@payments-kit/core';
import { mockProvider } from '@payments-kit/provider-mock';

const mock = mockProvider();               // options: { id?: 'mock', displayName?, webhookSecret? }
const payments = createPayments({ providers: [mock] });

const p = await payments.createPayment('mock', { amount: 500, currency: 'USD' });

// Pretend the gateway called your webhook endpoint:
await payments.handleWebhook('mock', mock.simulate(p.providerPaymentId, 'captured'));
(await payments.getPayment(p.id)).status;  // 'captured'
```

`simulate(providerPaymentId, status, { eventId?, refundedAmount? })` returns a signed `{ rawBody, headers }`.
Reuse an `eventId` to test duplicate delivery. Send it over HTTP to test your real webhook route:

```js
const hook = mock.simulate(p.providerPaymentId, 'captured');
await fetch('http://localhost:3000/payments/webhooks/mock', { method: 'POST', body: hook.rawBody, headers: hook.headers });
```

Supports capture, cancel, full and partial refunds, and `retrieve` (so `sync()` and `reconcile()` work).
The browser receives `clientAction: { type: 'client_secret', clientSecret: '<id>_secret' }`.

Use several mocks with different ids to test multi-gateway logic: `mockProvider({ id: 'a' })`, `mockProvider({ id: 'b' })`.

Never register it in production.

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

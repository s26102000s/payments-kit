# @payments-kit/client

Browser SDK for a `@payments-kit/server` backend. Framework-agnostic, zero dependencies, never holds secrets.

```sh
npm install @payments-kit/client
```

## Usage

```js
import { createPaymentsClient, PaymentsClientError } from '@payments-kit/client';

const client = createPaymentsClient({
  baseUrl: '/payments',                                     // where the server handler is mounted
  headers: async () => ({ authorization: `Bearer ${await getToken()}` }), // optional
  // credentials: 'include',                                // for cookie sessions across origins
});

const methods = await client.listMethods();                 // [{ id, displayName, capabilities, config }]
const payment = await client.createIntent(
  { providerId: methods[0].id, orderId: 'order_42' },       // the server decides the amount
  { idempotencyKey: crypto.randomUUID() },                  // reuse it when retrying the same attempt
);
// ...run the gateway's own UI with payment.clientAction (examples below)
const settled = await client.waitForSettled(payment.id);    // polls until authorized/captured/failed/...
```

| Method | Returns |
|---|---|
| `listMethods()` | Enabled gateways and public config. |
| `createIntent(input, { idempotencyKey? })` | `{ id, providerId, status, amount, currency, clientAction, orderId? }` |
| `getPayment(id)` | Current status. |
| `waitForSettled(id, { intervalMs?, timeoutMs?, signal? })` | Payment once it leaves `pending`/`requires_action`/`processing`, or the last state at timeout. |

Errors are `PaymentsClientError` with `code`, `status` (HTTP) and `retryable`.

## Handing off to the gateway

**Stripe** (`clientAction.type === 'client_secret'`)

```js
import { loadStripe } from '@stripe/stripe-js';
const { clientSecret, publishableKey } = payment.clientAction;
const stripe = await loadStripe(publishableKey);
const elements = stripe.elements({ clientSecret });
elements.create('payment').mount('#payment');
// on submit:
await stripe.confirmPayment({ elements, redirect: 'if_required', confirmParams: { return_url: location.href } });
await client.waitForSettled(payment.id);
```

**Razorpay** (`clientAction.type === 'custom'`, `data.provider === 'razorpay'`)

```js
const { keyId, orderId, amount, currency } = payment.clientAction.data;
new Razorpay({ key: keyId, order_id: orderId, amount, currency,
  handler: async () => show(await client.waitForSettled(payment.id)) }).open();
```

**Redirect gateways** (`clientAction.type === 'redirect'`): `location.href = payment.clientAction.url`.

The gateway's own success callback is not proof of payment. Show the status from `waitForSettled`, which reflects
what your server learned from the signed webhook.

Using React? See `@payments-kit/react`.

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

# @payments-kit/provider-stripe

Stripe adapter for `@payments-kit/core`, built on PaymentIntents.

```sh
npm install @payments-kit/core @payments-kit/provider-stripe stripe
```

`stripe` (v17+) is a peer dependency, so you control its version.

## Usage

```js
import { createPayments } from '@payments-kit/core';
import { stripeProvider } from '@payments-kit/provider-stripe';

const payments = createPayments({
  providers: [
    stripeProvider({
      secretKey: process.env.STRIPE_SECRET_KEY,          // sk_... server only
      webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,  // whsec_... server only
      publishableKey: process.env.STRIPE_PUBLISHABLE_KEY // pk_... sent to the browser
    }),
  ],
});
```

| Option | Default | Purpose |
|---|---|---|
| `secretKey`, `webhookSecret`, `publishableKey` | required | Your Stripe keys. Use a restricted key with PaymentIntents: Write and Refunds: Write. |
| `id` | `'stripe'` | Register Stripe twice (e.g. two accounts) under different ids. |
| `captureMethod` | `'automatic'` | `'manual'` to authorize now and `payments.capture(id)` later. |
| `client` | `new Stripe(secretKey)` | Your own configured Stripe client (API version, proxy, fetch client on edge runtimes). |

## What the browser gets

```js
payment.clientAction // { type: 'client_secret', clientSecret: 'pi_..._secret_...', publishableKey: 'pk_...' }
```

Pass these to Stripe.js / Payment Element (`stripe.elements({ clientSecret })`, then `stripe.confirmPayment`).
Card data goes straight from the browser to Stripe.

## Webhooks

Create an endpoint at `https://your.site/payments/webhooks/stripe` (Dashboard > Developers > Webhooks) with
`payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.canceled`,
`payment_intent.processing`, `payment_intent.requires_action`, `payment_intent.amount_capturable_updated`
and `charge.refunded`. Locally: `stripe listen --forward-to localhost:3000/payments/webhooks/stripe`.

## Mapping

| Stripe PaymentIntent | Ours |
|---|---|
| `requires_payment_method`, `requires_confirmation` | `pending` |
| `requires_action` | `requires_action` |
| `processing` | `processing` |
| `requires_capture` | `authorized` |
| `succeeded` | `captured` (or `partially_refunded` / `refunded` from charge totals) |
| `canceled` | `canceled` |

Stripe errors become `PaymentError`: card errors `card_declined`, invalid requests `invalid_request`,
connection / rate limit / API errors `provider_error` with `retryable: true`.

Every write sends a Stripe idempotency key. `retrieve` is implemented, so `sync()` and `reconcile()` work.
Gateway-specific create options go in `providerOptions` (merged into `paymentIntents.create`).

Verified against real Stripe test mode: create, capture, cancel, refunds, `sync()` and real webhook delivery.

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

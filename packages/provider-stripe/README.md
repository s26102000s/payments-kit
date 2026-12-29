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

## More packages

This package is part of **payments-kit**. See all packages in the [@payments-kit organization on npm](https://www.npmjs.com/org/payments-kit).

## Source code and contributing

Source: [github.com/s26102000s/payments-kit](https://github.com/s26102000s/payments-kit). Bug reports,
gateway requests and verification reports from real test accounts are welcome; see
[CONTRIBUTING.md](https://github.com/s26102000s/payments-kit/blob/main/CONTRIBUTING.md). Security issues:
[report privately](https://github.com/s26102000s/payments-kit/security/advisories/new).
Licensed under MIT OR Apache-2.0 (see the license files in this package).
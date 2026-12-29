# @payments-kit/provider-razorpay

Razorpay adapter for `@payments-kit/core`, built on Razorpay Orders. Uses `fetch` and Web Crypto directly:
no Razorpay SDK, runs on Node, Bun, Deno and edge runtimes.

```sh
npm install @payments-kit/core @payments-kit/provider-razorpay
```

## Usage

```js
import { createPayments } from '@payments-kit/core';
import { razorpayProvider } from '@payments-kit/provider-razorpay';

const payments = createPayments({
  providers: [
    razorpayProvider({
      keyId: process.env.RAZORPAY_KEY_ID,               // rzp_test_... / rzp_live_... (public)
      keySecret: process.env.RAZORPAY_KEY_SECRET,       // server only
      webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET // the secret you set on the webhook, server only
    }),
  ],
});
```

| Option | Default | Purpose |
|---|---|---|
| `keyId`, `keySecret`, `webhookSecret` | required | Your Razorpay credentials. |
| `id` | `'razorpay'` | Register more than one account under different ids. |
| `timeoutMs` | `15000` | Per-request timeout. |
| `baseUrl`, `fetch` | Razorpay API, `globalThis.fetch` | Proxies and tests. |

Amounts are in paise (`49900` = ₹499.00). Razorpay's minimum is ₹1.00.

## What the browser gets

```js
payment.clientAction
// { type: 'custom', data: { provider: 'razorpay', keyId, orderId, amount, currency } }
```

```html
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<script>
  const { keyId, orderId, amount, currency } = payment.clientAction.data;
  new Razorpay({ key: keyId, order_id: orderId, amount, currency, handler: () => client.waitForSettled(payment.id) }).open();
</script>
```

The Checkout `handler` callback is not proof of payment; the server decides from the webhook (or `sync`).
`verifyCheckoutSignature({ orderId, paymentId, signature, keySecret })` is exported if you want to check
`razorpay_signature` for instant UI feedback.

## Webhooks

Dashboard > Webhooks > Add: `https://your.site/payments/webhooks/razorpay`, your secret, and events
`payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`.
Razorpay needs a public HTTPS URL; it rejects `localhost` and common tunnels such as ngrok. Without webhooks,
`startReconciler` still settles payments by asking Razorpay.

## Behaviour

- `providerPaymentId` is the **order id**. One order can have several payment attempts; the order's state is its
  most advanced attempt, so "failed, then retried successfully" ends `captured`.
- Capture: `payments.capture(id)` when your account uses manual capture. Retrying a finished capture is safe.
- Refunds: full or partial, sent with Razorpay's `X-Refund-Idempotency` header.
- Cancel is not supported (Razorpay auto-refunds uncaptured payments; those are reported as `canceled`).
- Razorpay orders have no idempotency at the gateway. Core dedupes first; a rare concurrent duplicate creates an
  extra unpaid order, and an order can never be paid twice.
- Errors: 400 `invalid_request` with Razorpay's message, 401 `provider_error` (credentials), 429/5xx/network
  `provider_error` with `retryable: true`.

Verified against real Razorpay test mode: order creation, idempotency, error mapping, Checkout payment
settled through `reconcile()`. Webhook delivery and refunds are covered by tests against a fake API.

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

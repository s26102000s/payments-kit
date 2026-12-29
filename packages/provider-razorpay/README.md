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

## More packages

This package is part of **payments-kit**. See all packages in the [@payments-kit organization on npm](https://www.npmjs.com/org/payments-kit).

## Source code and contributing

Source: [github.com/s26102000s/payments-kit](https://github.com/s26102000s/payments-kit). Bug reports,
gateway requests and verification reports from real test accounts are welcome; see
[CONTRIBUTING.md](https://github.com/s26102000s/payments-kit/blob/main/CONTRIBUTING.md). Security issues:
[report privately](https://github.com/s26102000s/payments-kit/security/advisories/new).
Licensed under MIT OR Apache-2.0 (see the license files in this package).
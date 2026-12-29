# @payments-kit/core

The server-side heart of payments-kit: one API over any number of payment gateways.

- Provider contract that every gateway adapter implements (built-in or your own)
- Enable or disable gateways globally, at runtime, or per request (country, tenant, plan)
- One status model for every gateway, protected against out-of-order webhooks
- Idempotent creates, webhook de-duplication, compare-and-set updates
- Pluggable storage (`PaymentStore`) with a memory store for tests
- Reconciliation for missed webhooks, secret redaction for logs
- Conformance test suites for your own gateways and stores

```sh
npm install @payments-kit/core
# plus at least one gateway, e.g. @payments-kit/provider-stripe or @payments-kit/provider-razorpay
```

Works from TypeScript and plain JavaScript (`import` or `require`). Node 20+, Bun, Deno, edge runtimes.

## Quick start

```js
import { createPayments } from '@payments-kit/core';
import { stripeProvider } from '@payments-kit/provider-stripe';

const payments = createPayments({
  providers: [stripeProvider({ secretKey, webhookSecret, publishableKey })],
});

const payment = await payments.createPayment('stripe', {
  amount: 1999,          // minor units: 1999 = $19.99
  currency: 'USD',
  orderId: 'order_42',
  idempotencyKey: 'order_42:attempt_1',
});
// payment.clientAction -> give to the browser (public values only)
```

Most apps do not call `handleWebhook` themselves; `@payments-kit/server` wires the HTTP routes.

## `createPayments(options)`

| Option | Type | Default | Purpose |
|---|---|---|---|
| `providers` | `PaymentProvider[]` | required | Gateways to register. Ids must be unique. |
| `enabled` | `string[]` or `(providerId, context) => boolean \| Promise<boolean>` | all providers | Which gateways may create new payments. |
| `store` | `PaymentStore` | memory store | Where payments and processed webhook ids live. Use a database in production. |
| `onEvent` | `(event, payment) => void \| Promise<void>` | none | Runs after a webhook changed a payment (send email, fulfil order). Throw to make the gateway retry. |

## The `Payments` object

| Method | What it does |
|---|---|
| `listMethods(context?)` | Enabled gateways with their **public** config (publishable keys, key ids). |
| `createPayment(providerId, input, context?)` | Validates input, dedupes by `idempotencyKey`, creates the payment at the gateway, stores it. |
| `getPayment(id)` | Read a stored payment. |
| `capture(id, { amount? })` | Capture an authorized payment (manual-capture flows). |
| `cancel(id)` | Cancel before capture, where the gateway supports it. |
| `refund(id, { amount?, reason? })` | Full or partial refund; tracks the refunded total. |
| `sync(id)` | Ask the gateway for the current state and apply it. |
| `reconcile(options?)` | One pass of `sync` over payments stuck in a non-final status. |
| `handleWebhook(providerId, { rawBody, headers })` | Verify, de-duplicate and apply a gateway webhook. |
| `enable(id)` / `disable(id)` / `isEnabled(id, context?)` | Runtime toggles (when `enabled` is not a function). |
| `getProvider(id)` | The registered adapter, for gateway-specific calls. |

`createPayment` input: `amount` (positive integer, minor units), `currency` (ISO 4217), and optional
`orderId`, `customer`, `returnUrl`, `metadata`, `idempotencyKey`, `owner`, `providerOptions` (passed to the gateway untouched).

## Enabling and disabling gateways

```js
// Fixed list
createPayments({ providers: [stripe, razorpay], enabled: ['razorpay'] });

// Runtime toggle (feature flag, admin switch)
payments.disable('stripe');
payments.enable('stripe');

// Per request: the context comes from your server (see resolveContext in @payments-kit/server)
createPayments({
  providers: [stripe, razorpay],
  enabled: (id, ctx) => (ctx.country === 'IN' ? id === 'razorpay' : id === 'stripe'),
});
```

Disabling a gateway blocks **new** payments only. Its webhooks keep working so in-flight payments still settle.

## Statuses

`pending` → `requires_action` → `processing` → `authorized` → `captured` → `partially_refunded` → `refunded`,
plus `failed` and `canceled`.

- Status never moves backwards, so a late `processing` webhook cannot undo `captured`.
- `refunded` and `canceled` are final.
- `failed` is **not** final: customers can retry, so a later `authorized`/`captured` is accepted.
- `canTransition(from, to)` exposes the rule if you need it.

## Errors

Every failure is a `PaymentError` with a `code` and `retryable` flag; messages never contain secrets.

| Code | Meaning |
|---|---|
| `invalid_request` | Bad input (amount, currency, refund too large...) or the gateway rejected it. |
| `provider_not_found` / `provider_disabled` | Unknown or disabled gateway. |
| `unsupported_operation` | The gateway cannot do that (e.g. cancel on Razorpay). |
| `payment_not_found` | Unknown payment id (retryable for webhooks that arrive early). |
| `invalid_state` | E.g. refunding an unpaid payment. |
| `card_declined` | The customer's payment method was declined. |
| `provider_error` | Gateway or network failure; check `retryable`. |
| `webhook_verification_failed` | Bad or missing signature. |

```js
import { isPaymentError } from '@payments-kit/core';
try { await payments.refund(id); } catch (e) { if (isPaymentError(e) && e.retryable) retryLater(); else throw e; }
```

## Reconciliation (missed webhooks)

```js
import { startReconciler } from '@payments-kit/core';
const stop = startReconciler(payments, { intervalMs: 5 * 60_000 });
// Serverless: run `await payments.reconcile()` from a cron job instead.
```

Options: `olderThanMs` (default 15 min), `maxAgeMs` (default 7 days), `statuses`
(default pending, requires_action, processing; add `authorized` for manual capture), `limit` (default 100).
Requires gateways that implement `retrieve` (Stripe, Razorpay and mock do).

## Logging safely

```js
import { redact } from '@payments-kit/core';
logger.error(redact(error));   // masks secret-looking keys and sk_…, whsec_…, client secrets, Bearer tokens
```

The library itself never logs.

## Storage

The default memory store is for tests and demos only (single process, lost on restart).
Use `@payments-kit/store-sql`, or implement `PaymentStore` for any database and verify it with
`runStoreConformance` (see below).

## Writing your own gateway adapter

```ts
import type { PaymentProvider } from '@payments-kit/core';

export function myGateway(opts): PaymentProvider {
  return {
    id: 'mygateway',
    capabilities: { capture: false, cancel: false, refund: true, partialRefund: true },
    publicConfig: () => ({ publicKey: opts.publicKey }),           // never secrets
    async createPayment(input) {                                   // input.amount, currency, idempotencyKey, paymentId
      const r = await callGateway(input);
      return { providerPaymentId: r.id, status: 'pending', clientAction: { type: 'redirect', url: r.url } };
    },
    async refund(providerPaymentId, { amount, idempotencyKey }) { /* ... */ return { status: 'partially_refunded' }; },
    async retrieve(providerPaymentId) { /* optional, enables sync/reconcile */ return { status: 'captured' }; },
    async verifyWebhook({ rawBody, headers }) {
      // verify the signature over rawBody, throw PaymentError('webhook_verification_failed') if bad
      // return { id, providerId, providerPaymentId, status, occurredAt } or null to ignore
    },
  };
}
```

`clientAction` types: `client_secret` (Stripe-style), `redirect` (hosted page), `custom` (anything else), `none`.

## Conformance suites (`@payments-kit/core/testing`)

```ts
import { describe, it, expect } from 'vitest';   // Jest works too
import { runProviderConformance, runStoreConformance } from '@payments-kit/core/testing';

runProviderConformance({ create: () => myGateway(testOpts), invalidWebhook: { rawBody: '{}', headers: {} }, test: { describe, it, expect } });
runStoreConformance({ create: () => myStoreOnAnEmptyDatabase(), test: { describe, it, expect } });
```

The store suite runs concurrent operations to prove the guarantees core relies on: one payment per
idempotency key, exactly one winner per versioned update, each webhook event processed once.

## More packages

This package is part of **payments-kit**. See all packages in the [@payments-kit organization on npm](https://www.npmjs.com/org/payments-kit).

## Source code and contributing

Source: [github.com/s26102000s/payments-kit](https://github.com/s26102000s/payments-kit). Bug reports,
gateway requests and verification reports from real test accounts are welcome; see
[CONTRIBUTING.md](https://github.com/s26102000s/payments-kit/blob/main/CONTRIBUTING.md). Security issues:
[report privately](https://github.com/s26102000s/payments-kit/security/advisories/new).
Licensed under MIT OR Apache-2.0 (see the license files in this package).
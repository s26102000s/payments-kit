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

## More packages

This package is part of **payments-kit**. See all packages in the [@payments-kit organization on npm](https://www.npmjs.com/org/payments-kit).

## Source code and contributing

Source: [github.com/s26102000s/payments-kit](https://github.com/s26102000s/payments-kit). Bug reports,
gateway requests and verification reports from real test accounts are welcome; see
[CONTRIBUTING.md](https://github.com/s26102000s/payments-kit/blob/main/CONTRIBUTING.md). Security issues:
[report privately](https://github.com/s26102000s/payments-kit/security/advisories/new).
Licensed under MIT OR Apache-2.0 (see the license files in this package).
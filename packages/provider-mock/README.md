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

## More packages

This package is part of **payments-kit**. See all packages in the [@payments-kit organization on npm](https://www.npmjs.com/org/payments-kit).

## Source code and contributing

Source: [github.com/s26102000s/payments-kit](https://github.com/s26102000s/payments-kit). Bug reports,
gateway requests and verification reports from real test accounts are welcome; see
[CONTRIBUTING.md](https://github.com/s26102000s/payments-kit/blob/main/CONTRIBUTING.md). Security issues:
[report privately](https://github.com/s26102000s/payments-kit/security/advisories/new).
Licensed under MIT OR Apache-2.0 (see the license files in this package).
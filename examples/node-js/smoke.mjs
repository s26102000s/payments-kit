import assert from 'node:assert/strict';
import { createPaymentsClient } from '@payments-kit/client';
import { mock, server } from './server.mjs';

await new Promise((resolve) => server.listen(0, resolve));
const base = `http://localhost:${server.address().port}/payments`;
const client = createPaymentsClient({ baseUrl: base });

const methods = await client.listMethods();
assert.equal(methods[0].id, 'mock');

const payment = await client.createIntent({ providerId: 'mock', orderId: 'order_1' });
assert.equal(payment.amount, 4999);

const providerPaymentId = payment.clientAction.clientSecret.replace('_secret', '');
const hook = mock.simulate(providerPaymentId, 'captured');
const res = await fetch(`${base}/webhooks/mock`, { method: 'POST', body: hook.rawBody, headers: hook.headers });
assert.equal(res.status, 200);

assert.equal((await client.getPayment(payment.id)).status, 'captured');
server.close();
console.log('ESM smoke test passed');

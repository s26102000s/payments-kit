// End-to-end check of the Express example against a fake Razorpay API. Run: pnpm --filter example-express smoke
import assert from 'node:assert/strict';
import express from 'express';
import { toNodeListener } from '@payments-kit/server/node';
import { createApp } from './app.mjs';
import { signedOrderPaid, startFakeRazorpay, TEST_ENV } from './fake-razorpay.mjs';

const step = (text) => console.log(`OK  ${text}`);
const listen = (app) =>
  new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
const as = (token, extra = {}) => ({ ...extra, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...extra.headers } });

const razorpay = await startFakeRazorpay();
const { app, handler, orders } = createApp({ ...TEST_ENV, RAZORPAY_BASE_URL: razorpay.baseUrl });
const { server, base } = await listen(app);
const servers = [server];

try {
  // 1. Your auth decides who may call the API.
  assert.equal((await fetch(`${base}/payments/methods`)).status, 401);
  const { methods } = await (await fetch(`${base}/payments/methods`, as('token-alice'))).json();
  assert.deepEqual(methods.map((m) => m.id), ['razorpay']);
  assert.equal(methods[0].config.keyId, TEST_ENV.RAZORPAY_KEY_ID);
  assert.doesNotMatch(JSON.stringify(methods), new RegExp(TEST_ENV.RAZORPAY_KEY_SECRET));
  step('401 without a token; methods list shows the public key id only');

  // 2. Create a payment. The amount comes from the server's order, not from the request.
  const createRes = await fetch(`${base}/payments/intents`, as('token-alice', {
    method: 'POST',
    body: JSON.stringify({ providerId: 'razorpay', orderId: 'order-1', amount: 1 }),
    headers: { 'idempotency-key': 'alice-attempt-1' },
  }));
  assert.equal(createRes.status, 201, await createRes.clone().text());
  const { payment } = await createRes.json();
  assert.equal(payment.amount, 49900);
  const razorpayOrderId = payment.clientAction.data.orderId;
  assert.equal(razorpay.orders.get(razorpayOrderId).amount, 49900);
  const again = await (await fetch(`${base}/payments/intents`, as('token-alice', {
    method: 'POST', body: JSON.stringify({ providerId: 'razorpay', orderId: 'order-1' }), headers: { 'idempotency-key': 'alice-attempt-1' },
  }))).json();
  assert.equal(again.payment.id, payment.id);
  assert.equal(razorpay.orders.size, 1);
  step('payment created for 49900 (client amount ignored); a retry with the same idempotency key reuses it');

  // 3. Other users can't pay for or read someone else's order.
  const bobCreate = await fetch(`${base}/payments/intents`, as('token-bob', { method: 'POST', body: JSON.stringify({ providerId: 'razorpay', orderId: 'order-1' }) }));
  assert.equal(bobCreate.status, 400);
  assert.equal((await fetch(`${base}/payments/intents/${payment.id}`, as('token-bob'))).status, 404);
  step("another user can't pay for or read alice's order");

  // 4. A signed webhook settles the payment, through Express, with the exact raw bytes.
  const hook = signedOrderPaid(razorpayOrderId, 49900, { eventId: 'evt_paid_1' });
  const hookRes = await fetch(`${base}/payments/webhooks/razorpay`, { method: 'POST', body: hook.body, headers: hook.headers });
  assert.equal(hookRes.status, 200, await hookRes.clone().text());
  assert.equal((await (await fetch(`${base}/payments/intents/${payment.id}`, as('token-alice'))).json()).payment.status, 'captured');
  assert.deepEqual(await (await fetch(`${base}/orders/order-1`, as('token-alice'))).json(), { id: 'order-1', paid: true });
  step('signed webhook accepted; payment captured; onEvent marked the order paid');

  // 5. Duplicate deliveries are ignored, and forged ones are rejected.
  assert.equal((await fetch(`${base}/payments/webhooks/razorpay`, { method: 'POST', body: hook.body, headers: hook.headers })).status, 200);
  assert.equal(orders.get('order-1').paidEvents, 1);
  const forged = signedOrderPaid(razorpayOrderId, 49900, { secret: 'not-the-secret' });
  assert.equal((await fetch(`${base}/payments/webhooks/razorpay`, { method: 'POST', body: forged.body, headers: forged.headers })).status, 400);
  const tampered = { ...hook, body: hook.body.replace('49900', '100') };
  assert.equal((await fetch(`${base}/payments/webhooks/razorpay`, { method: 'POST', body: tampered.body, headers: tampered.headers })).status, 400);
  step('duplicate webhook ignored (onEvent ran once); wrong secret and tampered body rejected (400)');

  // 6. express.json() still works for the rest of the API.
  const note = await (await fetch(`${base}/orders/order-1/notes`, as('token-alice', { method: 'POST', body: JSON.stringify({ note: 'gift wrap' }) }))).json();
  assert.deepEqual(note, { orderId: 'order-1', note: 'gift wrap' });
  step('other JSON routes still get a parsed req.body');

  // 7. The pitfall: express.json() BEFORE the payments handler re-encodes the body and breaks signatures.
  const wrong = express();
  wrong.use(express.json());
  wrong.use('/payments', toNodeListener(handler));
  const w = await listen(wrong);
  servers.push(w.server);
  const hook2 = signedOrderPaid(razorpayOrderId, 49900, { eventId: 'evt_paid_2' });
  assert.equal((await fetch(`${w.base}/payments/webhooks/razorpay`, { method: 'POST', body: hook2.body, headers: hook2.headers })).status, 400);
  step('pitfall reproduced: with express.json() mounted first, a genuine webhook fails its signature check (400)');

  // 8. The fix when a global JSON parser is unavoidable: give /payments the raw bytes first.
  const fixed = express();
  fixed.use('/payments', express.raw({ type: '*/*' }));
  fixed.use(express.json());
  fixed.use('/payments', toNodeListener(handler));
  const f = await listen(fixed);
  servers.push(f.server);
  assert.equal((await fetch(`${f.base}/payments/webhooks/razorpay`, { method: 'POST', body: hook2.body, headers: hook2.headers })).status, 200);
  const viaRaw = await fetch(`${f.base}/payments/intents/${payment.id}`, as('token-alice'));
  assert.equal(viaRaw.status, 200);
  step('fix verified: express.raw() on /payments before express.json() keeps signatures valid');

  console.log('\nExpress example smoke test passed');
} finally {
  for (const s of servers) s.close();
  await razorpay.close();
}

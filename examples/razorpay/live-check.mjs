// Live test-mode check against the real Razorpay API. No secrets in this file.
// Run with RAZORPAY_KEY_ID (rzp_test_...) and RAZORPAY_KEY_SECRET in the environment.
import assert from 'node:assert/strict';
import { createPayments } from '@payments-kit/core';
import { razorpayProvider } from '@payments-kit/provider-razorpay';

const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET } = process.env;
assert.ok(RAZORPAY_KEY_ID?.startsWith('rzp_test_'), 'Refusing to run without an rzp_test_ key id');
assert.ok(RAZORPAY_KEY_SECRET, 'RAZORPAY_KEY_SECRET is required');

const provider = razorpayProvider({ keyId: RAZORPAY_KEY_ID, keySecret: RAZORPAY_KEY_SECRET, webhookSecret: 'unused_here' });
const payments = createPayments({ providers: [provider] });
const auth = `Basic ${btoa(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`)}`;
const rzp = async (method, path, body) => {
  const r = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: { authorization: auth, 'content-type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const step = (m) => console.log('OK  ' + m);
const skip = (m) => console.log('--  ' + m);

// 1. Create through the adapter, then read the order back from Razorpay directly.
const p = await payments.createPayment('razorpay', { amount: 49900, currency: 'inr', orderId: 'shop-42', metadata: { plan: 'pro' } });
assert.match(p.providerPaymentId, /^order_/);
assert.equal(p.status, 'pending');
assert.deepEqual(p.clientAction.data, { provider: 'razorpay', keyId: RAZORPAY_KEY_ID, orderId: p.providerPaymentId, amount: 49900, currency: 'INR' });
assert.ok(!JSON.stringify(p.clientAction).includes(RAZORPAY_KEY_SECRET));
const order = (await rzp('GET', `/orders/${p.providerPaymentId}`)).body;
assert.equal(order.amount, 49900);
assert.equal(order.currency, 'INR');
assert.equal(order.receipt, p.id);
assert.equal(order.status, 'created');
assert.deepEqual(order.notes, { paymentId: p.id, orderId: 'shop-42', plan: 'pro' });
step(`order ${order.id} created; Razorpay stored amount, currency, receipt and notes exactly as sent`);

// 2. Idempotent retry returns the same payment and makes no second order.
const again = await payments.createPayment('razorpay', { amount: 49900, currency: 'INR', idempotencyKey: 'live-key-' + Date.now() });
const again2 = await payments.createPayment('razorpay', { amount: 49900, currency: 'INR', idempotencyKey: again.idempotencyKey });
assert.equal(again2.providerPaymentId, again.providerPaymentId);
step('same idempotency key -> same payment, one Razorpay order');

// 3. sync() on a real unpaid order.
assert.equal((await payments.sync(p.id)).status, 'pending');
step('sync() reads real order attempts -> pending (nothing paid yet)');

// 4. Capture / refund on an unpaid order are refused with a clear state error.
await assert.rejects(() => provider.capture(p.providerPaymentId, { idempotencyKey: 'c-' + Date.now() }), (e) => e.code === 'invalid_state');
await assert.rejects(() => payments.refund(p.id), (e) => e.code === 'invalid_state');
step('capture/refund of an unpaid order -> invalid_state');

// 5. Real error responses map to typed errors without leaking secrets.
const tooSmall = await payments.createPayment('razorpay', { amount: 50, currency: 'INR' }).catch((e) => e);
assert.equal(tooSmall.code, 'invalid_request');
console.log(`     Razorpay said: "${tooSmall.message}"`);
const wrong = razorpayProvider({ keyId: RAZORPAY_KEY_ID, keySecret: 'definitely-wrong', webhookSecret: 'x' });
const authErr = await wrong.createPayment({ paymentId: 'p', amount: 500, currency: 'INR', idempotencyKey: 'k' }).catch((e) => e);
assert.equal(authErr.code, 'provider_error');
assert.equal(authErr.retryable, false);
assert.ok(!authErr.message.includes('definitely-wrong'));
step('below-minimum amount -> invalid_request; wrong secret -> provider_error (no secret in message)');

// 6. Optional: complete a payment server-to-server with Razorpay's test UPI id.
//    Works only if S2S UPI is enabled on the account; otherwise this step is skipped.
const s2s = await rzp('POST', '/payments/create/upi', {
  amount: 49900, currency: 'INR', order_id: p.providerPaymentId, method: 'upi', vpa: 'success@razorpay',
  email: 'test@example.com', contact: '9999999999', upi: { flow: 'collect', expiry_time: 5 },
});
if (s2s.status >= 400) {
  skip(`server-to-server UPI not available on this account (${s2s.status}: ${s2s.body?.error?.description ?? 'error'})`);
  skip('payment, capture, refund and webhook steps need Razorpay Checkout in a browser');
} else {
  console.log(`     S2S payment started: ${s2s.body.razorpay_payment_id ?? JSON.stringify(s2s.body)}`);
  let synced;
  for (let i = 0; i < 20; i++) {
    synced = await payments.sync(p.id);
    if (['authorized', 'captured', 'failed'].includes(synced.status)) break;
    await new Promise((r) => setTimeout(r, 3000));
  }
  step(`sync() after S2S payment -> ${synced.status}`);
  if (synced.status === 'authorized') {
    assert.equal((await payments.capture(p.id)).status, 'captured');
    step('capture -> captured');
  }
  if ((await payments.getPayment(p.id)).status === 'captured') {
    const partial = await payments.refund(p.id, { amount: 10000 });
    assert.equal(partial.status, 'partially_refunded');
    step('partial refund 10000 -> partially_refunded');
    const after = await payments.sync(p.id);
    step(`sync() after refund -> ${after.status}, refunded=${after.refundedAmount}`);
  }
}

console.log('\nLive Razorpay test-mode checks finished');

// Live test-mode check against the real Stripe API. No secrets in this file.
// Run with STRIPE_SECRET_KEY / STRIPE_PUBLISHABLE_KEY in the environment (sk_test_ keys only).
import assert from 'node:assert/strict';
import Stripe from 'stripe';
import { createPayments } from '@payments-kit/core';
import { stripeProvider } from '@payments-kit/provider-stripe';

const { STRIPE_SECRET_KEY, STRIPE_PUBLISHABLE_KEY } = process.env;
assert.ok(STRIPE_SECRET_KEY?.startsWith('sk_test_'), 'Refusing to run without an sk_test_ key');

const webhookSecret = 'whsec_local_dummy'; // only used to sign events locally
const stripe = new Stripe(STRIPE_SECRET_KEY);
const common = { secretKey: STRIPE_SECRET_KEY, publishableKey: STRIPE_PUBLISHABLE_KEY, webhookSecret };
const payments = createPayments({
  providers: [
    stripeProvider({ ...common }),
    stripeProvider({ ...common, id: 'stripe-manual', captureMethod: 'manual' }),
  ],
});
const confirm = (pi) =>
  stripe.paymentIntents.confirm(pi, { payment_method: 'pm_card_visa', return_url: 'https://example.com/return' });
const step = (m) => console.log('OK  ' + m);

// 1. Create + idempotency
const key = `live-${Date.now()}`;
const a = await payments.createPayment('stripe', { amount: 1999, currency: 'usd', idempotencyKey: key });
const again = await payments.createPayment('stripe', { amount: 1999, currency: 'usd', idempotencyKey: key });
assert.equal(again.id, a.id);
assert.equal(a.clientAction.type, 'client_secret');
assert.ok(a.clientAction.clientSecret.startsWith('pi_'));
assert.equal(a.clientAction.publishableKey, STRIPE_PUBLISHABLE_KEY);
assert.ok(!JSON.stringify(a.clientAction).includes('sk_test_'));
step(`create PaymentIntent ${a.providerPaymentId}, status=${a.status}, idempotent retry returns same payment`);

// 2. Pay (simulates the browser step), then settle via real events
const paid = await confirm(a.providerPaymentId);
assert.equal(paid.status, 'succeeded');
step('confirmed with pm_card_visa -> succeeded');

// 3. Settle from the real payment_intent.succeeded event first (refunds need a webhook-confirmed status)
const sign = (event) => {
  const rawBody = JSON.stringify(event);
  return { rawBody, headers: { 'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload: rawBody, secret: webhookSecret }) } };
};
const related = async (pi, types) => {
  for (let i = 0; i < 10; i++) {
    const { data } = await stripe.events.list({ limit: 50 });
    const hits = data.filter((e) => types.includes(e.type) && JSON.stringify(e.data.object).includes(pi));
    if (types.every((t) => hits.some((e) => e.type === t))) return hits.reverse();
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('Stripe events did not appear in time');
};
for (const e of await related(a.providerPaymentId, ['payment_intent.succeeded'])) {
  await payments.handleWebhook('stripe', sign(e));
}
assert.equal((await payments.getPayment(a.id)).status, 'captured');
step('real payment_intent.succeeded event -> captured');

// 3b. Partial refund through the adapter
const afterPartial = await payments.refund(a.id, { amount: 500 });
assert.equal(afterPartial.status, 'partially_refunded');
assert.equal(afterPartial.refundedAmount, 500);
step('partial refund 500 -> partially_refunded');

// 4. Feed REAL Stripe events (re-signed locally) through the webhook path
for (const event of await related(a.providerPaymentId, ['charge.refunded'])) {
  await payments.handleWebhook('stripe', sign(event));
}
const settled = await payments.getPayment(a.id);
assert.equal(settled.status, 'partially_refunded');
assert.equal(settled.refundedAmount, 500);
step(`real events processed -> ${settled.status}, refunded=${settled.refundedAmount}`);

// 5. Manual capture flow: authorize -> capture -> full refund
const m = await payments.createPayment('stripe-manual', { amount: 2500, currency: 'usd' });
await confirm(m.providerPaymentId);
const mEvents = await related(m.providerPaymentId, ['payment_intent.amount_capturable_updated']);
for (const e of mEvents) await payments.handleWebhook('stripe-manual', sign(e));
assert.equal((await payments.getPayment(m.id)).status, 'authorized');
step('manual capture: authorized');
assert.equal((await payments.capture(m.id)).status, 'captured');
step('capture -> captured');
const fullRefund = await payments.refund(m.id);
assert.equal(fullRefund.refundedAmount, 2500);
assert.equal(fullRefund.status, 'refunded', `full refund should end as "refunded", got "${fullRefund.status}"`);
step('full refund -> refunded');

// 6. Cancel
const c = await payments.createPayment('stripe', { amount: 700, currency: 'usd' });
assert.equal((await payments.cancel(c.id)).status, 'canceled');
step('cancel -> canceled');

// 7. sync(): repair state with NO webhooks, straight from Stripe's API (retrieve + latest_charge)
const s = await payments.createPayment('stripe', { amount: 1200, currency: 'usd' });
await confirm(s.providerPaymentId);
assert.equal((await payments.getPayment(s.id)).status, 'pending'); // nothing told us yet
assert.equal((await payments.sync(s.id)).status, 'captured');
step('sync() after a missed webhook -> captured');
await stripe.refunds.create({ payment_intent: s.providerPaymentId, amount: 300 }); // refund made outside our system
const afterSync = await payments.sync(s.id);
assert.equal(afterSync.status, 'partially_refunded');
assert.equal(afterSync.refundedAmount, 300);
step('sync() picks up a refund made in the Stripe Dashboard -> partially_refunded, 300');

// 8. Errors map to PaymentError
await assert.rejects(
  () => payments.createPayment('stripe', { amount: 10, currency: 'usd' }), // below Stripe's minimum charge
  (e) => e.name === 'PaymentError' && ['invalid_request', 'provider_error'].includes(e.code) && !/sk_test_/.test(e.message),
);
step('invalid amount -> typed PaymentError, no secret in message');

console.log('\nLive Stripe test-mode checks passed');

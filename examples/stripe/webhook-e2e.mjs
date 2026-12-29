// End-to-end check of REAL webhook delivery. No secrets in this file.
// Needs: the example server running, and `stripe listen --forward-to <server>/payments/webhooks/stripe`.
// It plays the browser's part (confirming the payment with a test card via the API), then waits for
// the server to learn the outcome from the signed webhook alone.
import assert from 'node:assert/strict';
import Stripe from 'stripe';

const { STRIPE_SECRET_KEY, BASE_URL = 'http://localhost:3000' } = process.env;
assert.ok(STRIPE_SECRET_KEY?.startsWith('sk_test_'), 'Refusing to run without an sk_test_ key');
const stripe = new Stripe(STRIPE_SECRET_KEY);
const api = (path, init) => fetch(`${BASE_URL}/payments${path}`, init).then(async (r) => ({ status: r.status, body: await r.json() }));

const created = await api('/intents', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ providerId: 'stripe' }),
});
assert.equal(created.status, 201, JSON.stringify(created.body));
const { payment } = created.body;
const intentId = payment.clientAction.clientSecret.split('_secret_')[0];
console.log(`OK  server created payment ${payment.id} (${intentId}), status=${payment.status}`);

await stripe.paymentIntents.confirm(intentId, { payment_method: 'pm_card_visa', return_url: 'https://example.com/return' });
console.log('OK  customer paid with test card (pm_card_visa)');

const deadline = Date.now() + 45_000;
let status = payment.status;
while (Date.now() < deadline) {
  status = (await api(`/intents/${payment.id}`)).body.payment.status;
  if (status === 'captured') break;
  await new Promise((r) => setTimeout(r, 1000));
}
assert.equal(status, 'captured', 'webhook did not settle the payment in time');
console.log('OK  server marked it captured from the real, signed Stripe webhook');

const events = await stripe.events.list({ type: 'payment_intent.succeeded', limit: 10 });
const event = events.data.find((e) => e.data.object.id === intentId);
assert.ok(event, 'could not find the payment_intent.succeeded event');
console.log(`EVENT ${event.id}`);

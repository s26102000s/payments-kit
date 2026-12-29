import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createPayments } from '@payments-kit/core';
import { runProviderConformance } from '@payments-kit/core/testing';
import { razorpayProvider, summarizeAttempts, verifyCheckoutSignature, type RazorpayPayment } from '../src/index';

const KEY_ID = 'rzp_test_KEYID123';
const KEY_SECRET = 'test_key_secret_value';
const WEBHOOK_SECRET = 'test_webhook_secret';

/** A small in-memory stand-in for the Razorpay REST API. */
function fakeRazorpay() {
  const orders = new Map<string, { id: string; amount: number; currency: string; receipt: string }>();
  const payments = new Map<string, RazorpayPayment>();
  const requests: { method: string; path: string; headers: Headers; body: any }[] = [];
  let n = 0;
  let failNext: number | null = null;
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v1/, '');
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = new Headers(init?.headers);
    requests.push({ method: init?.method ?? 'GET', path, headers, body });
    if (failNext) {
      const status = failNext;
      failNext = null;
      return json(status, { error: { code: 'SERVER_ERROR', description: `simulated ${status}` } });
    }
    if (headers.get('authorization') !== `Basic ${btoa(`${KEY_ID}:${KEY_SECRET}`)}`) {
      return json(401, { error: { code: 'BAD_REQUEST_ERROR', description: 'Authentication failed' } });
    }
    let m: RegExpMatchArray | null;
    if (init?.method === 'POST' && path === '/orders') {
      if (body.amount < 100) return json(400, { error: { code: 'BAD_REQUEST_ERROR', description: 'The amount must be at least INR 1.00' } });
      const order = { id: `order_${++n}`, amount: body.amount, currency: body.currency, receipt: body.receipt, status: 'created' };
      orders.set(order.id, order);
      return json(200, order);
    }
    if ((m = path.match(/^\/orders\/([^/]+)\/payments$/))) {
      return json(200, { items: [...payments.values()].filter((p) => p.order_id === m![1]) });
    }
    if ((m = path.match(/^\/payments\/([^/]+)\/capture$/))) {
      const p = payments.get(m[1]!)!;
      if (p.status !== 'authorized') return json(400, { error: { code: 'BAD_REQUEST_ERROR', description: 'already captured' } });
      Object.assign(p, { status: 'captured', captured: true });
      return json(200, p);
    }
    if ((m = path.match(/^\/payments\/([^/]+)\/refund$/))) {
      const p = payments.get(m[1]!)!;
      const already = p.amount_refunded ?? 0;
      const amount: number = body.amount ?? p.amount - already;
      p.amount_refunded = already + amount;
      if (already + amount >= p.amount) p.status = 'refunded';
      return json(200, { id: `rfnd_${++n}`, amount, status: 'processed', payment_id: p.id });
    }
    return json(404, { error: { description: 'not found' } });
  };

  /** Simulate the customer paying in Checkout.js. */
  const pay = (orderId: string, status: RazorpayPayment['status'] = 'captured') => {
    const order = orders.get(orderId)!;
    const p: RazorpayPayment = {
      id: `pay_${++n}`,
      order_id: orderId,
      amount: order.amount,
      currency: order.currency,
      status,
      captured: status === 'captured',
      amount_refunded: 0,
    };
    payments.set(p.id, p);
    return p;
  };

  return { fetchImpl, orders, payments, requests, pay, failOnce: (status: number) => (failNext = status) };
}

/** Sign like Razorpay does, using Node's crypto (independent of the adapter's Web Crypto code). */
function webhook(event: string, payment: RazorpayPayment, eventId = `evt_${Math.random().toString(36).slice(2)}`, extra = {}) {
  const rawBody = JSON.stringify({
    entity: 'event',
    event,
    contains: ['payment'],
    payload: { payment: { entity: payment }, ...extra },
    created_at: 1_700_000_000,
  });
  const signature = createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex');
  return { rawBody, headers: { 'x-razorpay-signature': signature, 'x-razorpay-event-id': eventId } };
}

const setup = () => {
  const api = fakeRazorpay();
  const provider = razorpayProvider({ keyId: KEY_ID, keySecret: KEY_SECRET, webhookSecret: WEBHOOK_SECRET, fetch: api.fetchImpl });
  const payments = createPayments({ providers: [provider] });
  return { api, provider, payments };
};

runProviderConformance({
  create: () => setup().provider,
  invalidWebhook: { rawBody: '{}', headers: { 'x-razorpay-signature': 'deadbeef' } },
  test: { describe, it, expect },
});

describe('razorpay adapter', () => {
  it('creates an order and hands the browser only public values', async () => {
    const { api, payments, provider } = setup();
    const p = await payments.createPayment('razorpay', { amount: 49900, currency: 'inr', orderId: 'shop-1' });
    expect(p.providerPaymentId).toMatch(/^order_/);
    expect(p.clientAction).toEqual({
      type: 'custom',
      data: { provider: 'razorpay', keyId: KEY_ID, orderId: p.providerPaymentId, amount: 49900, currency: 'INR' },
    });
    const sent = api.requests[0]!;
    expect(sent.body).toMatchObject({ amount: 49900, currency: 'INR', receipt: p.id, notes: { paymentId: p.id, orderId: 'shop-1' } });
    const exposed = JSON.stringify([p.clientAction, provider.publicConfig?.()]);
    expect(exposed).not.toContain(KEY_SECRET);
    expect(exposed).not.toContain(WEBHOOK_SECRET);
  });

  it('settles from a signed payment.captured webhook and ignores the duplicate', async () => {
    const { api, payments } = setup();
    const p = await payments.createPayment('razorpay', { amount: 10000, currency: 'INR' });
    const hook = webhook('payment.captured', api.pay(p.providerPaymentId), 'evt_same');
    expect(await payments.handleWebhook('razorpay', hook)).toMatchObject({ handled: true });
    expect(await payments.handleWebhook('razorpay', hook)).toEqual({ handled: false, reason: 'duplicate' });
    expect((await payments.getPayment(p.id))?.status).toBe('captured');
  });

  it('a failed attempt followed by a successful retry ends captured', async () => {
    const { api, payments } = setup();
    const p = await payments.createPayment('razorpay', { amount: 10000, currency: 'INR' });
    await payments.handleWebhook('razorpay', webhook('payment.failed', api.pay(p.providerPaymentId, 'failed')));
    expect((await payments.getPayment(p.id))?.status).toBe('failed');
    await payments.handleWebhook('razorpay', webhook('payment.captured', api.pay(p.providerPaymentId)));
    expect((await payments.getPayment(p.id))?.status).toBe('captured');
  });

  it('a late failure of another attempt does not undo a capture', async () => {
    const { api, payments } = setup();
    const p = await payments.createPayment('razorpay', { amount: 10000, currency: 'INR' });
    await payments.handleWebhook('razorpay', webhook('payment.captured', api.pay(p.providerPaymentId)));
    await payments.handleWebhook('razorpay', webhook('payment.failed', api.pay(p.providerPaymentId, 'failed')));
    expect((await payments.getPayment(p.id))?.status).toBe('captured');
  });

  it('authorize, capture, then partial and full refunds (with Razorpay idempotency header)', async () => {
    const { api, payments } = setup();
    const p = await payments.createPayment('razorpay', { amount: 10000, currency: 'INR' });
    await payments.handleWebhook('razorpay', webhook('payment.authorized', api.pay(p.providerPaymentId, 'authorized')));
    expect((await payments.getPayment(p.id))?.status).toBe('authorized');
    expect((await payments.capture(p.id)).status).toBe('captured');

    const partial = await payments.refund(p.id, { amount: 2500, idempotencyKey: 'order:42:refund' });
    expect(partial).toMatchObject({ status: 'partially_refunded', refundedAmount: 2500 });
    const header = api.requests.at(-1)!.headers.get('x-refund-idempotency')!;
    expect(header).toMatch(/^[A-Za-z0-9_-]{10,36}$/); // ":" is not allowed by Razorpay, so it was hashed

    expect(await payments.refund(p.id)).toMatchObject({ status: 'refunded', refundedAmount: 10000 });
  });

  it('refund.processed webhook updates the refunded total', async () => {
    const { api, payments } = setup();
    const p = await payments.createPayment('razorpay', { amount: 10000, currency: 'INR' });
    const paid = api.pay(p.providerPaymentId);
    await payments.handleWebhook('razorpay', webhook('payment.captured', paid));
    const snapshot = { ...paid, amount_refunded: 3000 };
    await payments.handleWebhook('razorpay', webhook('refund.processed', snapshot));
    expect(await payments.getPayment(p.id)).toMatchObject({ status: 'partially_refunded', refundedAmount: 3000 });
  });

  it('treats an auto-refund of an uncaptured payment as canceled', async () => {
    const { api, payments } = setup();
    const p = await payments.createPayment('razorpay', { amount: 10000, currency: 'INR' });
    const auth = api.pay(p.providerPaymentId, 'authorized');
    await payments.handleWebhook('razorpay', webhook('payment.authorized', auth));
    await payments.handleWebhook('razorpay', webhook('refund.processed', { ...auth, status: 'refunded', captured: false, amount_refunded: 10000 }));
    expect((await payments.getPayment(p.id))?.status).toBe('canceled');
  });

  it('capture is safe to retry after it already succeeded', async () => {
    const { api, provider } = setup();
    const order = await provider.createPayment({ paymentId: 'x', amount: 500, currency: 'INR', idempotencyKey: 'k' });
    api.pay(order.providerPaymentId, 'captured');
    expect((await provider.capture!(order.providerPaymentId, { idempotencyKey: 'c' })).status).toBe('captured');
  });

  it('sync repairs a payment whose webhook never arrived', async () => {
    const { api, payments } = setup();
    const p = await payments.createPayment('razorpay', { amount: 10000, currency: 'INR' });
    api.pay(p.providerPaymentId, 'failed');
    api.pay(p.providerPaymentId, 'captured');
    expect((await payments.sync(p.id)).status).toBe('captured');
  });

  it('rejects bad and missing signatures', async () => {
    const { api, payments } = setup();
    const p = await payments.createPayment('razorpay', { amount: 10000, currency: 'INR' });
    const hook = webhook('payment.captured', api.pay(p.providerPaymentId));
    await expect(
      payments.handleWebhook('razorpay', { rawBody: hook.rawBody, headers: { ...hook.headers, 'x-razorpay-signature': '0'.repeat(64) } }),
    ).rejects.toMatchObject({ code: 'webhook_verification_failed' });
    await expect(payments.handleWebhook('razorpay', { rawBody: hook.rawBody, headers: {} })).rejects.toMatchObject({
      code: 'webhook_verification_failed',
    });
    // Tampered body with the original signature.
    await expect(
      payments.handleWebhook('razorpay', { rawBody: hook.rawBody.replace('10000', '1'), headers: hook.headers }),
    ).rejects.toMatchObject({ code: 'webhook_verification_failed' });
  });

  it('ignores events it does not handle and payments outside Orders', async () => {
    const { provider } = setup();
    const p: RazorpayPayment = { id: 'pay_x', order_id: null, amount: 100, currency: 'INR', status: 'captured' };
    expect(await provider.verifyWebhook(webhook('payment.captured', p))).toBeNull();
    expect(await provider.verifyWebhook(webhook('payment.dispute.created', { ...p, order_id: 'order_1' }))).toBeNull();
  });

  it('maps errors: 400 invalid_request, 401 without secrets, 5xx retryable', async () => {
    const { api, payments } = setup();
    await expect(payments.createPayment('razorpay', { amount: 50, currency: 'INR' })).rejects.toMatchObject({
      code: 'invalid_request',
      message: 'The amount must be at least INR 1.00',
    });
    api.failOnce(503);
    await expect(payments.createPayment('razorpay', { amount: 500, currency: 'INR' })).rejects.toMatchObject({
      code: 'provider_error',
      retryable: true,
    });
    const wrong = razorpayProvider({ keyId: KEY_ID, keySecret: 'wrong', webhookSecret: WEBHOOK_SECRET, fetch: api.fetchImpl });
    const err = await wrong.createPayment({ paymentId: 'p', amount: 500, currency: 'INR', idempotencyKey: 'k' }).catch((e) => e);
    expect(err).toMatchObject({ code: 'provider_error', retryable: false });
    expect(err.message).not.toContain('wrong');
  });

  it('reports network failures as retryable', async () => {
    const provider = razorpayProvider({
      keyId: KEY_ID,
      keySecret: KEY_SECRET,
      webhookSecret: WEBHOOK_SECRET,
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await expect(provider.createPayment({ paymentId: 'p', amount: 500, currency: 'INR', idempotencyKey: 'k' })).rejects.toMatchObject({
      code: 'provider_error',
      retryable: true,
    });
  });
});

describe('helpers', () => {
  it('verifyCheckoutSignature matches Razorpay\'s order_id|payment_id HMAC', async () => {
    const signature = createHmac('sha256', KEY_SECRET).update('order_1|pay_1').digest('hex');
    expect(await verifyCheckoutSignature({ orderId: 'order_1', paymentId: 'pay_1', signature, keySecret: KEY_SECRET })).toBe(true);
    expect(await verifyCheckoutSignature({ orderId: 'order_1', paymentId: 'pay_2', signature, keySecret: KEY_SECRET })).toBe(false);
  });

  it('summarizeAttempts picks the most advanced attempt', () => {
    const base = { order_id: 'o', amount: 100, currency: 'INR' };
    expect(summarizeAttempts([]).status).toBe('pending');
    expect(summarizeAttempts([{ ...base, id: 'a', status: 'failed' }]).status).toBe('failed');
    expect(
      summarizeAttempts([
        { ...base, id: 'a', status: 'failed' },
        { ...base, id: 'b', status: 'captured', captured: true },
      ]).status,
    ).toBe('captured');
  });
});

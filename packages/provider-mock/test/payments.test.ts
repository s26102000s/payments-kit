import { describe, expect, it, vi } from 'vitest';
import { createPayments, PaymentError } from '@payments-kit/core';
import { mockProvider } from '../src/index';

const setup = (extra = {}) => {
  const mock = mockProvider();
  const payments = createPayments({ providers: [mock], ...extra });
  return { mock, payments };
};

describe('createPayments', () => {
  it('rejects duplicate ids and unknown enabled ids', () => {
    expect(() => createPayments({ providers: [mockProvider(), mockProvider()] })).toThrow(/Duplicate/);
    expect(() => createPayments({ providers: [mockProvider()], enabled: ['nope'] })).toThrow(/unknown/);
  });

  it('lists only enabled methods and supports runtime toggles', async () => {
    const a = mockProvider({ id: 'a' });
    const b = mockProvider({ id: 'b' });
    const payments = createPayments({ providers: [a, b], enabled: ['a'] });
    expect((await payments.listMethods()).map((m) => m.id)).toEqual(['a']);
    payments.enable('b');
    payments.disable('a');
    expect((await payments.listMethods()).map((m) => m.id)).toEqual(['b']);
  });

  it('supports a per-request enabled resolver', async () => {
    const a = mockProvider({ id: 'a' });
    const payments = createPayments({
      providers: [a],
      enabled: (_id, ctx) => (ctx as { country: string }).country === 'IN',
    });
    expect(await payments.listMethods({ country: 'US' })).toEqual([]);
    expect(await payments.listMethods({ country: 'IN' })).toHaveLength(1);
  });

  it('refuses to create payments on a disabled provider', async () => {
    const { payments } = setup({ enabled: [] });
    await expect(payments.createPayment('mock', { amount: 100, currency: 'USD' })).rejects.toMatchObject({
      code: 'provider_disabled',
    });
  });

  it('validates amount and currency', async () => {
    const { payments } = setup();
    for (const input of [
      { amount: 10.5, currency: 'USD' },
      { amount: 0, currency: 'USD' },
      { amount: 100, currency: 'DOLLARS' },
    ]) {
      await expect(payments.createPayment('mock', input)).rejects.toBeInstanceOf(PaymentError);
    }
  });

  it('returns the original payment for a repeated idempotency key', async () => {
    const { payments } = setup();
    const input = { amount: 500, currency: 'usd', idempotencyKey: 'k1' };
    const first = await payments.createPayment('mock', input);
    const second = await payments.createPayment('mock', input);
    expect(second.id).toBe(first.id);
    expect(first.currency).toBe('USD');
  });
});

describe('webhooks', () => {
  it('applies events, ignores duplicates and out-of-order updates', async () => {
    const onEvent = vi.fn();
    const { mock, payments } = setup({ onEvent });
    const p = await payments.createPayment('mock', { amount: 1000, currency: 'USD' });

    const captured = mock.simulate(p.providerPaymentId, 'captured', { eventId: 'e1' });
    expect(await payments.handleWebhook('mock', captured)).toMatchObject({ handled: true });
    expect(await payments.handleWebhook('mock', captured)).toEqual({ handled: false, reason: 'duplicate' });
    expect(onEvent).toHaveBeenCalledTimes(1);

    await payments.handleWebhook('mock', mock.simulate(p.providerPaymentId, 'processing', { eventId: 'e2' }));
    expect((await payments.getPayment(p.id))?.status).toBe('captured');
  });

  it('rejects bad signatures', async () => {
    const { payments } = setup();
    await expect(
      payments.handleWebhook('mock', { rawBody: '{}', headers: { 'x-mock-signature': 'wrong' } }),
    ).rejects.toMatchObject({ code: 'webhook_verification_failed' });
  });

  it('still settles payments after the provider is disabled', async () => {
    const { mock, payments } = setup();
    const p = await payments.createPayment('mock', { amount: 1000, currency: 'USD' });
    payments.disable('mock');
    await payments.handleWebhook('mock', mock.simulate(p.providerPaymentId, 'captured'));
    expect((await payments.getPayment(p.id))?.status).toBe('captured');
  });

  it('allows redelivery after a failure (unknown payment is retryable)', async () => {
    const { mock, payments } = setup();
    const req = mock.simulate('mock_pay_unknown', 'captured', { eventId: 'e9' });
    await expect(payments.handleWebhook('mock', req)).rejects.toMatchObject({ retryable: true });
    await expect(payments.handleWebhook('mock', req)).rejects.toMatchObject({ retryable: true });
  });
});

describe('concurrency and reconciliation', () => {
  it('concurrent creates with one idempotency key yield one payment', async () => {
    const { payments } = setup();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => payments.createPayment('mock', { amount: 100, currency: 'USD', idempotencyKey: 'once' })),
    );
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
  });

  it('refuses to hand one owner\'s payment to another through a shared key', async () => {
    const { payments } = setup();
    await payments.createPayment('mock', { amount: 100, currency: 'USD', idempotencyKey: 'k', owner: 'a' });
    await expect(
      payments.createPayment('mock', { amount: 100, currency: 'USD', idempotencyKey: 'k', owner: 'b' }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('concurrent webhooks never lose the highest status or refunded total', async () => {
    const { mock, payments } = setup();
    const p = await payments.createPayment('mock', { amount: 1000, currency: 'USD' });
    const events = [
      mock.simulate(p.providerPaymentId, 'processing', { eventId: 'e1' }),
      mock.simulate(p.providerPaymentId, 'captured', { eventId: 'e2' }),
      mock.simulate(p.providerPaymentId, 'partially_refunded', { eventId: 'e3', refundedAmount: 300 }),
      mock.simulate(p.providerPaymentId, 'partially_refunded', { eventId: 'e4', refundedAmount: 700 }),
    ];
    await Promise.all(events.map((e) => payments.handleWebhook('mock', e)));
    expect(await payments.getPayment(p.id)).toMatchObject({ status: 'partially_refunded', refundedAmount: 700 });
  });

  it('sync repairs a payment whose webhook was missed', async () => {
    const { mock, payments } = setup();
    const p = await payments.createPayment('mock', { amount: 1000, currency: 'USD' });
    await mock.capture!(p.providerPaymentId, { idempotencyKey: 'x' }); // gateway moved on, no webhook delivered
    expect((await payments.getPayment(p.id))?.status).toBe('requires_action');
    expect((await payments.sync(p.id)).status).toBe('captured');
  });

  it('sync is unsupported when the adapter has no retrieve', async () => {
    const base = mockProvider();
    const { retrieve: _omit, ...noRetrieve } = base;
    const payments = createPayments({ providers: [noRetrieve as typeof base] });
    const p = await payments.createPayment('mock', { amount: 100, currency: 'USD' });
    await expect(payments.sync(p.id)).rejects.toMatchObject({ code: 'unsupported_operation' });
  });
});

describe('capture and refund', () => {
  it('marks a payment refunded when the refunded total reaches the amount, even if the adapter says partial', async () => {
    const base = mockProvider();
    // An adapter (like Stripe's) that always answers "partially_refunded" without totals.
    const vague = { ...base, refund: async () => ({ status: 'partially_refunded' as const }) };
    const payments = createPayments({ providers: [vague] });
    const p = await payments.createPayment('mock', { amount: 1000, currency: 'USD' });
    await payments.handleWebhook('mock', base.simulate(p.providerPaymentId, 'captured'));
    expect(await payments.refund(p.id)).toMatchObject({ status: 'refunded', refundedAmount: 1000 });
  });

  it('enforces state and refundable balance', async () => {
    const { mock, payments } = setup();
    const p = await payments.createPayment('mock', { amount: 1000, currency: 'USD' });
    await expect(payments.refund(p.id)).rejects.toMatchObject({ code: 'invalid_state' });

    await payments.handleWebhook('mock', mock.simulate(p.providerPaymentId, 'authorized'));
    expect((await payments.capture(p.id)).status).toBe('captured');

    expect((await payments.refund(p.id, { amount: 400 })).status).toBe('partially_refunded');
    await expect(payments.refund(p.id, { amount: 700 })).rejects.toMatchObject({ code: 'invalid_request' });
    const done = await payments.refund(p.id, { amount: 600 });
    expect(done).toMatchObject({ status: 'refunded', refundedAmount: 1000 });
  });
});

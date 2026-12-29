import { describe, expect, it, vi } from 'vitest';
import { canTransition, createMemoryStore, createPayments, redact, REDACTED, startReconciler } from '@payments-kit/core';
import { mockProvider } from '../src/index';

describe('canTransition', () => {
  it('lets a retry succeed after a failed attempt, but not via stale in-flight states', () => {
    expect(canTransition('failed', 'captured')).toBe(true);
    expect(canTransition('failed', 'authorized')).toBe(true);
    expect(canTransition('failed', 'processing')).toBe(false);
    expect(canTransition('failed', 'pending')).toBe(false);
  });

  it('never moves backwards or out of final states', () => {
    expect(canTransition('captured', 'processing')).toBe(false);
    expect(canTransition('captured', 'failed')).toBe(false);
    expect(canTransition('refunded', 'captured')).toBe(false);
    expect(canTransition('canceled', 'captured')).toBe(false);
    expect(canTransition('processing', 'failed')).toBe(true);
  });
});

describe('redact', () => {
  it('masks secret keys and known secret formats, deeply, without mutating input', () => {
    const input = {
      secretKey: 'sk_test_abc',
      nested: { authorization: 'Bearer abc.def', note: 'key is sk_live_XYZ123 and whsec_abc' },
      list: [{ password: 'p' }, 'pi_123_secret_456'],
      amount: 100,
      empty: '',
    };
    const out = redact(input);
    expect(out.secretKey).toBe(REDACTED);
    expect(out.nested.authorization).toBe(REDACTED);
    expect(out.nested.note).toBe(`key is ${REDACTED} and ${REDACTED}`);
    expect(out.list).toEqual([{ password: REDACTED }, REDACTED]);
    expect(out.amount).toBe(100);
    expect(out.empty).toBe('');
    expect(input.secretKey).toBe('sk_test_abc');
  });

  it('handles errors and cycles', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(redact(cyclic).self).toBe('[Circular]');
    expect(redact(new Error('bad key sk_test_1'))).toEqual({ name: 'Error', message: `bad key ${REDACTED}` });
  });
});

describe('reconcile', () => {
  const old = (ms: number) => new Date(Date.now() - ms);

  it('syncs stale payments, skips providers without retrieve, and reports failures', async () => {
    const store = createMemoryStore();
    const mock = mockProvider();
    const { retrieve: _r, ...blind } = mockProvider({ id: 'blind' });
    const payments = createPayments({ providers: [mock, blind as typeof mock], store });

    const stale = await payments.createPayment('mock', { amount: 100, currency: 'USD' });
    const fresh = await payments.createPayment('mock', { amount: 100, currency: 'USD' });
    const noRetrieve = await payments.createPayment('blind', { amount: 100, currency: 'USD' });
    await mock.capture!(stale.providerPaymentId, { idempotencyKey: 'x' }); // gateway moved on, webhook lost
    await store.update(stale.id, { updatedAt: old(60 * 60_000) });
    await store.update(noRetrieve.id, { updatedAt: old(60 * 60_000) });

    const result = await payments.reconcile();
    expect(result).toEqual({ checked: 1, changed: 1, skipped: 1, failed: [] });
    expect((await payments.getPayment(stale.id))?.status).toBe('captured');
    expect((await payments.getPayment(fresh.id))?.status).toBe('requires_action'); // too recent, untouched
  });

  it('does not keep re-checking the same unchanged payment', async () => {
    const store = createMemoryStore();
    const payments = createPayments({ providers: [mockProvider()], store });
    const p = await payments.createPayment('mock', { amount: 100, currency: 'USD' });
    await store.update(p.id, { updatedAt: old(60 * 60_000) });
    expect((await payments.reconcile()).checked).toBe(1);
    expect((await payments.reconcile()).checked).toBe(0);
  });

  it('startReconciler runs on an interval and stops', async () => {
    vi.useFakeTimers();
    try {
      const payments = createPayments({ providers: [mockProvider()] });
      const onResult = vi.fn();
      const stop = startReconciler(payments, { intervalMs: 1000, onResult });
      await vi.advanceTimersByTimeAsync(3100);
      expect(onResult).toHaveBeenCalledTimes(3);
      stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(onResult).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

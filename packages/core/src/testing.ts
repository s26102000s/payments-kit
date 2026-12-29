import { PaymentError } from './errors.js';
import type { PaymentProvider } from './provider.js';
import type { PaymentStore } from './store.js';
import type { PaymentRecord, WebhookRequest } from './types.js';

/** Minimal test-runner surface so the suite works with Vitest, Jest or node:test. */
export interface TestApi {
  describe: (name: string, fn: () => void) => void;
  it: (name: string, fn: () => void | Promise<void>) => void;
  expect: (value: unknown) => any;
}

export interface ConformanceOptions {
  /** Returns a fresh provider wired to a sandbox or fake. */
  create: () => PaymentProvider | Promise<PaymentProvider>;
  /** A webhook request with an invalid signature. Must be rejected. */
  invalidWebhook: WebhookRequest;
  test: TestApi;
}

/**
 * Checks the behaviors the core relies on. Run it against every adapter, including your own.
 */
export function runProviderConformance({ create, invalidWebhook, test }: ConformanceOptions): void {
  const { describe, it, expect } = test;

  describe('PaymentProvider conformance', () => {
    it('declares id and capabilities', async () => {
      const p = await create();
      expect(typeof p.id).toBe('string');
      expect(p.id.length > 0).toBe(true);
      for (const key of ['capture', 'cancel', 'refund', 'partialRefund'] as const) {
        expect(typeof p.capabilities[key]).toBe('boolean');
      }
    });

    it('implements every operation it claims to support', async () => {
      const p = await create();
      if (p.capabilities.capture) expect(typeof p.capture).toBe('function');
      if (p.capabilities.cancel) expect(typeof p.cancel).toBe('function');
      if (p.capabilities.refund) expect(typeof p.refund).toBe('function');
    });

    it('does not expose secrets in publicConfig', async () => {
      const p = await create();
      const text = JSON.stringify(p.publicConfig?.() ?? {}).toLowerCase();
      expect(/secret|private|password/.test(text)).toBe(false);
    });

    it('createPayment returns a provider id, status and client action', async () => {
      const p = await create();
      const result = await p.createPayment({
        paymentId: 'pay_conformance',
        amount: 1000,
        currency: 'USD',
        idempotencyKey: 'conformance-1',
      });
      expect(typeof result.providerPaymentId).toBe('string');
      expect(typeof result.status).toBe('string');
      expect(typeof result.clientAction.type).toBe('string');
    });

    it('rejects webhooks with an invalid signature', async () => {
      const p = await create();
      let caught: unknown;
      try {
        await p.verifyWebhook(invalidWebhook);
      } catch (error) {
        caught = error;
      }
      expect(caught instanceof PaymentError).toBe(true);
      expect((caught as PaymentError).code).toBe('webhook_verification_failed');
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Store conformance
// ---------------------------------------------------------------------------------------------

export interface StoreConformanceOptions {
  /** Returns a store backed by an EMPTY database (or a fresh table prefix) on every call. */
  create: () => PaymentStore | Promise<PaymentStore>;
  test: TestApi;
}

let recordCounter = 0;
function sampleRecord(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  const n = ++recordCounter;
  const now = new Date(1_700_000_000_000 + n);
  return {
    id: `pay_${n}_${Math.random().toString(36).slice(2, 10)}`,
    providerId: 'stripe',
    providerPaymentId: `pi_${n}_${Math.random().toString(36).slice(2, 10)}`,
    status: 'pending',
    amount: 1999,
    currency: 'USD',
    refundedAmount: 0,
    idempotencyKey: `key_${n}_${Math.random().toString(36).slice(2, 10)}`,
    clientAction: { type: 'client_secret', clientSecret: 'cs_test' },
    version: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

/**
 * Verifies a PaymentStore implementation, including behavior under concurrent callers.
 * Run it against every store you write, whatever the database.
 */
export function runStoreConformance({ create, test }: StoreConformanceOptions): void {
  const { describe, it, expect } = test;

  describe('PaymentStore conformance', () => {
    it('round-trips every field', async () => {
      const store = await create();
      const input = sampleRecord({
        orderId: 'order_1',
        owner: 'user_1',
        metadata: { a: 'b', unicode: 'ü€ ₹ 支付' },
        clientAction: { type: 'redirect', url: 'https://example.com/pay?x=1' },
        amount: 9_007_199_254_740, // large but safe integer
      });
      const saved = await store.insert(input);
      expect(saved.id).toBe(input.id);
      const loaded = await store.get(input.id);
      expect(loaded).toEqual(input);
      expect(loaded!.createdAt instanceof Date).toBe(true);
      expect(typeof loaded!.amount).toBe('number');
    });

    it('returns null for unknown records', async () => {
      const store = await create();
      expect(await store.get('nope')).toBe(null);
      expect(await store.findByProviderPaymentId('stripe', 'nope')).toBe(null);
      expect(await store.findByIdempotencyKey('stripe', 'nope')).toBe(null);
    });

    it('finds by provider payment id and idempotency key, scoped per provider', async () => {
      const store = await create();
      const a = await store.insert(sampleRecord());
      expect((await store.findByProviderPaymentId('stripe', a.providerPaymentId))!.id).toBe(a.id);
      expect((await store.findByIdempotencyKey('stripe', a.idempotencyKey))!.id).toBe(a.id);
      expect(await store.findByIdempotencyKey('razorpay', a.idempotencyKey)).toBe(null);
      // The same key under another provider is a different payment.
      const b = await store.insert(sampleRecord({ providerId: 'razorpay', idempotencyKey: a.idempotencyKey }));
      expect(b.id === a.id).toBe(false);
    });

    it('insert returns the existing record for a duplicate idempotency key', async () => {
      const store = await create();
      const first = await store.insert(sampleRecord({ idempotencyKey: 'dup' }));
      const second = await store.insert(sampleRecord({ idempotencyKey: 'dup' }));
      expect(second.id).toBe(first.id);
    });

    it('is atomic: concurrent inserts with one idempotency key store exactly one record', async () => {
      const store = await create();
      const results = await Promise.all(
        Array.from({ length: 10 }, () => store.insert(sampleRecord({ idempotencyKey: 'race' }))),
      );
      expect(new Set(results.map((r) => r.id)).size).toBe(1);
    });

    it('update applies the patch and increments version', async () => {
      const store = await create();
      const r = await store.insert(sampleRecord());
      const u = await store.update(r.id, { status: 'captured', refundedAmount: 5 }, 0);
      expect(u!.status).toBe('captured');
      expect(u!.refundedAmount).toBe(5);
      expect(u!.version).toBe(1);
      expect((await store.get(r.id))!.version).toBe(1);
    });

    it('update returns null on a stale version and changes nothing', async () => {
      const store = await create();
      const r = await store.insert(sampleRecord());
      await store.update(r.id, { status: 'processing' }, 0);
      expect(await store.update(r.id, { status: 'failed' }, 0)).toBe(null);
      expect((await store.get(r.id))!.status).toBe('processing');
    });

    it('update without an expected version always applies; unknown id throws', async () => {
      const store = await create();
      const r = await store.insert(sampleRecord());
      expect((await store.update(r.id, { status: 'captured' }))!.status).toBe('captured');
      let threw = false;
      try {
        await store.update('missing', { status: 'captured' }, 0);
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
    });

    it('is atomic: of many concurrent updates with the same version, exactly one wins', async () => {
      const store = await create();
      const r = await store.insert(sampleRecord());
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) => store.update(r.id, { refundedAmount: i + 1 }, 0)),
      );
      expect(results.filter((x) => x !== null).length).toBe(1);
      expect((await store.get(r.id))!.version).toBe(1);
    });

    it('is atomic: concurrent markEventProcessed returns true exactly once', async () => {
      const store = await create();
      const results = await Promise.all(Array.from({ length: 10 }, () => store.markEventProcessed('stripe', 'evt_1')));
      expect(results.filter(Boolean).length).toBe(1);
      expect(await store.markEventProcessed('stripe', 'evt_1')).toBe(false);
      expect(await store.markEventProcessed('razorpay', 'evt_1')).toBe(true);
    });

    it('listStale filters by status and dates, oldest first, honoring limit', async () => {
      const store = await create();
      const at = (ms: number) => new Date(1_800_000_000_000 + ms);
      const old1 = await store.insert(sampleRecord({ status: 'processing', createdAt: at(100), updatedAt: at(200) }));
      const old2 = await store.insert(sampleRecord({ status: 'pending', createdAt: at(100), updatedAt: at(150) }));
      await store.insert(sampleRecord({ status: 'captured', createdAt: at(100), updatedAt: at(150) })); // wrong status
      await store.insert(sampleRecord({ status: 'pending', createdAt: at(100), updatedAt: at(5_000) })); // too recent
      await store.insert(sampleRecord({ status: 'pending', createdAt: at(10), updatedAt: at(150) })); // too old to retry
      const query = { statuses: ['pending', 'processing'] as PaymentRecord['status'][], updatedBefore: at(1_000), createdAfter: at(50) };
      const found = await store.listStale({ ...query, limit: 10 });
      expect(found.map((r) => r.id)).toEqual([old2.id, old1.id]);
      expect((await store.listStale({ ...query, limit: 1 })).map((r) => r.id)).toEqual([old2.id]);
      expect(await store.listStale({ ...query, statuses: [], limit: 10 })).toEqual([]);
    });

    it('unmarkEventProcessed allows redelivery', async () => {
      const store = await create();
      expect(await store.markEventProcessed('stripe', 'evt_2')).toBe(true);
      await store.unmarkEventProcessed('stripe', 'evt_2');
      expect(await store.markEventProcessed('stripe', 'evt_2')).toBe(true);
    });
  });
}

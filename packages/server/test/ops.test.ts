import { describe, expect, it } from 'vitest';
import { createPayments } from '@payments-kit/core';
import { mockProvider } from '@payments-kit/provider-mock';
import { bearerAuth, createMemoryRateLimiter, createPaymentsHandler, type RequestLogEntry } from '../src/index';

describe('request logging', () => {
  it('logs route patterns, status and principal, and never secrets, headers or ids', async () => {
    const entries: RequestLogEntry[] = [];
    const mock = mockProvider();
    const handler = createPaymentsHandler({
      payments: createPayments({ providers: [mock] }),
      authenticate: bearerAuth((t) => (t === 'tok_secret_value' ? { id: 'user_1' } : null)),
      resolveIntent: () => ({ amount: 100, currency: 'USD' }),
      log: (e) => entries.push(e),
    });
    const auth = { authorization: 'Bearer tok_secret_value' };
    const created = await (
      await handler(new Request('http://x/payments/intents', { method: 'POST', body: '{"providerId":"mock"}', headers: auth }))
    ).json();
    await handler(new Request(`http://x/payments/intents/${created.payment.id}?x=1`, { headers: auth }));
    await handler(new Request('http://x/payments/methods'));

    expect(entries.map((e) => [e.route, e.status, e.principalId, e.errorCode])).toEqual([
      ['/intents', 201, 'user_1', undefined],
      ['/intents/:id', 200, 'user_1', undefined],
      ['/methods', 401, undefined, 'unauthorized'],
    ]);
    const text = JSON.stringify(entries);
    for (const leak of ['tok_secret_value', created.payment.id, 'mock_pay_', '_secret', 'x=1']) expect(text).not.toContain(leak);
  });

  it('logs the client-facing error message, but never the text of unexpected errors', async () => {
    const entries: RequestLogEntry[] = [];
    const handler = createPaymentsHandler({
      payments: createPayments({ providers: [mockProvider()], enabled: [] }),
      allowAnonymous: true,
      resolveIntent: () => ({ amount: 100, currency: 'USD' }),
      log: (e) => entries.push(e),
    });
    const crashing = createPaymentsHandler({
      payments: createPayments({ providers: [mockProvider()] }),
      allowAnonymous: true,
      resolveIntent: () => {
        throw new Error('db password hunter2 leaked');
      },
      log: (e) => entries.push(e),
    });
    const body = JSON.stringify({ providerId: 'mock' });
    await handler(new Request('http://x/payments/intents', { method: 'POST', body }));
    await crashing(new Request('http://x/payments/intents', { method: 'POST', body }));

    expect(entries[0]).toMatchObject({ status: 403, errorCode: 'provider_disabled', errorMessage: 'Payment provider "mock" is not enabled' });
    expect(entries[1]).toMatchObject({ status: 500, errorCode: 'internal_error', errorMessage: 'Internal error' });
    expect(JSON.stringify(entries)).not.toContain('hunter2');
  });

  it('a throwing logger does not break requests', async () => {
    const handler = createPaymentsHandler({
      payments: createPayments({ providers: [mockProvider()] }),
      allowAnonymous: true,
      resolveIntent: () => ({ amount: 100, currency: 'USD' }),
      log: () => {
        throw new Error('logger down');
      },
    });
    expect((await handler(new Request('http://x/payments/methods'))).status).toBe(200);
  });
});

describe('createMemoryRateLimiter', () => {
  const req = (ip?: string) => new Request('http://x', ip ? { headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` } } : {});

  it('limits per principal per window and recovers after the window', async () => {
    let now = 1_000_000;
    const realNow = Date.now;
    Date.now = () => now;
    try {
      const limit = createMemoryRateLimiter({ windowMs: 1000, max: 2 });
      const ctx = { action: 'intent.create' as const, principal: { id: 'a' }, request: req() };
      expect([limit(ctx), limit(ctx), limit(ctx)]).toEqual([true, true, false]);
      expect(limit({ ...ctx, principal: { id: 'b' } })).toBe(true); // separate bucket
      now += 1001;
      expect(limit(ctx)).toBe(true);
    } finally {
      Date.now = realNow;
    }
  });

  it('falls back to client IP, and skips webhooks unless asked', () => {
    const limit = createMemoryRateLimiter({ max: 1 });
    const anon = (ip: string) => ({ action: 'methods.list' as const, principal: null, request: req(ip) });
    expect([limit(anon('1.1.1.1')), limit(anon('1.1.1.1')), limit(anon('2.2.2.2'))]).toEqual([true, false, true]);
    const hook = { action: 'webhook' as const, principal: null, request: req('3.3.3.3') };
    expect([limit(hook), limit(hook), limit(hook)]).toEqual([true, true, true]);
    const strict = createMemoryRateLimiter({ max: 1, includeWebhooks: true });
    expect([strict(hook), strict(hook)]).toEqual([true, false]);
  });

  it('bounds memory with maxKeys', () => {
    const limit = createMemoryRateLimiter({ max: 1, maxKeys: 2 });
    const ctx = (id: string) => ({ action: 'intent.read' as const, principal: { id }, request: req() });
    limit(ctx('a'));
    limit(ctx('b'));
    limit(ctx('c')); // evicts "a"
    expect(limit(ctx('a'))).toBe(true);
  });

  it('plugs into the handler and returns 429', async () => {
    const handler = createPaymentsHandler({
      payments: createPayments({ providers: [mockProvider()] }),
      allowAnonymous: true,
      resolveIntent: () => ({ amount: 100, currency: 'USD' }),
      rateLimit: createMemoryRateLimiter({ max: 1 }),
    });
    expect((await handler(new Request('http://x/payments/methods'))).status).toBe(200);
    expect((await handler(new Request('http://x/payments/methods'))).status).toBe(429);
  });
});

import { describe, expect, it } from 'vitest';
import { createPayments } from '@payments-kit/core';
import { mockProvider } from '@payments-kit/provider-mock';
import { bearerAuth, createPaymentsHandler, type Principal } from '../src/index';

const users: Record<string, Principal> = { t1: { id: 'a' }, t2: { id: 'a:b' } };

const make = () =>
  createPaymentsHandler({
    payments: createPayments({ providers: [mockProvider()] }),
    authenticate: bearerAuth((token) => users[token] ?? null),
    resolveIntent: () => ({ amount: 1000, currency: 'USD' }),
  });

const createIntent = async (handler: (r: Request) => Promise<Response>, token: string, key: string) => {
  const res = await handler(
    new Request('http://x/payments/intents', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ providerId: 'mock' }),
    }),
  );
  return (await res.json()).payment.id as string;
};

describe('idempotency key namespacing', () => {
  it('does not mix up callers whose id and key join to the same string', async () => {
    const handler = make();
    // Joined naively with ":", both of these would be "a:b:c".
    const first = await createIntent(handler, 't1', 'b:c'); // principal "a", key "b:c"
    const second = await createIntent(handler, 't2', 'c'); // principal "a:b", key "c"
    expect(second).not.toBe(first);
  });

  it('still returns the same payment for the same caller and key', async () => {
    const handler = make();
    expect(await createIntent(handler, 't1', 'k1')).toBe(await createIntent(handler, 't1', 'k1'));
  });
});

describe('Node adapter body limit', () => {
  it('answers an oversized body with 413 instead of a generic 500', async () => {
    const { Readable } = await import('node:stream');
    const { toNodeListener } = await import('../src/node');
    const req = Object.assign(Readable.from([Buffer.alloc(600_000), Buffer.alloc(600_000)]), {
      method: 'POST',
      url: '/payments/webhooks/mock',
      headers: { host: 'localhost' },
      socket: {},
    });
    const sent: { status?: number; body?: string } = {};
    const res = {
      setHeader() {},
      end(body: string) {
        sent.body = body;
      },
      set statusCode(value: number) {
        sent.status = value;
      },
    };
    await toNodeListener(make())(req as never, res as never);
    expect(sent.status).toBe(413);
    expect(JSON.parse(sent.body!).error.code).toBe('payload_too_large');
  });
});

describe('webhook route input handling', () => {
  it('answers a malformed %-escape in the provider segment with 404, not 500', async () => {
    const handler = make();
    const res = await handler(new Request('http://x/payments/webhooks/%E0%A4%A', { method: 'POST', body: '{}' }));
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('provider_not_found');
  });
});

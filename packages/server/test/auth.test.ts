import { describe, expect, it } from 'vitest';
import { createPayments } from '@payments-kit/core';
import { mockProvider } from '@payments-kit/provider-mock';
import { apiKeyAuth, bearerAuth, createPaymentsHandler, type Principal } from '../src/index';

const users: Record<string, Principal> = { 'token-a': { id: 'user_a' }, 'token-b': { id: 'user_b' } };

const make = (extra: Partial<Parameters<typeof createPaymentsHandler>[0]> = {}) => {
  const mock = mockProvider();
  const handler = createPaymentsHandler({
    payments: createPayments({ providers: [mock] }),
    authenticate: bearerAuth((token) => users[token] ?? null),
    resolveIntent: () => ({ amount: 1000, currency: 'USD' }),
    ...extra,
  });
  return { mock, handler };
};

const req = (handler: (r: Request) => Promise<Response>, method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}) =>
  handler(
    new Request(`http://x${path}`, {
      method,
      ...(body !== undefined && { body: JSON.stringify(body) }),
      headers: { ...(token && { authorization: `Bearer ${token}` }), ...headers },
    }),
  );

describe('authentication', () => {
  it('refuses to be created without authenticate or allowAnonymous', () => {
    expect(() =>
      createPaymentsHandler({
        payments: createPayments({ providers: [mockProvider()] }),
        resolveIntent: () => ({ amount: 1, currency: 'USD' }),
      }),
    ).toThrow(/allowAnonymous/);
  });

  it('returns 401 without valid credentials', async () => {
    const { handler } = make();
    expect((await req(handler, 'GET', '/payments/methods')).status).toBe(401);
    expect((await req(handler, 'GET', '/payments/methods', 'wrong')).status).toBe(401);
    expect((await req(handler, 'GET', '/payments/methods', 'token-a')).status).toBe(200);
  });

  it('treats a throwing authenticate as unauthenticated and reports it', async () => {
    const errors: unknown[] = [];
    const { handler } = make({
      authenticate: () => {
        throw new Error('db down');
      },
      onError: (e) => errors.push(e),
    });
    expect((await req(handler, 'GET', '/payments/methods', 'token-a')).status).toBe(401);
    expect(errors).toHaveLength(1);
  });

  it('works with any scheme, e.g. an API key header', async () => {
    const { handler } = make({ authenticate: apiKeyAuth((k) => (k === 'sekret' ? { id: 'svc' } : null)) });
    const ok = await handler(new Request('http://x/payments/methods', { headers: { 'x-api-key': 'sekret' } }));
    expect(ok.status).toBe(200);
  });

  it('does not require auth for webhooks (the gateway signature is the credential)', async () => {
    const { mock, handler } = make();
    const hook = mock.simulate('mock_pay_unknown', 'captured');
    const res = await handler(new Request('http://x/payments/webhooks/mock', { method: 'POST', body: hook.rawBody, headers: hook.headers }));
    expect(res.status).toBe(404); // unknown payment, but not 401
  });
});

describe('authorization', () => {
  it('lets only the owner read a payment; others get 404', async () => {
    const { handler } = make();
    const created = await (await req(handler, 'POST', '/payments/intents', 'token-a', { providerId: 'mock' })).json();
    const id = created.payment.id;
    expect((await req(handler, 'GET', `/payments/intents/${id}`, 'token-a')).status).toBe(200);
    expect((await req(handler, 'GET', `/payments/intents/${id}`, 'token-b')).status).toBe(404);
  });

  it('applies a custom authorize policy and returns 403', async () => {
    const { handler } = make({ authorize: ({ action, principal }) => !(action === 'intent.create' && principal?.id === 'user_b') });
    expect((await req(handler, 'POST', '/payments/intents', 'token-a', { providerId: 'mock' })).status).toBe(201);
    expect((await req(handler, 'POST', '/payments/intents', 'token-b', { providerId: 'mock' })).status).toBe(403);
  });

  it('cannot replay another user\'s Idempotency-Key to obtain their payment', async () => {
    const { handler } = make();
    const headers = { 'idempotency-key': 'same-key' };
    const a = await (await req(handler, 'POST', '/payments/intents', 'token-a', { providerId: 'mock' }, headers)).json();
    const b = await (await req(handler, 'POST', '/payments/intents', 'token-b', { providerId: 'mock' }, headers)).json();
    expect(b.payment.id).not.toBe(a.payment.id);
    const aAgain = await (await req(handler, 'POST', '/payments/intents', 'token-a', { providerId: 'mock' }, headers)).json();
    expect(aAgain.payment.id).toBe(a.payment.id);
  });

  it('applies rateLimit with 429', async () => {
    let n = 0;
    const { handler } = make({ rateLimit: () => ++n <= 1 });
    expect((await req(handler, 'GET', '/payments/methods', 'token-a')).status).toBe(200);
    expect((await req(handler, 'GET', '/payments/methods', 'token-a')).status).toBe(429);
  });
});

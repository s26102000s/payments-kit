import { describe, expect, it } from 'vitest';
import { createPayments } from '@payments-kit/core';
import { mockProvider } from '@payments-kit/provider-mock';
import { createPaymentsHandler } from '../src/index';

const make = () => {
  const mock = mockProvider();
  const payments = createPayments({ providers: [mock] });
  const handler = createPaymentsHandler({
    payments,
    allowAnonymous: true,
    // Server decides the amount; the client's value is ignored.
    resolveIntent: () => ({ amount: 2500, currency: 'USD' }),
  });
  return { mock, payments, handler };
};

const call = (handler: (r: Request) => Promise<Response>, method: string, path: string, init: RequestInit = {}) =>
  handler(new Request(`http://localhost${path}`, { method, ...init }));

describe('createPaymentsHandler', () => {
  it('lists methods without secrets', async () => {
    const { handler } = make();
    const res = await call(handler, 'GET', '/payments/methods');
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.methods[0]).toMatchObject({ id: 'mock', config: { mode: 'mock' } });
  });

  it('creates an intent using the server-side amount and honors Idempotency-Key', async () => {
    const { handler } = make();
    const init = {
      body: JSON.stringify({ providerId: 'mock', amount: 1 }),
      headers: { 'content-type': 'application/json', 'idempotency-key': 'abc' },
    };
    const a = await (await call(handler, 'POST', '/payments/intents', init)).json();
    const b = await (await call(handler, 'POST', '/payments/intents', init)).json();
    expect(a.payment.amount).toBe(2500);
    expect(b.payment.id).toBe(a.payment.id);
    expect(a.payment).not.toHaveProperty('idempotencyKey');
  });

  it('maps errors to status codes and hides internals', async () => {
    const { handler } = make();
    const bad = await call(handler, 'POST', '/payments/intents', { body: '{"providerId":"nope"}' });
    expect(bad.status).toBe(404);
    const noBody = await call(handler, 'POST', '/payments/intents', { body: 'not json' });
    expect(noBody.status).toBe(400);
  });

  it('processes webhooks from the raw body and rejects bad signatures', async () => {
    const { mock, handler } = make();
    const created = await (
      await call(handler, 'POST', '/payments/intents', { body: JSON.stringify({ providerId: 'mock' }) })
    ).json();
    const providerPaymentId = created.payment.clientAction.clientSecret.replace('_secret', '');

    const hook = mock.simulate(providerPaymentId, 'captured');
    const ok = await call(handler, 'POST', '/payments/webhooks/mock', { body: hook.rawBody, headers: hook.headers });
    expect(ok.status).toBe(200);

    const status = await (await call(handler, 'GET', `/payments/intents/${created.payment.id}`)).json();
    expect(status.payment.status).toBe('captured');

    const bad = await call(handler, 'POST', '/payments/webhooks/mock', {
      body: hook.rawBody,
      headers: { 'x-mock-signature': 'wrong' },
    });
    expect(bad.status).toBe(400);
  });
});

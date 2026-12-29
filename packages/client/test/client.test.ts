import { describe, expect, it } from 'vitest';
import { createPayments } from '@payments-kit/core';
import { mockProvider } from '@payments-kit/provider-mock';
import { createPaymentsHandler } from '@payments-kit/server';
import { createPaymentsClient, PaymentsClientError } from '../src/index';

describe('client against the real server handler', () => {
  const mock = mockProvider();
  const handler = createPaymentsHandler({
    payments: createPayments({ providers: [mock] }),
    allowAnonymous: true,
    resolveIntent: () => ({ amount: 999, currency: 'EUR' }),
  });
  const client = createPaymentsClient({
    baseUrl: 'http://localhost/payments',
    fetch: (input, init) => handler(new Request(input as string, init)),
  });

  it('lists methods, creates an intent and reads it back', async () => {
    expect((await client.listMethods())[0]?.id).toBe('mock');
    const payment = await client.createIntent({ providerId: 'mock' }, { idempotencyKey: 'x1' });
    expect(payment).toMatchObject({ amount: 999, currency: 'EUR', status: 'requires_action' });
    expect((await client.getPayment(payment.id)).id).toBe(payment.id);
  });

  it('throws typed errors', async () => {
    await expect(client.createIntent({ providerId: 'missing' })).rejects.toMatchObject({
      code: 'provider_not_found',
      status: 404,
    });
    await expect(client.getPayment('nope')).rejects.toBeInstanceOf(PaymentsClientError);
  });

  it('waitForSettled returns once the webhook settles the payment', async () => {
    const payment = await client.createIntent({ providerId: 'mock' });
    const hook = mock.simulate(payment.clientAction.type === 'client_secret' ? payment.clientAction.clientSecret.replace('_secret', '') : '', 'captured');
    await handler(new Request('http://localhost/payments/webhooks/mock', { method: 'POST', body: hook.rawBody, headers: hook.headers }));
    expect((await client.waitForSettled(payment.id, { intervalMs: 10 })).status).toBe('captured');
  });
});

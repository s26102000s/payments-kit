import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { createPayments } from '@payments-kit/core';
import { runProviderConformance } from '@payments-kit/core/testing';
import { stripeProvider } from '../src/index';

const webhookSecret = 'whsec_test_secret';

// A fake client: no network calls.
const fakeClient = {
  paymentIntents: {
    create: async (params: { amount: number }) => ({
      id: 'pi_123',
      status: 'requires_payment_method',
      client_secret: 'pi_123_secret_abc',
      amount: params.amount,
    }),
  },
  webhooks: new Stripe('sk_test_dummy').webhooks,
} as unknown as Stripe;

const make = () =>
  stripeProvider({
    secretKey: 'sk_test_dummy',
    webhookSecret,
    publishableKey: 'pk_test_dummy',
    client: fakeClient,
  });

const signed = (event: object) => {
  const rawBody = JSON.stringify(event);
  const stripe = new Stripe('sk_test_dummy');
  const header = stripe.webhooks.generateTestHeaderString({ payload: rawBody, secret: webhookSecret });
  return { rawBody, headers: { 'stripe-signature': header } };
};

runProviderConformance({
  create: make,
  invalidWebhook: { rawBody: '{}', headers: { 'stripe-signature': 't=1,v1=bad' } },
  test: { describe, it, expect },
});

describe('stripe adapter', () => {
  it('exposes only the publishable key', () => {
    expect(JSON.stringify(make().publicConfig?.())).not.toContain('sk_');
  });

  it('settles a payment from a signed payment_intent.succeeded webhook', async () => {
    const payments = createPayments({ providers: [make()] });
    const payment = await payments.createPayment('stripe', { amount: 1500, currency: 'usd' });
    expect(payment.clientAction).toMatchObject({ type: 'client_secret', publishableKey: 'pk_test_dummy' });

    const hook = signed({
      id: 'evt_1',
      object: 'event',
      type: 'payment_intent.succeeded',
      created: 1_700_000_000,
      data: { object: { id: 'pi_123', object: 'payment_intent', status: 'succeeded' } },
    });
    await payments.handleWebhook('stripe', hook);
    expect((await payments.getPayment(payment.id))?.status).toBe('captured');
  });

  it('maps charge.refunded to refunded totals', async () => {
    const provider = make();
    const event = await provider.verifyWebhook(
      signed({
        id: 'evt_2',
        object: 'event',
        type: 'charge.refunded',
        created: 1_700_000_000,
        data: { object: { id: 'ch_1', object: 'charge', payment_intent: 'pi_123', amount: 1500, amount_refunded: 500 } },
      }),
    );
    expect(event).toMatchObject({ status: 'partially_refunded', refundedAmount: 500, providerPaymentId: 'pi_123' });
  });

  it('ignores unrelated events', async () => {
    const event = await make().verifyWebhook(
      signed({ id: 'evt_3', object: 'event', type: 'customer.created', created: 1, data: { object: {} } }),
    );
    expect(event).toBeNull();
  });
});

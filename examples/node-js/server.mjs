// Plain JavaScript. No TypeScript, no build step.
import http from 'node:http';
import { createPayments } from '@payments-kit/core';
import { mockProvider } from '@payments-kit/provider-mock';
import { createPaymentsHandler } from '@payments-kit/server';
import { toNodeListener } from '@payments-kit/server/node';

export const mock = mockProvider();

// Secrets live here, on the server. For Stripe you would add:
//   stripeProvider({ secretKey: process.env.STRIPE_SECRET_KEY, webhookSecret: ..., publishableKey: ... })
export const payments = createPayments({
  providers: [mock],
  enabled: ['mock'], // flip to [] to disable, or pass a function to decide per request
});

// Fake order store: the SERVER decides the amount, never the browser.
const orders = { order_1: { amount: 4999, currency: 'USD' } };

const handler = createPaymentsHandler({
  payments,
  // Demo only. A real app passes its own method, for example:
  //   authenticate: bearerAuth(async (token) => verifyJwt(token))   // import { bearerAuth } from '@payments-kit/server'
  allowAnonymous: true,
  resolveIntent: ({ body }) => {
    const order = orders[body.orderId];
    if (!order) throw new Error('Unknown order');
    return { ...order, orderId: body.orderId };
  },
});

export const server = http.createServer(toNodeListener(handler));

if (process.argv[1]?.endsWith('server.mjs')) {
  server.listen(3000, () => console.log('Payments API on http://localhost:3000/payments'));
}

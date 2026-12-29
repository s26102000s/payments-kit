// Server-only setup, shared by the route handlers. Secrets never reach the browser bundle:
// only files under app/api import this module.
import 'server-only';
import { createMemoryStore, createPayments, PaymentError, redact } from '@payments-kit/core';
import { razorpayProvider } from '@payments-kit/provider-razorpay';
import { bearerAuth, createPaymentsHandler } from '@payments-kit/server';

// Stand-ins for your auth (NextAuth, Clerk, your own sessions...) and your database.
const SESSIONS = new Map([
  ['token-alice', { id: 'alice' }],
  ['token-bob', { id: 'bob' }],
]);
export const userFrom = (request) =>
  SESSIONS.get(request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1] ?? '') ?? null;

function build() {
  const orders = new Map([['order-1', { id: 'order-1', owner: 'alice', amount: 49900, currency: 'INR', paid: false, paidEvents: 0 }]]);

  const payments = createPayments({
    providers: [
      razorpayProvider({
        keyId: process.env.RAZORPAY_KEY_ID,
        keySecret: process.env.RAZORPAY_KEY_SECRET,
        webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET,
        ...(process.env.RAZORPAY_BASE_URL && { baseUrl: process.env.RAZORPAY_BASE_URL }), // tests use a fake API
      }),
    ],
    store: createMemoryStore(), // use @payments-kit/store-sql in production: serverless instances share nothing
    onEvent: (_event, payment) => {
      const order = orders.get(payment.orderId);
      if (order && payment.status === 'captured') {
        order.paid = true;
        order.paidEvents += 1;
      }
    },
  });

  const handler = createPaymentsHandler({
    payments,
    basePath: '/api/payments',
    authenticate: bearerAuth((token) => SESSIONS.get(token) ?? null),
    resolveIntent: ({ body, principal }) => {
      const order = orders.get(String(body.orderId));
      if (!order || order.owner !== principal.id) throw new PaymentError('invalid_request', 'Unknown order');
      return { amount: order.amount, currency: order.currency, orderId: order.id };
    },
    onError: (error) => console.error('[payments]', redact(error)),
  });

  return { payments, handler, orders };
}

// One instance per server process. Created on first use, so `next build` never needs the secrets,
// and kept on globalThis so every route (and dev-mode reloads) share it.
export function getPayments() {
  globalThis.__paymentsKit ??= build();
  return globalThis.__paymentsKit;
}

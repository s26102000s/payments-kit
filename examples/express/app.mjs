// Express 5 + Razorpay. The payments handler is mounted BEFORE express.json(), because webhook
// signatures are computed over the exact bytes the gateway sent, and a JSON parser does not keep them.
import express from 'express';
import { createMemoryStore, createPayments, PaymentError, redact } from '@payments-kit/core';
import { razorpayProvider } from '@payments-kit/provider-razorpay';
import { bearerAuth, createPaymentsHandler } from '@payments-kit/server';
import { toNodeListener } from '@payments-kit/server/node';

// Stand-ins for your login system and your database.
const SESSIONS = new Map([
  ['token-alice', { id: 'alice' }],
  ['token-bob', { id: 'bob' }],
]);
const userFrom = (authorization) => SESSIONS.get(authorization?.match(/^Bearer\s+(.+)$/i)?.[1] ?? '') ?? null;

export function createApp(env = process.env) {
  const orders = new Map([['order-1', { id: 'order-1', owner: 'alice', amount: 49900, currency: 'INR', paid: false, paidEvents: 0 }]]);

  const payments = createPayments({
    providers: [
      razorpayProvider({
        keyId: env.RAZORPAY_KEY_ID,
        keySecret: env.RAZORPAY_KEY_SECRET,
        webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
        ...(env.RAZORPAY_BASE_URL && { baseUrl: env.RAZORPAY_BASE_URL }), // tests point this at a fake API
      }),
    ],
    store: createMemoryStore(), // use @payments-kit/store-sql (Postgres, MySQL, SQLite) in production
    // Runs once per new status, after the payment is saved. Duplicate webhooks do not call it again.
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
    authenticate: bearerAuth((token) => SESSIONS.get(token) ?? null),
    // The server decides the amount from its own order, never from the browser.
    resolveIntent: ({ body, principal }) => {
      const order = orders.get(String(body.orderId));
      if (!order || order.owner !== principal.id) throw new PaymentError('invalid_request', 'Unknown order');
      return { amount: order.amount, currency: order.currency, orderId: order.id };
    },
    onError: (error) => console.error('[payments]', redact(error)),
  });

  const app = express();
  app.use('/payments', toNodeListener(handler)); // 1. payments first: it reads the raw body itself
  app.use(express.json()); // 2. then the JSON parser for the rest of your API

  app.get('/orders/:id', (req, res) => {
    const user = userFrom(req.get('authorization'));
    const order = orders.get(req.params.id);
    if (!user || !order || order.owner !== user.id) return res.status(404).json({ error: 'Not found' });
    res.json({ id: order.id, paid: order.paid });
  });

  // Any other JSON route keeps working as usual.
  app.post('/orders/:id/notes', (req, res) => {
    const user = userFrom(req.get('authorization'));
    if (!user) return res.status(401).json({ error: 'Sign in first' });
    res.json({ orderId: req.params.id, note: req.body?.note ?? null });
  });

  return { app, handler, payments, orders };
}

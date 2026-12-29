import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createPayments, redact } from '@payments-kit/core';
import { stripeProvider } from '@payments-kit/provider-stripe';

const PORT = Number(process.env.PORT ?? 3000);
import { createPaymentsHandler } from '@payments-kit/server';
import { toNodeListener } from '@payments-kit/server/node';

const { STRIPE_SECRET_KEY, STRIPE_PUBLISHABLE_KEY, STRIPE_WEBHOOK_SECRET } = process.env;
if (!STRIPE_SECRET_KEY?.startsWith('sk_test_') || !STRIPE_PUBLISHABLE_KEY || !STRIPE_WEBHOOK_SECRET) {
  console.error('Set STRIPE_SECRET_KEY (sk_test_...), STRIPE_PUBLISHABLE_KEY and STRIPE_WEBHOOK_SECRET in .env');
  process.exit(1); // This example refuses live keys on purpose.
}

const payments = createPayments({
  providers: [
    stripeProvider({
      secretKey: STRIPE_SECRET_KEY,
      webhookSecret: STRIPE_WEBHOOK_SECRET,
      publishableKey: STRIPE_PUBLISHABLE_KEY,
    }),
  ],
  onEvent: (event, payment) => console.log(`[webhook] ${event.id} -> payment ${payment.id} is ${payment.status}`),
});

const handler = createPaymentsHandler({
  payments,
  allowAnonymous: true, // Demo only. A real app passes `authenticate`.
  onError: (error) => console.error('[error]', redact(error)),
  log: (entry) => console.log('[http]', JSON.stringify(entry)), // safe: no headers, bodies or secrets
  // The server decides the price. A real app would look up the order here.
  resolveIntent: () => ({ amount: 1999, currency: 'USD' }),
});
const api = toNodeListener(handler);

const page = readFileSync(new URL('./index.html', import.meta.url));
const clientSdk = readFileSync(new URL('../../packages/client/dist/index.js', import.meta.url));

http
  .createServer((req, res) => {
    if (req.url?.startsWith('/payments')) return api(req, res);
    if (req.url === '/client.js') {
      res.setHeader('content-type', 'text/javascript');
      return res.end(clientSdk);
    }
    res.setHeader('content-type', 'text/html');
    res.end(page);
  })
  .listen(PORT, () => console.log(`Open http://localhost:${PORT}`));

import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createPayments, redact, startReconciler } from '@payments-kit/core';
import { razorpayProvider } from '@payments-kit/provider-razorpay';
import { createMemoryRateLimiter, createPaymentsHandler } from '@payments-kit/server';
import { toNodeListener } from '@payments-kit/server/node';

const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET } = process.env;
const PORT = Number(process.env.PORT ?? 3000);
if (!RAZORPAY_KEY_ID?.startsWith('rzp_test_') || !RAZORPAY_KEY_SECRET || !RAZORPAY_WEBHOOK_SECRET) {
  console.error('Set RAZORPAY_KEY_ID (rzp_test_...), RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET in .env');
  process.exit(1); // This example refuses live keys on purpose.
}
const placeholders = Object.entries({ RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET })
  .filter(([, v]) => /your_|xxx|<.*>/i.test(v))
  .map(([k]) => k);
if (placeholders.length) {
  console.error(`Replace the placeholder value of ${placeholders.join(', ')} in .env with your real test value`);
  process.exit(1);
}

const payments = createPayments({
  providers: [
    razorpayProvider({ keyId: RAZORPAY_KEY_ID, keySecret: RAZORPAY_KEY_SECRET, webhookSecret: RAZORPAY_WEBHOOK_SECRET }),
  ],
  onEvent: (event, payment) => console.log(`[webhook] ${event.id} -> payment ${payment.id} is ${payment.status}`),
});

// Repairs payments whose webhook never arrived (asks Razorpay directly).
startReconciler(payments, { intervalMs: 60_000, olderThanMs: 2 * 60_000, onResult: (r) => r.checked && console.log('[reconcile]', r) });

const handler = createPaymentsHandler({
  payments,
  allowAnonymous: true, // Demo only. A real app passes `authenticate`.
  rateLimit: createMemoryRateLimiter({ max: 30 }),
  log: (entry) => console.log('[http]', JSON.stringify(entry)),
  onError: (error) => console.error('[error]', redact(error)),
  resolveIntent: () => ({ amount: 49900, currency: 'INR' }), // ₹499.00, decided by the server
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

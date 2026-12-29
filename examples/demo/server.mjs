// payments-kit live demo: one service for Render (or any Node host).
// Mock gateway always on; Razorpay and Stripe turn on when their TEST keys are set.
// Secrets come only from environment variables. Live keys are refused.
import http from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPayments, redact, startReconciler } from '@payments-kit/core';
import { mockProvider } from '@payments-kit/provider-mock';
import { razorpayProvider } from '@payments-kit/provider-razorpay';
import { stripeProvider } from '@payments-kit/provider-stripe';
import { createSqlStore, fromPg, fromSqlite, migrate } from '@payments-kit/store-sql';
import { createMemoryRateLimiter, createPaymentsHandler } from '@payments-kit/server';
import { toNodeListener } from '@payments-kit/server/node';

const env = process.env;
const PORT = Number(env.PORT ?? 3000);
const BASE_URL = (env.PUBLIC_URL ?? env.RENDER_EXTERNAL_URL ?? `http://localhost:${PORT}`).replace(/\/+$/, '');

// ---------- configuration (test keys only) ----------
const fail = (message) => {
  console.error(`[config] ${message}`);
  process.exit(1);
};
const placeholder = (v) => /your_|xxx|<.*>/i.test(v ?? '');
const randomSecret = () => crypto.randomUUID().replaceAll('-', '');

const providers = [];
const mock = mockProvider({ displayName: 'Mock gateway (no account needed)' });
providers.push(mock);

if (env.RAZORPAY_KEY_ID || env.RAZORPAY_KEY_SECRET) {
  if (!env.RAZORPAY_KEY_ID?.startsWith('rzp_test_')) fail('RAZORPAY_KEY_ID must be a test key (rzp_test_...). Live keys are refused.');
  if (!env.RAZORPAY_KEY_SECRET || placeholder(env.RAZORPAY_KEY_SECRET)) fail('RAZORPAY_KEY_SECRET is missing or a placeholder.');
  providers.push(
    razorpayProvider({
      keyId: env.RAZORPAY_KEY_ID,
      keySecret: env.RAZORPAY_KEY_SECRET,
      // Without a webhook secret, webhooks are rejected and the reconciler settles payments instead.
      webhookSecret: env.RAZORPAY_WEBHOOK_SECRET || randomSecret(),
    }),
  );
}
if (env.STRIPE_SECRET_KEY || env.STRIPE_PUBLISHABLE_KEY) {
  if (!env.STRIPE_SECRET_KEY?.startsWith('sk_test_') && !env.STRIPE_SECRET_KEY?.startsWith('rk_test_')) {
    fail('STRIPE_SECRET_KEY must be a test key (sk_test_ or rk_test_). Live keys are refused.');
  }
  if (!env.STRIPE_PUBLISHABLE_KEY?.startsWith('pk_test_')) fail('STRIPE_PUBLISHABLE_KEY must be a test key (pk_test_...).');
  providers.push(
    stripeProvider({
      secretKey: env.STRIPE_SECRET_KEY,
      publishableKey: env.STRIPE_PUBLISHABLE_KEY,
      webhookSecret: env.STRIPE_WEBHOOK_SECRET || randomSecret(),
    }),
  );
}

// ---------- storage: SQLite on local disk, or Postgres if DATABASE_URL is set ----------
async function createStore() {
  if (env.DATABASE_URL) {
    const { default: pg } = await import('pg');
    const executor = fromPg(new pg.Pool({ connectionString: env.DATABASE_URL, max: 5 }));
    await migrate(executor, 'postgres');
    return { store: createSqlStore({ executor, dialect: 'postgres' }), kind: 'postgres' };
  }
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const dir = env.DEMO_DATA_DIR ?? join(tmpdir(), 'payments-kit-demo');
  mkdirSync(dir, { recursive: true });
  const executor = fromSqlite(new DatabaseSync(join(dir, 'demo.db')));
  await migrate(executor, 'sqlite');
  return { store: createSqlStore({ executor, dialect: 'sqlite' }), kind: 'sqlite' };
}
const { store, kind: storeKind } = await createStore();

// ---------- live event feed (no personal data, short ids only) ----------
const events = [];
const record = (entry) => {
  events.unshift({ at: new Date().toISOString(), ...entry });
  events.length = Math.min(events.length, 100);
};
const short = (id) => String(id ?? '').slice(0, 8);

const payments = createPayments({
  providers,
  store,
  onEvent: (event, payment) =>
    record(
      event.status === payment.status
        ? { kind: 'applied', provider: event.providerId, payment: short(payment.id), status: payment.status }
        : {
            // Out-of-order or late update: the core refuses to move a payment backwards.
            kind: 'stale',
            provider: event.providerId,
            payment: short(payment.id),
            status: payment.status,
            detail: `gateway said ${event.status}, kept ${payment.status} (a late update cannot undo it)`,
          },
    ),
});

startReconciler(payments, {
  intervalMs: 60_000,
  olderThanMs: 60_000,
  maxAgeMs: 24 * 60 * 60_000,
  onResult: (r) => r.changed > 0 && record({ kind: 'reconciled', detail: `${r.changed} payment(s) repaired from the gateway` }),
  onError: (e) => console.error('[reconcile]', redact(e)),
});

// ---------- visitor sessions: an anonymous cookie, so visitors only see their own payments ----------
const COOKIE = 'pkdemo';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sessionOf = (request) => {
  const match = (request.headers.get('cookie') ?? '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return match && UUID.test(match[1]) ? match[1] : null;
};

const AMOUNTS = { mock: { amount: 1999, currency: 'USD' }, razorpay: { amount: 49900, currency: 'INR' }, stripe: { amount: 1999, currency: 'USD' } };
// Writes (create, refund) are limited tightly; status reads are polled by the page, so they get far more room.
const perVisitor = createMemoryRateLimiter({ windowMs: 60_000, max: 20 });
const perVisitorReads = createMemoryRateLimiter({ windowMs: 60_000, max: 240 });
const global = createMemoryRateLimiter({ windowMs: 60 * 60_000, max: 600, key: () => 'all' });
const limit = (ctx) => {
  if (ctx.action === 'intent.read' || ctx.action === 'methods.list') return perVisitorReads(ctx);
  return perVisitor(ctx) && (ctx.action !== 'intent.create' || global(ctx));
};

// The payments each visitor created (newest first, at most 10), so the page can list them after a reload.
const visitorPayments = new Map();
const rememberPayment = (session, paymentId) => {
  const ids = [paymentId, ...(visitorPayments.get(session) ?? []).filter((id) => id !== paymentId)].slice(0, 10);
  visitorPayments.delete(session); // keep Map order = recency
  visitorPayments.set(session, ids);
  if (visitorPayments.size > 5000) visitorPayments.delete(visitorPayments.keys().next().value);
};

const handler = createPaymentsHandler({
  payments,
  authenticate: (request) => {
    const id = sessionOf(request);
    return id ? { id } : null;
  },
  resolveIntent: ({ providerId }) => {
    const price = AMOUNTS[providerId];
    if (!price) throw new Error('No price configured');
    return { ...price, orderId: `demo-${Date.now()}` }; // the server decides the amount
  },
  rateLimit: limit,
  log: (entry) => console.log('[http]', JSON.stringify(entry)),
  onError: (error) => console.error('[error]', redact(error)),
});

// ---------- the app (Web Request -> Response) ----------
const pages = {
  '/': readFileSync(new URL('./index.html', import.meta.url)),
  '/react': readFileSync(new URL('./react.html', import.meta.url)),
};
const clientSdk = readFileSync(new URL('../../packages/client/dist/index.js', import.meta.url));
const reactSdk = readFileSync(new URL('../../packages/react/dist/index.js', import.meta.url));
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
const SECURITY = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY' };

async function app(request) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (url.pathname === '/healthz') return json(200, { ok: true });

  if (Object.hasOwn(pages, url.pathname) && method === 'GET') {
    const headers = { 'content-type': 'text/html; charset=utf-8', ...SECURITY };
    if (!sessionOf(request)) {
      const secure = (request.headers.get('x-forwarded-proto') ?? url.protocol).startsWith('https') ? '; Secure' : '';
      headers['set-cookie'] = `${COOKIE}=${crypto.randomUUID()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secure}`;
    }
    return new Response(pages[url.pathname], { headers });
  }

  if (url.pathname === '/client.js' || url.pathname === '/react.js') {
    const body = url.pathname === '/client.js' ? clientSdk : reactSdk;
    return new Response(body, { headers: { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=300', ...SECURITY } });
  }

  if (url.pathname === '/demo/info' && method === 'GET') {
    return json(200, {
      store: storeKind,
      gateways: providers.map((p) => p.id),
      webhookUrls: Object.fromEntries(providers.filter((p) => p.id !== 'mock').map((p) => [p.id, `${BASE_URL}/payments/webhooks/${p.id}`])),
      webhookSecretsSet: { razorpay: Boolean(env.RAZORPAY_WEBHOOK_SECRET), stripe: Boolean(env.STRIPE_WEBHOOK_SECRET) },
    });
  }

  if (url.pathname === '/demo/events' && method === 'GET') return json(200, { events });

  // The visitor's own recent payments, with current status (works after a reload or a slow confirmation).
  if (url.pathname === '/demo/my-payments' && method === 'GET') {
    const session = sessionOf(request);
    if (!session) return json(401, { error: { code: 'unauthorized', message: 'Reload the page first' } });
    if (!perVisitorReads({ action: 'intent.read', principal: { id: session }, request })) {
      return json(429, { error: { code: 'rate_limited', message: 'Too many requests' } });
    }
    const list = [];
    for (const id of visitorPayments.get(session) ?? []) {
      const p = await payments.getPayment(id);
      if (p && p.owner === session) {
        list.push({ id: p.id, providerId: p.providerId, status: p.status, amount: p.amount, refundedAmount: p.refundedAmount, currency: p.currency, createdAt: p.createdAt });
      }
    }
    return json(200, { payments: list });
  }

  // The mock gateway's "checkout": simulate the gateway calling our webhook, twice, to show de-duplication.
  if (url.pathname === '/demo/mock/complete' && method === 'POST') {
    const session = sessionOf(request);
    if (!session) return json(401, { error: { code: 'unauthorized', message: 'Reload the page first' } });
    const body = await request.json().catch(() => ({}));
    const payment = typeof body.paymentId === 'string' ? await payments.getPayment(body.paymentId) : null;
    if (!payment || payment.owner !== session || payment.providerId !== 'mock') {
      return json(404, { error: { code: 'payment_not_found', message: 'Payment not found' } });
    }
    const status = body.outcome === 'fail' ? 'failed' : 'captured';
    const hook = mock.simulate(payment.providerPaymentId, status, { eventId: `evt_${crypto.randomUUID()}` });
    for (let i = 0; i < 2; i++) {
      await route(new Request(`${BASE_URL}/payments/webhooks/mock`, { method: 'POST', body: hook.rawBody, headers: hook.headers }));
    }
    return json(200, { ok: true });
  }

  // Refund the visitor's own captured payment: "half" first, then "rest".
  if (url.pathname === '/demo/refund' && method === 'POST') {
    const session = sessionOf(request);
    if (!session) return json(401, { error: { code: 'unauthorized', message: 'Reload the page first' } });
    if (!perVisitor({ action: 'intent.create', principal: { id: session }, request })) {
      return json(429, { error: { code: 'rate_limited', message: 'Too many requests' } });
    }
    const body = await request.json().catch(() => ({}));
    const payment = typeof body.paymentId === 'string' ? await payments.getPayment(body.paymentId) : null;
    if (!payment || payment.owner !== session) {
      return json(404, { error: { code: 'payment_not_found', message: 'Payment not found' } });
    }
    const remaining = payment.amount - payment.refundedAmount;
    const amount = body.part === 'half' ? Math.floor(payment.amount / 2) : remaining;
    try {
      const updated = await payments.refund(payment.id, { amount, reason: 'requested_by_customer' });
      record({
        kind: 'refund',
        provider: payment.providerId,
        payment: short(payment.id),
        status: updated.status,
        detail: `refunded ${amount} (total ${updated.refundedAmount} of ${updated.amount})`,
      });
      return json(200, { payment: { id: updated.id, status: updated.status, amount: updated.amount, refundedAmount: updated.refundedAmount, currency: updated.currency } });
    } catch (error) {
      const code = error?.code ?? 'internal_error';
      record({ kind: 'rejected', provider: payment.providerId, payment: short(payment.id), detail: `refund failed: ${code}` });
      const status = code === 'invalid_state' ? 409 : code === 'invalid_request' || code === 'unsupported_operation' ? 400 : 502;
      if (status === 502) console.error('[refund]', redact(error));
      return json(status, { error: { code, message: error?.code ? error.message : 'Refund failed' } });
    }
  }

  if (url.pathname.startsWith('/payments/')) return route(request);
  return json(404, { error: { code: 'not_found' } });
}

/** Passes requests to the payments handler and records webhook outcomes for the live feed. */
async function route(request) {
  const url = new URL(request.url);
  const response = await handler(request);
  if (url.pathname === '/payments/intents' && response.status === 201) {
    const session = sessionOf(request);
    const created = await response.clone().json().catch(() => null);
    if (session && created?.payment?.id) rememberPayment(session, created.payment.id);
  }
  const match = url.pathname.match(/^\/payments\/webhooks\/([^/]+)$/);
  if (match && request.method.toUpperCase() === 'POST') {
    const body = await response.clone().json().catch(() => ({}));
    if (response.status !== 200) record({ kind: 'rejected', provider: match[1], detail: `HTTP ${response.status} ${body?.error?.code ?? ''}`.trim() });
    else if (!body.handled) record({ kind: 'duplicate', provider: match[1], detail: 'already processed or not relevant, ignored' });
  }
  return response;
}

http.createServer(toNodeListener(app)).listen(PORT, () => {
  console.log(`payments-kit demo on ${BASE_URL} (port ${PORT})`);
  console.log(`gateways: ${providers.map((p) => p.id).join(', ')}; store: ${storeKind}`);
});

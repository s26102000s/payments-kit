// End-to-end check of the Next.js example: runs the production build (`next start`) against a fake
// Razorpay API. Build first: pnpm --filter example-nextjs build:app, then pnpm --filter example-nextjs smoke
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { signedOrderPaid, startFakeRazorpay, TEST_ENV } from './fake-razorpay.mjs';

const here = new URL('.', import.meta.url);
if (!existsSync(new URL('.next/BUILD_ID', here))) {
  console.error('No production build found. Run: pnpm --filter example-nextjs build:app');
  process.exit(1);
}

const step = (text) => console.log(`OK  ${text}`);
const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
const as = (token, extra = {}) => ({ ...extra, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...extra.headers } });

const razorpay = await startFakeRazorpay();
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const nextBin = createRequire(import.meta.url).resolve('next/dist/bin/next');
const next = spawn(process.execPath, [nextBin, 'start', '-p', String(port), '-H', '127.0.0.1'], {
  cwd: here,
  env: { ...process.env, ...TEST_ENV, RAZORPAY_BASE_URL: razorpay.baseUrl, NODE_ENV: 'production' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
next.stdout.on('data', (d) => (output += d));
next.stderr.on('data', (d) => (output += d));

try {
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${base}/api/payments/methods`)).status) break;
    } catch {
      if (i > 120) throw new Error(`next start did not come up:\n${output}`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  // 1. The page renders on the server, and the client bundle carries no secrets.
  const html = await (await fetch(base)).text();
  assert.match(html, /payments-kit \+ Next\.js/);
  const scripts = [...html.matchAll(/src="([^"]+\.js)"/g)].map((m) => m[1]);
  assert.ok(scripts.length > 0, 'expected client scripts');
  for (const src of scripts) {
    const js = await (await fetch(new URL(src, base))).text();
    assert.doesNotMatch(js, new RegExp(`${TEST_ENV.RAZORPAY_KEY_SECRET}|${TEST_ENV.RAZORPAY_WEBHOOK_SECRET}`), `${src} leaks a secret`);
  }
  step(`page rendered; ${scripts.length} client scripts contain no secrets`);

  // 2. Auth and methods.
  assert.equal((await fetch(`${base}/api/payments/methods`)).status, 401);
  const { methods } = await (await fetch(`${base}/api/payments/methods`, as('token-alice'))).json();
  assert.deepEqual(methods.map((m) => m.id), ['razorpay']);
  step('401 without a token; methods list for a signed-in user');

  // 3. Create a payment; the amount comes from the server.
  const res = await fetch(`${base}/api/payments/intents`, as('token-alice', {
    method: 'POST', body: JSON.stringify({ providerId: 'razorpay', orderId: 'order-1', amount: 1 }), headers: { 'idempotency-key': 'next-attempt-1' },
  }));
  assert.equal(res.status, 201, await res.clone().text());
  const { payment } = await res.json();
  assert.equal(payment.amount, 49900);
  const razorpayOrderId = payment.clientAction.data.orderId;
  assert.equal(razorpay.orders.get(razorpayOrderId).amount, 49900);
  assert.equal((await fetch(`${base}/api/payments/intents/${payment.id}`, as('token-bob'))).status, 404);
  step('payment created for 49900 (client amount ignored); other users get 404');

  // 4. Signed webhook through the route handler: raw body preserved, signature verified.
  const hook = signedOrderPaid(razorpayOrderId, 49900, { eventId: 'evt_next_1' });
  const hookRes = await fetch(`${base}/api/payments/webhooks/razorpay`, { method: 'POST', body: hook.body, headers: hook.headers });
  assert.equal(hookRes.status, 200, await hookRes.clone().text());
  assert.equal((await fetch(`${base}/api/payments/webhooks/razorpay`, { method: 'POST', body: hook.body, headers: hook.headers })).status, 200);
  assert.equal((await (await fetch(`${base}/api/payments/intents/${payment.id}`, as('token-alice'))).json()).payment.status, 'captured');
  assert.deepEqual(await (await fetch(`${base}/api/orders/order-1`, as('token-alice'))).json(), { id: 'order-1', paid: true });
  step('signed webhook accepted (and its duplicate ignored); payment captured; order marked paid by another route');

  // 5. Forged and tampered webhooks are rejected.
  const forged = signedOrderPaid(razorpayOrderId, 49900, { secret: 'not-the-secret' });
  assert.equal((await fetch(`${base}/api/payments/webhooks/razorpay`, { method: 'POST', body: forged.body, headers: forged.headers })).status, 400);
  const tampered = hook.body.replace('49900', '100');
  assert.equal((await fetch(`${base}/api/payments/webhooks/razorpay`, { method: 'POST', body: tampered, headers: hook.headers })).status, 400);
  step('wrong secret and tampered body rejected (400)');

  console.log('\nNext.js example smoke test passed');
} catch (error) {
  console.error(`${error.stack}\n--- next output ---\n${output}`);
  process.exitCode = 1;
} finally {
  const exited = new Promise((r) => next.once('exit', r));
  next.kill();
  await exited;
  await razorpay.close();
}

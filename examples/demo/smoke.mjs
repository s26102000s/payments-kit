// Starts the demo with the mock gateway only and checks it end to end over real HTTP.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://localhost:${PORT}`;
const dataDir = mkdtempSync(join(tmpdir(), 'pk-demo-smoke-'));
const clean = { ...process.env, PORT: String(PORT), DEMO_DATA_DIR: dataDir, PUBLIC_URL: BASE };
for (const k of Object.keys(clean)) if (/^(RAZORPAY|STRIPE)_|^DATABASE_URL$/.test(k)) delete clean[k];

const start = (extraEnv = {}) => {
  const child = spawn(process.execPath, ['server.mjs'], { cwd: import.meta.dirname, env: { ...clean, ...extraEnv } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  return { child, output: () => out };
};
const step = (m) => console.log('OK  ' + m);

// 1. Live keys are refused at startup.
{
  const { child, output } = start({ RAZORPAY_KEY_ID: 'rzp_live_abc', RAZORPAY_KEY_SECRET: 'x' });
  const code = await new Promise((r) => child.on('exit', r));
  assert.equal(code, 1);
  assert.match(output(), /test key/);
  step('live keys refused at startup');
}

const server = start();
try {
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${BASE}/healthz`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  step('server healthy');

  // 2. The page sets an anonymous session cookie.
  const home = await fetch(BASE);
  const cookie = home.headers.get('set-cookie')?.split(';')[0];
  assert.match(cookie ?? '', /^pkdemo=[0-9a-f-]{36}$/);
  assert.match(home.headers.get('set-cookie'), /HttpOnly/);
  const as = (c) => ({ headers: { cookie: c, 'content-type': 'application/json' } });
  step('page served with HttpOnly session cookie');

  // 3. Without a session the API refuses.
  assert.equal((await fetch(`${BASE}/payments/methods`)).status, 401);
  const methods = (await (await fetch(`${BASE}/payments/methods`, as(cookie))).json()).methods.map((m) => m.id);
  assert.deepEqual(methods, ['mock']);
  step('API needs a session; only the mock gateway is enabled without keys');

  // 4. Create a payment; the client-sent amount is ignored.
  const created = await (await fetch(`${BASE}/payments/intents`, { method: 'POST', body: JSON.stringify({ providerId: 'mock', amount: 1 }), ...as(cookie) })).json();
  assert.equal(created.payment.amount, 1999);
  step('payment created with the server-side amount (1999), client amount ignored');

  // 4b. Polling status like the page does (40 reads in a row) is not rate limited.
  for (let i = 0; i < 40; i++) {
    assert.equal((await fetch(`${BASE}/payments/intents/${created.payment.id}`, as(cookie))).status, 200, `read ${i + 1} was limited`);
  }
  step('40 status reads in a row are not rate limited (the page polls)');

  // 4c. "Your payments" lists it for its owner only.
  const mine = await (await fetch(`${BASE}/demo/my-payments`, as(cookie))).json();
  assert.equal(mine.payments[0].id, created.payment.id);
  const theirs = await (await fetch(`${BASE}/demo/my-payments`, as('pkdemo=00000000-0000-4000-8000-000000000000'))).json();
  assert.deepEqual(theirs.payments, []);
  step('"Your payments" lists the payment for its owner and nothing for others');

  // 5. Another visitor cannot see it.
  const other = 'pkdemo=00000000-0000-4000-8000-000000000000';
  assert.equal((await fetch(`${BASE}/payments/intents/${created.payment.id}`, as(other))).status, 404);
  assert.equal((await fetch(`${BASE}/demo/mock/complete`, { method: 'POST', body: JSON.stringify({ paymentId: created.payment.id }), ...as(other) })).status, 404);
  step("other visitors cannot read or complete someone else's payment");

  // 6. Fail, then retry successfully; duplicates are ignored.
  const complete = (outcome) => fetch(`${BASE}/demo/mock/complete`, { method: 'POST', body: JSON.stringify({ paymentId: created.payment.id, outcome }), ...as(cookie) });
  await complete('fail');
  assert.equal((await (await fetch(`${BASE}/payments/intents/${created.payment.id}`, as(cookie))).json()).payment.status, 'failed');
  await complete('success');
  assert.equal((await (await fetch(`${BASE}/payments/intents/${created.payment.id}`, as(cookie))).json()).payment.status, 'captured');
  const { events } = await (await fetch(`${BASE}/demo/events`)).json();
  assert.equal(events.filter((e) => e.kind === 'applied').length, 2);
  assert.equal(events.filter((e) => e.kind === 'duplicate').length, 2);
  step('failed then retried -> captured; each webhook delivered twice, duplicates ignored');

  // A late "failed" after capture must not undo it, and the feed must say so.
  await complete('fail');
  assert.equal((await (await fetch(`${BASE}/payments/intents/${created.payment.id}`, as(cookie))).json()).payment.status, 'captured');
  const latest = (await (await fetch(`${BASE}/demo/events`)).json()).events.find((e) => e.kind === 'stale');
  assert.match(latest?.detail ?? '', /gateway said failed, kept captured/);
  step('late failure after capture ignored; feed shows it as stale');

  // Refunds: other visitors cannot refund; half, then the rest; then nothing left to refund.
  const refund = (c, part) => fetch(`${BASE}/demo/refund`, { method: 'POST', body: JSON.stringify({ paymentId: created.payment.id, part }), ...as(c) });
  assert.equal((await refund(other, 'half')).status, 404);
  const half = await (await refund(cookie, 'half')).json();
  assert.deepEqual([half.payment.status, half.payment.refundedAmount], ['partially_refunded', 999]);
  const rest = await (await refund(cookie, 'rest')).json();
  assert.deepEqual([rest.payment.status, rest.payment.refundedAmount], ['refunded', 1999]);
  const again = await refund(cookie, 'rest');
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error.code, 'invalid_state');
  const refundEvents = (await (await fetch(`${BASE}/demo/events`)).json()).events.filter((e) => e.kind === 'refund');
  assert.equal(refundEvents.length, 2);
  step("refund half -> partially_refunded, rest -> refunded, a third refund is refused; others can't refund");

  // 7. Forged webhooks are rejected and shown in the feed.
  const forged = await fetch(`${BASE}/payments/webhooks/mock`, { method: 'POST', body: '{"id":"x"}', headers: { 'x-mock-signature': 'forged' } });
  assert.equal(forged.status, 400);
  assert.equal((await (await fetch(`${BASE}/demo/events`)).json()).events[0].kind, 'rejected');
  step('forged webhook rejected (400) and shown in the feed');

  // 8. Info endpoint exposes no secrets; the client SDK is served.
  const info = await (await fetch(`${BASE}/demo/info`)).text();
  assert.doesNotMatch(info, /secret_|sk_|whsec_/);
  assert.equal((await fetch(`${BASE}/client.js`)).headers.get('content-type'), 'text/javascript');
  const reactJs = await fetch(`${BASE}/react.js`);
  assert.equal(reactJs.headers.get('content-type'), 'text/javascript');
  assert.match(await reactJs.text(), /export\s*\{[^}]*useCreatePayment/);
  const reactPage = await fetch(`${BASE}/react`);
  assert.equal(reactPage.status, 200);
  assert.match(reactPage.headers.get('set-cookie') ?? '', /HttpOnly/);
  assert.match(await reactPage.text(), /from '\/react\.js'/);
  step('info endpoint has no secrets; client SDK, React hooks and the React page are served');

  console.log('\nDemo smoke test passed');
} finally {
  const exited = new Promise((r) => server.child.once('exit', r));
  server.child.kill();
  await exited; // the server must release the SQLite file before it can be deleted (Windows)
  try {
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // leftover temp data is harmless
  }
}

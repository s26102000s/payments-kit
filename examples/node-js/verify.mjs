// Repeatable verification of the behaviors claimed in the README. Run: pnpm --filter example-node-js verify
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPayments } from '@payments-kit/core';
import { mockProvider } from '@payments-kit/provider-mock';
import { createPaymentsHandler } from '@payments-kit/server';

const call = (handler, method, path, init = {}) =>
  handler(new Request(`http://x${path}`, { method, ...init }));
const post = (handler, path, body, headers = {}) =>
  call(handler, 'POST', path, { body: JSON.stringify(body), headers });

const resolveIntent = () => ({ amount: 4999, currency: 'USD' });
const mock = mockProvider();
const enabled = createPaymentsHandler({
  payments: createPayments({ providers: [mock] }),
  resolveIntent,
  allowAnonymous: true,
});
const disabled = createPaymentsHandler({
  allowAnonymous: true,
  payments: createPayments({ providers: [mockProvider()], enabled: [] }),
  resolveIntent,
});

// 1. Amount tampering: client-sent amount is ignored.
const tampered = await (await post(enabled, '/payments/intents', { providerId: 'mock', amount: 1 })).json();
assert.equal(tampered.payment.amount, 4999);
console.log('1. amount tampering ignored (4999)');

// 2. Webhook settlement.
const created = await (await post(enabled, '/payments/intents', { providerId: 'mock' })).json();
const pid = created.payment.clientAction.clientSecret.replace('_secret', '');
const hook = mock.simulate(pid, 'captured');
assert.equal((await call(enabled, 'POST', '/payments/webhooks/mock', { body: hook.rawBody, headers: hook.headers })).status, 200);
const settled = await (await call(enabled, 'GET', `/payments/intents/${created.payment.id}`)).json();
assert.equal(settled.payment.status, 'captured');
const forged = await call(enabled, 'POST', '/payments/webhooks/mock', { body: hook.rawBody, headers: { 'x-mock-signature': 'forged' } });
assert.equal(forged.status, 400);
console.log('2. webhook settles payment; forged signature rejected (400)');

// 3. Disabled provider: hidden from methods, blocked on create.
assert.deepEqual((await (await call(disabled, 'GET', '/payments/methods')).json()).methods, []);
const blocked = await post(disabled, '/payments/intents', { providerId: 'mock' });
assert.equal(blocked.status, 403);
assert.equal((await blocked.json()).error.code, 'provider_disabled');
console.log('3. disabled provider hidden and blocked (403)');

// 4. Frontend packages never reference secrets.
const pattern = /sk_(live|test)_|whsec_|secretKey|webhookSecret/;
for (const pkg of ['client', 'react']) {
  const dist = fileURLToPath(new URL(`../../packages/${pkg}/dist/`, import.meta.url));
  for (const file of readdirSync(dist).filter((f) => /\.(c?js)$/.test(f))) {
    assert.ok(!pattern.test(readFileSync(dist + file, 'utf8')), `${pkg}/dist/${file} references a secret`);
  }
}
console.log('4. client and react bundles contain no secret references');
console.log('\nAll verification checks passed');

// CommonJS consumers use require().
const assert = require('node:assert/strict');
const { createPayments } = require('@payments-kit/core');
const { mockProvider } = require('@payments-kit/provider-mock');
const { createPaymentsHandler } = require('@payments-kit/server');
const { toNodeListener } = require('@payments-kit/server/node');

assert.equal(typeof createPayments, 'function');
assert.equal(typeof mockProvider, 'function');
assert.equal(typeof createPaymentsHandler, 'function');
assert.equal(typeof toNodeListener, 'function');
console.log('CJS smoke test passed');

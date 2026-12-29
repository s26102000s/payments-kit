// A tiny stand-in for the Razorpay API, so the tests run offline and without keys.
// It implements only what the adapter calls while creating and reconciling a payment.
import { createHmac } from 'node:crypto';
import http from 'node:http';

export const TEST_ENV = {
  RAZORPAY_KEY_ID: 'rzp_test_example',
  RAZORPAY_KEY_SECRET: 'example_key_secret',
  RAZORPAY_WEBHOOK_SECRET: 'example_webhook_secret',
};

export async function startFakeRazorpay() {
  const orders = new Map();
  const expectedAuth = `Basic ${Buffer.from(`${TEST_ENV.RAZORPAY_KEY_ID}:${TEST_ENV.RAZORPAY_KEY_SECRET}`).toString('base64')}`;
  const server = http.createServer(async (req, res) => {
    const send = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.headers.authorization !== expectedAuth) return send(401, { error: { description: 'Bad credentials' } });
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};

    if (req.method === 'POST' && req.url === '/v1/orders') {
      const order = { id: `order_test_${orders.size + 1}`, amount: body.amount, currency: body.currency, status: 'created', receipt: body.receipt };
      orders.set(order.id, order);
      return send(200, order);
    }
    const attempts = req.url.match(/^\/v1\/orders\/([^/]+)\/payments$/);
    if (req.method === 'GET' && attempts) return send(200, { items: [] });
    send(404, { error: { description: `Not faked: ${req.method} ${req.url}` } });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    orders,
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    close: () => new Promise((r) => server.close(r)),
  };
}

/**
 * A signed `order.paid` webhook, as Razorpay would send it. The body is pretty-printed on purpose:
 * a JSON parser followed by JSON.stringify produces different bytes, so the signature check fails.
 */
export function signedOrderPaid(orderId, amount, { eventId = `evt_${Math.random().toString(36).slice(2)}`, secret = TEST_ENV.RAZORPAY_WEBHOOK_SECRET } = {}) {
  const event = {
    entity: 'event',
    event: 'order.paid',
    contains: ['payment', 'order'],
    payload: {
      payment: { entity: { id: 'pay_test_1', order_id: orderId, amount, currency: 'INR', status: 'captured', captured: true, amount_refunded: 0 } },
      order: { entity: { id: orderId, amount, status: 'paid' } },
    },
    created_at: Math.floor(Date.now() / 1000),
  };
  const body = JSON.stringify(event, null, 2);
  return {
    body,
    headers: {
      'content-type': 'application/json',
      'x-razorpay-signature': createHmac('sha256', secret).update(body).digest('hex'),
      'x-razorpay-event-id': eventId,
    },
  };
}

'use client';

import { useMemo, useState } from 'react';
import { createPaymentsClient } from '@payments-kit/client';
import { PaymentsProvider, useCreatePayment, usePaymentMethods, usePaymentsClient } from '@payments-kit/react';

const loadScript = (src) =>
  new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = Object.assign(document.createElement('script'), { src, onload: resolve, onerror: () => reject(new Error(`Could not load ${src}`)) });
    document.head.append(s);
  });

function PayButton({ orderId }) {
  const { methods, loading, error } = usePaymentMethods();
  const { create, loading: creating, error: createError, reset } = useCreatePayment();
  const api = usePaymentsClient();
  const [status, setStatus] = useState('');

  if (loading) return <p>Loading payment methods...</p>;
  if (error) return <p>Could not load payment methods: {error.message}</p>;
  if (!methods.some((m) => m.id === 'razorpay')) return <p>Razorpay is not enabled.</p>;

  const pay = async () => {
    reset(); // new attempt, new idempotency key
    const payment = await create({ providerId: 'razorpay', orderId });
    await loadScript('https://checkout.razorpay.com/v1/checkout.js');
    const { keyId, orderId: razorpayOrderId, amount, currency } = payment.clientAction.data;
    new window.Razorpay({
      key: keyId, order_id: razorpayOrderId, amount, currency, name: 'payments-kit + Next.js',
      // Not proof of payment: ask the server, which learns the result from the signed webhook.
      handler: async () => setStatus((await api.waitForSettled(payment.id)).status),
    }).open();
  };

  return (
    <div>
      <button onClick={pay} disabled={creating}>Pay with Razorpay</button>
      {createError && <p>Could not start the payment: {createError.message}</p>}
      {status && <p>Payment status: {status}</p>}
    </div>
  );
}

export default function Checkout({ orderId }) {
  // Replace the static token with your real session (cookie, NextAuth, Clerk...).
  const client = useMemo(() => createPaymentsClient({ baseUrl: '/api/payments', headers: { authorization: 'Bearer token-alice' } }), []);
  return (
    <PaymentsProvider client={client}>
      <PayButton orderId={orderId} />
    </PaymentsProvider>
  );
}

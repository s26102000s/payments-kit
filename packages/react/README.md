# @payments-kit/react

React hooks for `@payments-kit/client`.

```sh
npm install @payments-kit/client @payments-kit/react
```

React 18+ is a peer dependency.

## Usage

```jsx
import { createPaymentsClient } from '@payments-kit/client';
import { PaymentsProvider, usePaymentMethods, useCreatePayment, usePaymentsClient } from '@payments-kit/react';

const client = createPaymentsClient({ baseUrl: '/payments' });

export function App() {
  return (
    <PaymentsProvider client={client}>
      <Checkout orderId="order_42" />
    </PaymentsProvider>
  );
}

function Checkout({ orderId }) {
  const { methods, loading, error, reload } = usePaymentMethods();
  const { create, payment, loading: creating, error: createError, reset } = useCreatePayment();
  const client = usePaymentsClient();

  if (loading) return <p>Loading…</p>;
  if (error) return <button onClick={reload}>Retry</button>;

  return (
    <>
      {methods.map((m) => (
        <button key={m.id} disabled={creating} onClick={async () => {
          const p = await create({ providerId: m.id, orderId });
          await openGatewayUi(p);                     // Stripe Elements / Razorpay Checkout, see @payments-kit/client
          const settled = await client.waitForSettled(p.id);
          if (settled.status === 'failed') reset();   // new attempt gets a new idempotency key
        }}>
          Pay with {m.displayName}
        </button>
      ))}
      {createError && <p role="alert">{createError.message}</p>}
    </>
  );
}
```

| Export | Purpose |
|---|---|
| `PaymentsProvider` | Makes a client available to the hooks. |
| `usePaymentMethods()` | `{ methods, loading, error, reload }` |
| `useCreatePayment()` | `{ create, payment, loading, error, reset }`. One idempotency key per attempt, so double clicks and retries never create two payments; `reset()` starts a new attempt. |
| `usePaymentsClient()` | The client, for `getPayment` / `waitForSettled`. |

No UI components are included, so it fits any design system. The hooks are covered by unit tests (loading and
error states, idempotency key reuse, a new key after `reset()`).

Live demo: [payments-kit-demo.onrender.com/react](https://payments-kit-demo.onrender.com/react) runs the mock,
Razorpay and Stripe flows through these hooks. The source is
[examples/demo/react.html](https://github.com/s26102000s/payments-kit/blob/main/examples/demo/react.html).

## More packages

This package is part of **payments-kit**. See all packages in the [@payments-kit organization on npm](https://www.npmjs.com/org/payments-kit).

## Source code and contributing

Source: [github.com/s26102000s/payments-kit](https://github.com/s26102000s/payments-kit). Bug reports,
gateway requests and verification reports from real test accounts are welcome; see
[CONTRIBUTING.md](https://github.com/s26102000s/payments-kit/blob/main/CONTRIBUTING.md). Security issues:
[report privately](https://github.com/s26102000s/payments-kit/security/advisories/new).
Licensed under MIT OR Apache-2.0 (see the license files in this package).
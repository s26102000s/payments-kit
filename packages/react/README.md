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

No UI components are included, so it fits any design system. These hooks are type-checked and built, but not yet
covered by automated tests.

## The payments-kit family

Browse every package: [npmjs.com/org/payments-kit](https://www.npmjs.com/org/payments-kit)

| Package | Runs on | What it does |
|---|---|---|
| [@payments-kit/core](https://www.npmjs.com/package/@payments-kit/core) | server | Provider contract, enable/disable per request, statuses, idempotency, webhooks, reconciliation |
| [@payments-kit/server](https://www.npmjs.com/package/@payments-kit/server) | server | HTTP routes with your own authentication; Express, Next.js, Hono, Bun, Workers |
| [@payments-kit/provider-stripe](https://www.npmjs.com/package/@payments-kit/provider-stripe) | server | Stripe adapter (PaymentIntents, capture, refunds, webhooks) |
| [@payments-kit/provider-razorpay](https://www.npmjs.com/package/@payments-kit/provider-razorpay) | server | Razorpay adapter (Orders, UPI, cards, capture, refunds, webhooks) |
| [@payments-kit/provider-mock](https://www.npmjs.com/package/@payments-kit/provider-mock) | server | Fake gateway for development and tests |
| [@payments-kit/store-sql](https://www.npmjs.com/package/@payments-kit/store-sql) | server | Storage on PostgreSQL, MySQL, SQLite or any SQL database |
| [@payments-kit/client](https://www.npmjs.com/package/@payments-kit/client) | browser | Browser SDK, no secrets, works with any framework |
| [@payments-kit/react](https://www.npmjs.com/package/@payments-kit/react) | browser | React hooks on top of the client |

### Which packages do I need?

| You want | Backend | Frontend |
|---|---|---|
| Stripe with React | `core` `server` `provider-stripe` `store-sql` + `stripe` | `client` `react` + `@stripe/stripe-js` |
| Razorpay (UPI, cards) with any framework | `core` `server` `provider-razorpay` `store-sql` | `client` + Razorpay Checkout script |
| Several gateways, chosen per country or tenant | `core` `server` + one `provider-*` each | `client` (+ `react`) |
| Your own gateway | `core` `server` + your adapter (see the `core` README) | `client` |
| Tests and demos | add `provider-mock` | n/a |

Every package name is `@payments-kit/<name>`. Install only what you use.
## Source code

The source repository (github.com/s26102000s/payments-kit) is **private** for now, so the Repository, Homepage and
Issues links on this page are not publicly accessible yet. The published package contains everything needed to use it,
including type definitions. Licensed under MIT OR Apache-2.0 (see the license files in this package).

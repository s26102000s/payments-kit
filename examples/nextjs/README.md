# payments-kit + Next.js (App Router)

Next.js 16 with Razorpay: a catch-all route handler for the payments API and webhooks, and a client component
that uses `@payments-kit/react`.

- `lib/payments.js`: server-only setup, created on first request and shared through `globalThis`.
- `app/api/payments/[...path]/route.js`: every payments endpoint, including `/api/payments/webhooks/razorpay`.
- `app/api/orders/[id]/route.js`: your own API, reading what the `onEvent` hook updated.
- `app/checkout.jsx`: the browser side (`PaymentsProvider`, `usePaymentMethods`, `useCreatePayment`).
- `smoke.mjs`: runs the production build against a fake Razorpay API and sends it signed webhooks.

```sh
pnpm build                                     # from the repository root
pnpm --filter example-nextjs build:app
pnpm --filter example-nextjs smoke             # offline test
pnpm --filter example-nextjs dev               # real Razorpay test mode; needs .env.local, see below
```

`.env.local` (git-ignored):

```sh
RAZORPAY_KEY_ID=rzp_test_...
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...
```

Notes for production:
- Serverless instances share no memory: use `@payments-kit/store-sql` instead of `createMemoryStore()`.
- There is no long-running process for `startReconciler`. Call `payments.reconcile()` from a scheduled route
  (Vercel Cron or similar) protected by a secret.
- The static `Bearer token-alice` in `checkout.jsx` stands in for your real session.

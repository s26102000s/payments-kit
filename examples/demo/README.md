# payments-kit live demo

One Node service that shows payments-kit end to end, in **test mode only**:

- **Mock gateway**, always on: anyone can try it without an account. Each simulated webhook is sent twice
  so you can watch the duplicate being ignored; failing and then retrying ends `captured`.
- **Razorpay** and **Stripe**, switched on by their test keys.
- A live feed of webhooks applied, duplicates ignored, forged webhooks rejected and payments repaired by the
  reconciler.
- Two front ends on the same server: `/` uses `@payments-kit/client` from plain JavaScript, and `/react` runs the
  same payment flow with the `@payments-kit/react` hooks (React is loaded from esm.sh; no build step).
- Each visitor gets an anonymous `HttpOnly` cookie session, so they can only see their own payments.
- Storage: SQLite on local disk (resets on restart), or Postgres when `DATABASE_URL` is set.

## Run locally

```sh
pnpm build
pnpm --filter example-demo start        # http://localhost:3000, mock gateway only
pnpm --filter example-demo smoke        # automated end-to-end check
```

Add gateways with environment variables (a git-ignored `.env` plus `node --env-file=.env server.mjs`):

| Variable | Needed for |
|---|---|
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Razorpay (`rzp_test_...` only) |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay webhooks; without it the reconciler settles payments |
| `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY` | Stripe (`sk_test_` / `rk_test_` and `pk_test_` only) |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhooks; without it the reconciler settles payments |
| `DATABASE_URL` | Optional Postgres instead of SQLite |
| `PUBLIC_URL` | Public base URL shown for webhooks (Render sets `RENDER_EXTERNAL_URL` automatically) |

## Deploy to Render (free)

1. Render dashboard > **New** > **Blueprint**, connect `s26102000s/payments-kit`. Render reads `render.yaml`.
2. Enter the optional test keys when asked (leave them empty for a mock-only demo). They are stored in Render,
   never in the repository.
3. After the first deploy, open the service URL. The **Setup** box shows the webhook URLs to register:
   - Razorpay Dashboard (Test mode) > Webhooks > Add: the shown URL, a secret of your choice (put the same value in
     `RAZORPAY_WEBHOOK_SECRET`), events `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`,
     `refund.processed`. Test-mode OTP: `754081`.
   - Stripe Dashboard (Test mode) > Developers > Webhooks > Add endpoint: the shown URL, events
     `payment_intent.*` and `charge.refunded`; copy the signing secret into `STRIPE_WEBHOOK_SECRET`.

Free-tier notes: the service sleeps after 15 idle minutes and takes about a minute to wake; the SQLite data is
wiped on restarts and redeploys. For an always-on demo, switch the plan and add Postgres via `DATABASE_URL`.

Use keys created only for this demo, and roll them if they are ever exposed.

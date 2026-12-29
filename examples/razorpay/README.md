# Razorpay test-mode example

Uses **test keys only**. The server refuses to start with a non-`rzp_test_` key id.

1. Razorpay Dashboard (Test mode) > Account & Settings > API Keys: generate a test key.
   `copy .env.example .env` and fill in the key id and secret.
2. Webhooks need a **public HTTPS URL**. Razorpay rejects `localhost` and common tunnels (ngrok, loca.lt);
   its docs suggest [zrok](https://netfoundry.io/docs/zrok/get-started/), or use a staging server.
   Dashboard > Webhooks > Add: URL `https://<your-tunnel>/payments/webhooks/razorpay`, a secret of your choice
   (put it in `RAZORPAY_WEBHOOK_SECRET`), events `payment.authorized`, `payment.captured`, `payment.failed`,
   `order.paid`, `refund.processed`. The test-mode OTP is `754081`.
3. From the repo root: `pnpm build`, then `pnpm --filter example-razorpay start`.
4. Open http://localhost:3000, pay with a [Razorpay test card or UPI id](https://razorpay.com/docs/payments/payments/test-card-details/).

Expected: the page shows `Server says status: captured`, and the server log prints `[webhook] ... is captured`.

Without a tunnel the payment still settles: the reconciler asks Razorpay every minute and logs
`[reconcile] { checked: 1, changed: 1, ... }` about two minutes after you pay.

## Automated check (no browser)

`live-check.mjs` runs against real Razorpay test mode: order creation (read back to confirm amount, currency,
receipt and notes), idempotent retries, `sync()`, state errors and error mapping. It reads `RAZORPAY_KEY_ID` and
`RAZORPAY_KEY_SECRET` from the environment and refuses non-test keys. Completing a payment needs Checkout in a browser.

## Key setup
- Key id (`rzp_test_` / `rzp_live_`) is public; Checkout.js needs it. Key secret and webhook secret stay on the server.
- Razorpay uses one key pair for the account; rotate it from the Dashboard if it is ever shared.
- Live mode needs separate live keys, a live webhook, a database `PaymentStore`, and Razorpay's activation (KYC).

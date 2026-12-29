# Stripe test-mode example

Uses **test keys only**. The server refuses to start with a non-`sk_test_` key.

1. `copy .env.example .env` and fill in the test keys from the Stripe dashboard (Developers > API keys).
2. Install the [Stripe CLI](https://stripe.com/docs/stripe-cli) and run:
   `stripe listen --forward-to localhost:3000/payments/webhooks/stripe`
   Copy the printed `whsec_...` into `STRIPE_WEBHOOK_SECRET`.
3. From the repo root: `pnpm build`, then `pnpm --filter example-stripe start`.
4. Open http://localhost:3000, pay with `4242 4242 4242 4242`.

Expected: the page shows `Server says status: captured`, and the server log prints
`[webhook] evt_... -> payment ... is captured`. The status comes from the signed webhook, not the browser.

## Key setup (follows [Stripe's API key guidance](https://docs.stripe.com/keys))

- **Where keys live:** only in environment variables (this example reads `.env` via `node --env-file`). `.env` is git-ignored. Never put keys in source, config files, chat or email.
- **Use a restricted secret key, not full access.** Dashboard > Developers > API keys > Create secret key, with only:

  | Adapter call | Permission |
  |---|---|
  | `paymentIntents.create`, `capture`, `cancel` | PaymentIntents: **Write** |
  | `refunds.create` | Refunds: **Write** |

  Webhook verification needs no API permission, only the signing secret. `live-check.mjs` also lists events, so give a test key Events: **Read** if you run it.
- **Publishable key (`pk_`)** is safe in the browser. The secret key (`sk_`) and webhook secret (`whsec_`) never leave the server.
- **Rotate** a key if it was ever shared or a teammate leaves: Dashboard > API keys > ⋯ > Rotate key. Choose expiry "Now" if it was exposed.
- **Debugging:** Dashboard > API keys > ⋯ > View request logs shows every call the adapter made.

### Going live
Live mode uses separate keys and moves real money. Before switching:
1. Create a live restricted secret key (shown once, store it in a secrets vault) and use the `pk_live_` key.
2. Create a live webhook endpoint (HTTPS) and use its new signing secret.
3. Replace the in-memory store with a database `PaymentStore`.
4. Walk through Stripe's [go-live checklist](https://docs.stripe.com/get-started/checklist/go-live.md).

This example refuses to start with a non-`sk_test_` key. Remove that guard deliberately, in your own app, not here.

## Automated checks (no browser)

- `live-check.mjs`: create, capture, cancel, refunds, `sync()` and error mapping against the real API.
- `webhook-e2e.mjs`: real webhook delivery. Start `stripe listen --forward-to localhost:3000/payments/webhooks/stripe`
  and the server first; the script pays with a test card through the API and waits until the server learns the result
  from the signed webhook alone.

Both read `STRIPE_SECRET_KEY` from the environment and refuse non-test keys.

Other checks: use card `4000 0000 0000 9995` (declined) and expect an error in the page; run
`stripe events resend <evt_id>` and expect no second state change (duplicate ignored).

# payments-kit + Express

Express 5 with Razorpay, bearer-token auth and server-side amounts.

- `app.mjs`: the whole setup. The payments handler is mounted **before** `express.json()`.
- `server.mjs`: starts it with your Razorpay test keys and the reconciler.
- `smoke.mjs`: end-to-end test against a fake Razorpay API (no keys needed). It also shows the common mistake
  (`express.json()` first breaks webhook signatures) and its fix (`express.raw()` on `/payments`).

```sh
pnpm build                                  # from the repository root
pnpm --filter example-express smoke         # offline test
pnpm --filter example-express start         # real Razorpay test mode; needs a .env, see below
```

`.env` (git-ignored):

```sh
RAZORPAY_KEY_ID=rzp_test_...
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...   # the secret you set on the webhook in the Razorpay Dashboard
```

The webhook URL is `https://<your host>/payments/webhooks/razorpay`.

The sessions and orders in `app.mjs` are stand-ins: replace them with your login system and your database, and
swap `createMemoryStore()` for `@payments-kit/store-sql`.

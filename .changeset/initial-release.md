---
"@payments-kit/core": minor
"@payments-kit/server": minor
"@payments-kit/client": minor
"@payments-kit/react": minor
"@payments-kit/provider-stripe": minor
"@payments-kit/provider-razorpay": minor
"@payments-kit/provider-mock": minor
"@payments-kit/store-sql": minor
---

First public release.

- `core`: provider contract, enable/disable per request, normalized statuses, idempotency, webhook de-duplication, compare-and-set updates, reconciliation, redaction, conformance suites.
- `server`: Web-standard handler with pluggable authentication, authorization, rate limiting and safe request logging; Node/Express adapter.
- `client` and `react`: browser SDK and hooks; no secrets in the browser.
- `provider-stripe` (verified against Stripe test mode), `provider-razorpay` (verified against Razorpay test mode except webhooks and refunds), `provider-mock`.
- `store-sql`: PostgreSQL, MySQL and SQLite stores, verified with the concurrency conformance suite.

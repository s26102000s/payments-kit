# @payments-kit/react

## 0.1.3

### Patch Changes

- 0c787e9: Docs: the README now shows all four exports (`PaymentsProvider`, `usePaymentMethods`, `useCreatePayment`, `usePaymentsClient`) and links the live `/react` demo. The hooks now have automated tests; the published code is unchanged.
- @payments-kit/client@0.1.2

## 0.1.2

### Patch Changes

- Docs: the source repository is now public. READMEs link to the source, the contributing guide and private security reporting.
- Updated dependencies
  - @payments-kit/client@0.1.2

## 0.1.1

### Patch Changes

- Docs: every README now links to the @payments-kit organization on npm. Added npm keywords so the packages show up in search.
- Updated dependencies
  - @payments-kit/client@0.1.1

## 0.1.0

### Minor Changes

- 97ce42a: First public release.

  - `core`: provider contract, enable/disable per request, normalized statuses, idempotency, webhook de-duplication, compare-and-set updates, reconciliation, redaction, conformance suites.
  - `server`: Web-standard handler with pluggable authentication, authorization, rate limiting and safe request logging; Node/Express adapter.
  - `client` and `react`: browser SDK and hooks; no secrets in the browser.
  - `provider-stripe` (verified against Stripe test mode), `provider-razorpay` (verified against Razorpay test mode except webhooks and refunds), `provider-mock`.
  - `store-sql`: PostgreSQL, MySQL and SQLite stores, verified with the concurrency conformance suite.

### Patch Changes

- Updated dependencies [97ce42a]
  - @payments-kit/client@0.1.0

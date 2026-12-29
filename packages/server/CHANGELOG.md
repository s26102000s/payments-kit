# @payments-kit/server

## 0.1.4

### Patch Changes

- c5fab8d: Fixes found in a hardening review:

  - Idempotency keys are now namespaced with the caller id's length (`<length>:<id>:<key>`). Before, caller `a` with key `b:c` and caller `a:b` with key `c` produced the same stored key. Retries that were in flight during the upgrade create a new payment once, because their stored key changes.
  - A malformed `%` escape in `POST /webhooks/:provider` now returns 404 `provider_not_found` instead of 500.
  - The Node adapter returns 413 `payload_too_large` for bodies over 1 MB instead of a generic 500.

## 0.1.3

### Patch Changes

- Request log entries for errors now include `errorMessage`: the message already sent to the client (at most 200 characters). Unexpected errors are still logged only as "Internal error".

## 0.1.2

### Patch Changes

- Docs: the source repository is now public. READMEs link to the source, the contributing guide and private security reporting.
- Updated dependencies
  - @payments-kit/core@0.1.2

## 0.1.1

### Patch Changes

- Docs: every README now links to the @payments-kit organization on npm. Added npm keywords so the packages show up in search.
- Updated dependencies
  - @payments-kit/core@0.1.1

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
  - @payments-kit/core@0.1.0

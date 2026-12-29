---
'@payments-kit/server': patch
---

Fixes found in a hardening review:

- Idempotency keys are now namespaced with the caller id's length (`<length>:<id>:<key>`). Before, caller `a` with key `b:c` and caller `a:b` with key `c` produced the same stored key. Retries that were in flight during the upgrade create a new payment once, because their stored key changes.
- A malformed `%` escape in `POST /webhooks/:provider` now returns 404 `provider_not_found` instead of 500.
- The Node adapter returns 413 `payload_too_large` for bodies over 1 MB instead of a generic 500.

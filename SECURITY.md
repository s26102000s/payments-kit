# Security policy

payments-kit handles payment flows, so security reports get priority.

## Reporting a vulnerability

**Do not open a public issue.** Report privately through GitHub:
**Security** tab of this repository > **Report a vulnerability**
([direct link](https://github.com/s26102000s/payments-kit/security/advisories/new)).

Please include the affected package and version, steps to reproduce, and the impact you expect.
You will get an acknowledgement as soon as possible; fixes are released as patch versions and credited
in the advisory unless you prefer otherwise.

## Supported versions

Until 1.0, only the latest published `0.x` version of each package receives security fixes.

## Scope

In scope: anything in this repository's packages, for example signature verification, secret handling,
authorization in `@payments-kit/server`, idempotency and state handling in `@payments-kit/core`.

Out of scope: vulnerabilities in the payment gateways themselves (report those to Stripe, Razorpay, etc.),
and issues that need an attacker to already control your server or your secrets.

## Never share secrets

Never paste API keys, webhook secrets or customer data in issues, pull requests or reports.
If you shared a key by mistake, rotate it in the gateway's dashboard immediately.

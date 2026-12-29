# Contributing to payments-kit

Thanks for helping. Everyone is welcome to use the packages, report problems, suggest features and send
pull requests.

## How decisions are made

payments-kit has a single maintainer, [@s26102000s](https://github.com/s26102000s), who reviews every
pull request and makes the final decision on what is merged, released and supported. Only the maintainer
can merge into `main` or publish to npm. A pull request may be declined, changed before merging, or left
open for later, for example to keep the API small, the scope focused or the maintenance load manageable.
Opening an issue first for anything larger than a small fix avoids wasted work.

By contributing you agree that your contribution is licensed under **MIT OR Apache-2.0**, the same terms as
the project (see the License section of the README), and that you have the right to submit it.

All participation follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Ways to help

- **Report a bug**: open an issue with the Bug report template.
- **Verify a gateway**: run an example's `live-check.mjs` with your own *test-mode* keys and post the output
  with the Verification report template. Reports from real accounts are the most valuable contribution.
- **Request or build a gateway** (PhonePe, Paytm, Cashfree, PayU, BillDesk...): open a Gateway request first.
  Adapters implement `PaymentProvider` from `@payments-kit/core` and must pass `runProviderConformance`.
- **Improve docs and examples.**

Security problems go through [SECURITY.md](SECURITY.md), never public issues.

## Development setup

Requirements: Node 26.15.1 (pinned for Volta and `.nvmrc`) and pnpm 10.

```sh
pnpm install
pnpm lint && pnpm build && pnpm typecheck && pnpm test
```

Database tests run when `TEST_POSTGRES_URL` / `TEST_MYSQL_URL` are set; CI runs them on every pull request.

## Pull request checklist

- One focused change per pull request, with tests for new behaviour or a fix.
- `pnpm lint`, `pnpm typecheck` and `pnpm test` pass.
- Add a changeset if a published package changes: `pnpm changeset`.
- No secrets, real keys or customer data anywhere, including tests and screenshots.
- Gateway adapters: no gateway SDK unless necessary, Web `fetch`/Web Crypto preferred, raw-body signature
  verification, typed `PaymentError`s without secrets in messages, and an honest README about what was
  verified against the real gateway.

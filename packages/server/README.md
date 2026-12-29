# @payments-kit/server

HTTP routes for `@payments-kit/core`. One handler built on Web-standard `Request`/`Response`, so it runs in
Express, plain Node, Next.js, Hono, Bun, Deno and Cloudflare Workers.

```sh
npm install @payments-kit/core @payments-kit/server
```

## Routes

| Route | Purpose | Auth |
|---|---|---|
| `GET {base}/methods` | Enabled gateways and their public config | yours |
| `POST {base}/intents` | Create a payment: `{ providerId, ...anything resolveIntent reads }` | yours |
| `GET {base}/intents/:id` | Payment status (owner only by default) | yours |
| `POST {base}/webhooks/:provider` | Gateway webhooks | gateway signature |

`base` defaults to `/payments` (`basePath` option). Responses never include secrets or idempotency keys.
Send an `Idempotency-Key` header on `POST /intents` to make retries safe.

## Create the handler

```js
import { createPaymentsHandler, bearerAuth } from '@payments-kit/server';

const handler = createPaymentsHandler({
  payments,
  authenticate: bearerAuth(async (token) => {
    const user = await verifySession(token);
    return user ? { id: user.id } : null;
  }),
  // REQUIRED: the server decides the amount. Never trust the browser.
  resolveIntent: async ({ body, principal }) => {
    const order = await db.orders.find(body.orderId, principal.id);
    return { amount: order.total, currency: order.currency, orderId: order.id };
  },
});
```

| Option | Purpose |
|---|---|
| `payments` | From `createPayments`. |
| `resolveIntent({ request, body, providerId, principal })` | Returns `createPayment` input. Required. |
| `authenticate(request)` | Your method; return `{ id, ... }` or `null`. Required unless `allowAnonymous: true`. |
| `allowAnonymous` | Run without auth (demos, or APIs already protected upstream). |
| `authorize({ action, principal, request, providerId?, payment? })` | Your policy. `action`: `methods.list`, `intent.create`, `intent.read`. |
| `resolveContext({ request, principal })` | Value passed to core's `enabled` resolver (country, tenant...). |
| `rateLimit({ action, principal, request })` | Return `false` to answer 429. |
| `log(entry)` | One safe entry per request (no headers, bodies, ids or secrets). |
| `onError(error, request)` | Unexpected errors; never shown to clients. Pass through `redact()`. |
| `basePath` | URL prefix, default `/payments`. |

## Authentication helpers

```js
import { bearerAuth, apiKeyAuth } from '@payments-kit/server';
bearerAuth((token, request) => principal | null)          // Authorization: Bearer <token>
apiKeyAuth((key, request) => principal | null, 'x-api-key')
// or any function: async (request) => getUserFromCookie(request.headers.get('cookie'))
```

Payments are stamped with `owner = principal.id`; other users get 404 (ids cannot be probed).
Idempotency keys are namespaced per user. Cookie sessions need CSRF protection in your app.

## Rate limiting

```js
import { createMemoryRateLimiter } from '@payments-kit/server';
rateLimit: createMemoryRateLimiter({ windowMs: 60_000, max: 30 })
```

Counts per principal, else per client IP (`x-forwarded-for`, trust it only behind your own proxy). Per process;
for several servers put Redis behind the same `(ctx) => boolean` signature. Webhooks are skipped unless
`includeWebhooks: true`.

## Mounting it

**Express** (mount **before** `express.json()`: webhook signatures need the raw body)

```js
import { toNodeListener } from '@payments-kit/server/node';
app.use('/payments', toNodeListener(handler));
app.use(express.json());
```

If you mount at `/api/payments`, set `basePath: '/api/payments'`.

**Plain Node**

```js
http.createServer(toNodeListener(handler)).listen(3000);
```

**Next.js App Router**: `app/api/payments/[...path]/route.js` with `basePath: '/api/payments'`

```js
export const GET = (request) => handler(request);
export const POST = (request) => handler(request);
```

**Hono / Bun / Deno / Workers**

```js
app.all('/payments/*', (c) => handler(c.req.raw));   // Hono
Bun.serve({ fetch: handler });                       // Bun
Deno.serve(handler);                                 // Deno
export default { fetch: handler };                   // Cloudflare Workers
```

## Admin actions

Capture, cancel and refund are deliberately **not** HTTP routes: call `payments.capture/cancel/refund(id)` from
your own admin endpoints, behind your own authorization.

Tested: Node http and the Web handler (including real Stripe webhooks). The Express, Next.js, Hono, Bun,
Deno and Workers snippets use the same handler but have not been run in those frameworks here.

## The payments-kit family

Browse every package: [npmjs.com/org/payments-kit](https://www.npmjs.com/org/payments-kit)

| Package | Runs on | What it does |
|---|---|---|
| [@payments-kit/core](https://www.npmjs.com/package/@payments-kit/core) | server | Provider contract, enable/disable per request, statuses, idempotency, webhooks, reconciliation |
| [@payments-kit/server](https://www.npmjs.com/package/@payments-kit/server) | server | HTTP routes with your own authentication; Express, Next.js, Hono, Bun, Workers |
| [@payments-kit/provider-stripe](https://www.npmjs.com/package/@payments-kit/provider-stripe) | server | Stripe adapter (PaymentIntents, capture, refunds, webhooks) |
| [@payments-kit/provider-razorpay](https://www.npmjs.com/package/@payments-kit/provider-razorpay) | server | Razorpay adapter (Orders, UPI, cards, capture, refunds, webhooks) |
| [@payments-kit/provider-mock](https://www.npmjs.com/package/@payments-kit/provider-mock) | server | Fake gateway for development and tests |
| [@payments-kit/store-sql](https://www.npmjs.com/package/@payments-kit/store-sql) | server | Storage on PostgreSQL, MySQL, SQLite or any SQL database |
| [@payments-kit/client](https://www.npmjs.com/package/@payments-kit/client) | browser | Browser SDK, no secrets, works with any framework |
| [@payments-kit/react](https://www.npmjs.com/package/@payments-kit/react) | browser | React hooks on top of the client |

### Which packages do I need?

| You want | Backend | Frontend |
|---|---|---|
| Stripe with React | `core` `server` `provider-stripe` `store-sql` + `stripe` | `client` `react` + `@stripe/stripe-js` |
| Razorpay (UPI, cards) with any framework | `core` `server` `provider-razorpay` `store-sql` | `client` + Razorpay Checkout script |
| Several gateways, chosen per country or tenant | `core` `server` + one `provider-*` each | `client` (+ `react`) |
| Your own gateway | `core` `server` + your adapter (see the `core` README) | `client` |
| Tests and demos | add `provider-mock` | n/a |

Every package name is `@payments-kit/<name>`. Install only what you use.
## Source code

The source repository (github.com/s26102000s/payments-kit) is **private** for now, so the Repository, Homepage and
Issues links on this page are not publicly accessible yet. The published package contains everything needed to use it,
including type definitions. Licensed under MIT OR Apache-2.0 (see the license files in this package).

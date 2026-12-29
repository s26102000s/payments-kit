import {
  isPaymentError,
  type CreatePaymentInput,
  type PaymentErrorCode,
  type PaymentRecord,
  type Payments,
} from '@payments-kit/core';

export { bearerAuth, apiKeyAuth } from './auth.js';
export { createMemoryRateLimiter, type MemoryRateLimiterOptions } from './rate-limit.js';

/** Whoever is calling. Shape it however your app needs; only `id` is required. */
export interface Principal {
  id: string;
  [key: string]: unknown;
}

export type PaymentsAction = 'methods.list' | 'intent.create' | 'intent.read';

export interface PaymentsHandlerOptions {
  payments: Payments;
  /** URL prefix the handler is mounted under. Default "/payments". */
  basePath?: string;

  /**
   * Identify the caller using YOUR method: session cookie, JWT, API key, mTLS, anything.
   * Return a Principal, or null when the caller is not authenticated.
   * Webhooks are not affected; they are authenticated by the gateway's signature.
   */
  authenticate?: (request: Request) => Principal | null | Promise<Principal | null>;
  /**
   * Required to run without `authenticate`. Makes every caller anonymous.
   * Suitable for demos and for APIs already protected by a gateway in front.
   */
  allowAnonymous?: boolean;
  /**
   * Decide whether the caller may perform an action. Return false to deny.
   * Default: any authenticated caller may list methods and create intents, and may read a payment
   * only if it has no owner or they own it.
   */
  authorize?: (ctx: {
    action: PaymentsAction;
    principal: Principal | null;
    request: Request;
    providerId?: string;
    payment?: PaymentRecord;
  }) => boolean | Promise<boolean>;
  /** Return false to reject a request with 429. Plug in whatever limiter you use. */
  rateLimit?: (ctx: {
    action: PaymentsAction | 'webhook';
    principal: Principal | null;
    request: Request;
  }) => boolean | Promise<boolean>;

  /**
   * REQUIRED. Decide what the customer is charged. Look the amount up from your own
   * order or cart on the server. Never trust an amount sent by the browser.
   * The returned object may also carry `orderId`, `customer`, `returnUrl`, etc.
   * `owner` defaults to the authenticated principal's id.
   */
  resolveIntent: (args: {
    request: Request;
    body: Record<string, unknown>;
    providerId: string;
    principal: Principal | null;
  }) => CreatePaymentInput | Promise<CreatePaymentInput>;
  /** Value passed to the `enabled` resolver (country, tenant, plan...). */
  resolveContext?: (args: { request: Request; principal: Principal | null }) => unknown | Promise<unknown>;
  /** Called for unexpected (non-PaymentError) failures. Never sent to the client. Pass errors through `redact()` before logging. */
  onError?: (error: unknown, request: Request) => void;
  /**
   * One entry per request, for your logger. Contains no headers, bodies, query strings or
   * client secrets, so it is safe to write as-is.
   */
  log?: (entry: RequestLogEntry) => void;
}

export interface RequestLogEntry {
  method: string;
  /** Route pattern, e.g. "/intents/:id". Ids are not included. */
  route: string;
  status: number;
  durationMs: number;
  action?: PaymentsAction | 'webhook';
  principalId?: string;
  providerId?: string;
  /** Error code from the response body, for 4xx/5xx. */
  errorCode?: string;
  /**
   * Error message from the response body, for 4xx/5xx, at most 200 characters. These are the messages already
   * sent to the client (PaymentError messages never contain secrets; unexpected errors are reported as
   * "Internal error"), so they are safe to log.
   */
  errorMessage?: string;
}

const STATUS_BY_CODE: Record<PaymentErrorCode, number> = {
  invalid_request: 400,
  provider_not_found: 404,
  provider_disabled: 403,
  unsupported_operation: 422,
  payment_not_found: 404,
  invalid_state: 409,
  card_declined: 402,
  provider_error: 502,
  webhook_verification_failed: 400,
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });

const fail = (status: number, code: string, message: string) => json(status, { error: { code, message, retryable: false } });

/** Only fields that are safe to send to a browser. */
export function toPublicPayment(p: PaymentRecord) {
  return {
    id: p.id,
    providerId: p.providerId,
    status: p.status,
    amount: p.amount,
    currency: p.currency,
    clientAction: p.clientAction,
    ...(p.orderId !== undefined && { orderId: p.orderId }),
  };
}

function errorResponse(error: unknown, request: Request, onError?: (e: unknown, r: Request) => void) {
  if (isPaymentError(error)) {
    const status = error.retryable && error.code === 'payment_not_found' ? 404 : STATUS_BY_CODE[error.code];
    return json(status, { error: { code: error.code, message: error.message, retryable: error.retryable } });
  }
  onError?.(error, request);
  return json(500, { error: { code: 'internal_error', message: 'Internal error', retryable: false } });
}

/**
 * Returns a `(Request) => Promise<Response>` function that runs anywhere Web-standard
 * Request/Response exist (Node 18+, Bun, Deno, Cloudflare, Next.js route handlers).
 *
 * Routes (relative to basePath):
 *   GET  /methods            enabled payment methods and their public config
 *   POST /intents            create a payment: { providerId, ... }
 *   GET  /intents/:id        payment status
 *   POST /webhooks/:provider gateway webhooks (raw body, signature verified)
 */
export function createPaymentsHandler(options: PaymentsHandlerOptions) {
  const { payments, resolveIntent, resolveContext, authenticate, authorize, rateLimit, onError } = options;
  if (!authenticate && !options.allowAnonymous) {
    throw new Error(
      'createPaymentsHandler needs an `authenticate` function, or `allowAnonymous: true` to run without authentication.',
    );
  }
  const base = (options.basePath ?? '/payments').replace(/\/+$/, '');

  const isAllowed = async (
    action: PaymentsAction,
    principal: Principal | null,
    request: Request,
    extra: { providerId?: string; payment?: PaymentRecord } = {},
  ): Promise<boolean> => {
    if (authorize) return Boolean(await authorize({ action, principal, request, ...extra }));
    if (action === 'intent.read' && extra.payment?.owner !== undefined) {
      return principal !== null && principal.id === extra.payment.owner;
    }
    return true;
  };

  type Meta = { route: string; action?: PaymentsAction | 'webhook'; principalId?: string; providerId?: string };

  async function handle(request: Request): Promise<Response> {
    if (!options.log) return route(request, { route: 'unknown' });
    const started = performance.now();
    const meta: Meta = { route: 'unknown' };
    const response = await route(request, meta);
    let errorCode: string | undefined;
    let errorMessage: string | undefined;
    if (response.status >= 400) {
      const error = await response
        .clone()
        .json()
        .then((b: { error?: { code?: unknown; message?: unknown } }) => b?.error)
        .catch(() => undefined);
      if (typeof error?.code === 'string') errorCode = error.code;
      if (typeof error?.message === 'string') errorMessage = error.message.slice(0, 200);
    }
    try {
      options.log({
        method: request.method.toUpperCase(),
        route: meta.route,
        status: response.status,
        durationMs: Math.round(performance.now() - started),
        ...(meta.action && { action: meta.action }),
        ...(meta.principalId && { principalId: meta.principalId }),
        ...(meta.providerId && { providerId: meta.providerId }),
        ...(errorCode && { errorCode }),
        ...(errorMessage && { errorMessage }),
      });
    } catch {
      // A broken logger must never break payments.
    }
    return response;
  }
  return handle;

  async function route(request: Request, meta: Meta): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (!url.pathname.startsWith(base + '/')) return fail(404, 'not_found', 'Route not found');
      const segments = url.pathname.slice(base.length + 1).split('/').filter(Boolean);
      const [resource, param] = segments;
      const method = request.method.toUpperCase();

      // Webhooks: authenticated by the gateway signature, not by your auth.
      if (resource === 'webhooks' && param && segments.length === 2 && method === 'POST') {
        meta.route = '/webhooks/:provider';
        meta.action = 'webhook';
        let webhookProvider: string;
        try {
          webhookProvider = decodeURIComponent(param);
        } catch {
          return fail(404, 'provider_not_found', 'Unknown provider'); // malformed %-escape in the path
        }
        meta.providerId = webhookProvider;
        if (rateLimit && !(await rateLimit({ action: 'webhook', principal: null, request }))) {
          return fail(429, 'rate_limited', 'Too many requests');
        }
        const rawBody = await request.text();
        const headers: Record<string, string> = {};
        request.headers.forEach((value, key) => (headers[key.toLowerCase()] = value));
        const result = await payments.handleWebhook(webhookProvider, { rawBody, headers });
        return json(200, { received: true, handled: result.handled });
      }

      let action: PaymentsAction | null = null;
      if (resource === 'methods' && segments.length === 1 && method === 'GET') action = 'methods.list';
      else if (resource === 'intents' && segments.length === 1 && method === 'POST') action = 'intent.create';
      else if (resource === 'intents' && param && segments.length === 2 && method === 'GET') action = 'intent.read';
      if (!action) return fail(404, 'not_found', 'Route not found');
      meta.action = action;
      meta.route = action === 'methods.list' ? '/methods' : action === 'intent.create' ? '/intents' : '/intents/:id';

      let principal: Principal | null = null;
      if (authenticate) {
        try {
          principal = await authenticate(request);
        } catch (error) {
          onError?.(error, request);
          principal = null;
        }
        if (!principal && !options.allowAnonymous) return fail(401, 'unauthorized', 'Authentication required');
        if (principal) meta.principalId = principal.id;
      }

      if (rateLimit && !(await rateLimit({ action, principal, request }))) {
        return fail(429, 'rate_limited', 'Too many requests');
      }

      if (action === 'methods.list') {
        if (!(await isAllowed(action, principal, request))) return fail(403, 'forbidden', 'Not allowed');
        const context = await resolveContext?.({ request, principal });
        return json(200, { methods: await payments.listMethods(context) });
      }

      if (action === 'intent.create') {
        let body: Record<string, unknown>;
        try {
          const parsed: unknown = await request.json();
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error();
          body = parsed as Record<string, unknown>;
        } catch {
          return fail(400, 'invalid_request', 'Body must be a JSON object');
        }
        const providerId = body.providerId;
        if (typeof providerId !== 'string' || !providerId) return fail(400, 'invalid_request', 'providerId is required');
        meta.providerId = providerId;
        if (!(await isAllowed(action, principal, request, { providerId }))) return fail(403, 'forbidden', 'Not allowed');

        const context = await resolveContext?.({ request, principal });
        const input = await resolveIntent({ request, body, providerId, principal });
        // Keys are namespaced per caller so one user can never replay another user's key. The id's length is part
        // of the key, so ("a", "b:c") and ("a:b", "c") cannot produce the same string.
        const headerKey = request.headers.get('idempotency-key');
        const idempotencyKey = headerKey
          ? principal
            ? `${principal.id.length}:${principal.id}:${headerKey}`
            : headerKey
          : input.idempotencyKey;
        const owner = input.owner ?? principal?.id;
        const payment = await payments.createPayment(
          providerId,
          {
            ...input,
            ...(idempotencyKey && { idempotencyKey }),
            ...(owner !== undefined && { owner }),
          },
          context,
        );
        return json(201, { payment: toPublicPayment(payment) });
      }

      // intent.read
      const payment = await payments.getPayment(param!);
      // A denied read looks the same as a missing payment, so ids cannot be probed.
      if (!payment || !(await isAllowed(action, principal, request, { payment }))) {
        return fail(404, 'payment_not_found', 'Payment not found');
      }
      return json(200, { payment: toPublicPayment(payment) });
    } catch (error) {
      return errorResponse(error, request, onError);
    }
  };
}

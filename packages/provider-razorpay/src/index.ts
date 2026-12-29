import {
  PaymentError,
  type PaymentEvent,
  type PaymentProvider,
  type PaymentStatus,
} from '@payments-kit/core';

export interface RazorpayProviderOptions {
  /** Key id (rzp_test_... / rzp_live_...). Public: Checkout.js needs it in the browser. */
  keyId: string;
  /** Key secret. Server only. */
  keySecret: string;
  /** Secret you set on the webhook in the Razorpay Dashboard. Server only. */
  webhookSecret: string;
  id?: string;
  /** Default https://api.razorpay.com/v1 */
  baseUrl?: string;
  /** Per-request timeout. Default 15 seconds. */
  timeoutMs?: number;
  /** Custom fetch (tests, proxies). Defaults to globalThis.fetch. */
  fetch?: typeof fetch;
}

/** Shape of a Razorpay payment entity, limited to the fields we read. */
export interface RazorpayPayment {
  id: string;
  order_id?: string | null;
  amount: number;
  currency: string;
  status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed' | 'pending';
  captured?: boolean;
  amount_refunded?: number;
}

/** Map one Razorpay payment entity onto our status model. */
export function mapPaymentStatus(p: RazorpayPayment): { status: PaymentStatus; refundedAmount: number } {
  const refunded = p.amount_refunded ?? 0;
  switch (p.status) {
    case 'created':
      return { status: 'pending', refundedAmount: 0 };
    case 'pending': // e.g. Cash on Delivery: order placed, money not collected yet
      return { status: 'processing', refundedAmount: 0 };
    case 'authorized':
      return { status: 'authorized', refundedAmount: 0 };
    case 'failed':
      return { status: 'failed', refundedAmount: 0 };
    case 'captured':
    case 'refunded':
      // An uncaptured payment that gets refunded is Razorpay's auto-refund: money never moved.
      if (p.captured === false) return { status: 'canceled', refundedAmount: refunded };
      if (refunded <= 0) return { status: 'captured', refundedAmount: 0 };
      return { status: refunded >= p.amount ? 'refunded' : 'partially_refunded', refundedAmount: refunded };
    default:
      return { status: 'pending', refundedAmount: refunded };
  }
}

const SUCCESS_ORDER: PaymentStatus[] = ['refunded', 'partially_refunded', 'captured', 'authorized', 'processing'];

/** An order can have many payment attempts. The order's state is its most advanced attempt. */
export function summarizeAttempts(payments: RazorpayPayment[]): { status: PaymentStatus; refundedAmount: number; payment?: RazorpayPayment } {
  const mapped = payments.map((p) => ({ payment: p, ...mapPaymentStatus(p) }));
  for (const status of SUCCESS_ORDER) {
    const hit = mapped.find((m) => m.status === status);
    if (hit) return hit;
  }
  const canceled = mapped.find((m) => m.status === 'canceled');
  if (canceled) return canceled;
  if (mapped.length > 0 && mapped.every((m) => m.status === 'failed')) return { status: 'failed', refundedAmount: 0 };
  return { status: 'pending', refundedAmount: 0 };
}

const encoder = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(message: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(message)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time comparison, so signature checks do not leak timing. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Verify the `razorpay_signature` that Checkout.js returns to the browser.
 * Optional with this library (webhooks are the source of truth), but useful for instant UI feedback.
 */
export async function verifyCheckoutSignature(args: {
  orderId: string;
  paymentId: string;
  signature: string;
  keySecret: string;
}): Promise<boolean> {
  const expected = await hmacHex(args.keySecret, `${args.orderId}|${args.paymentId}`);
  return safeEqual(expected, args.signature.toLowerCase());
}

/** Razorpay refund idempotency keys: 10-36 chars of letters, digits, "-" and "_". */
async function refundIdempotencyKey(key: string): Promise<string> {
  return /^[A-Za-z0-9_-]{10,36}$/.test(key) ? key : (await sha256Hex(key)).slice(0, 32);
}

interface RazorpayErrorBody {
  error?: { code?: string; description?: string; reason?: string; field?: string };
}

export function razorpayProvider(options: RazorpayProviderOptions): PaymentProvider {
  const id = options.id ?? 'razorpay';
  const baseUrl = (options.baseUrl ?? 'https://api.razorpay.com/v1').replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? 15_000;
  const auth = `Basic ${btoa(`${options.keyId}:${options.keySecret}`)}`;

  async function call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const doFetch = options.fetch ?? globalThis.fetch;
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${path}`, {
        method,
        headers: {
          authorization: auth,
          accept: 'application/json',
          ...(body !== undefined && { 'content-type': 'application/json' }),
          ...headers,
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      throw new PaymentError('provider_error', 'Could not reach Razorpay', { providerId: id, retryable: true, cause });
    }
    const data = (await response.json().catch(() => ({}))) as T & RazorpayErrorBody;
    if (response.ok) return data;

    const description = data.error?.description ?? `Razorpay returned HTTP ${response.status}`;
    if (response.status === 401) {
      throw new PaymentError('provider_error', 'Razorpay rejected the API credentials (check key id and secret)', { providerId: id });
    }
    if (response.status === 429 || response.status >= 500) {
      throw new PaymentError('provider_error', description, { providerId: id, retryable: true });
    }
    throw new PaymentError('invalid_request', description, { providerId: id });
  }

  const listAttempts = async (orderId: string) =>
    (await call<{ items: RazorpayPayment[] }>('GET', `/orders/${encodeURIComponent(orderId)}/payments`)).items ?? [];

  const findAttempt = async (orderId: string, statuses: RazorpayPayment['status'][], label: string) => {
    const attempt = (await listAttempts(orderId)).find((p) => statuses.includes(p.status));
    if (!attempt) {
      throw new PaymentError('invalid_state', `No ${label} Razorpay payment for this order`, { providerId: id });
    }
    return attempt;
  };

  return {
    id,
    displayName: 'Razorpay',
    // Razorpay orders cannot be canceled; uncaptured payments are auto-refunded by Razorpay.
    capabilities: { capture: true, cancel: false, refund: true, partialRefund: true },

    publicConfig: () => ({ keyId: options.keyId }),

    async createPayment(input) {
      const notes: Record<string, string> = { paymentId: input.paymentId };
      if (input.orderId) notes.orderId = input.orderId.slice(0, 256);
      for (const [k, v] of Object.entries(input.metadata ?? {})) {
        if (Object.keys(notes).length >= 15) break; // Razorpay allows 15 notes
        notes[k.slice(0, 256)] = String(v).slice(0, 256);
      }
      // Razorpay has no idempotency for orders. The core dedupes by key before calling us; a rare
      // concurrent duplicate creates an extra unpaid order, which can never be charged twice.
      const order = await call<{ id: string; amount: number; currency: string; status: string }>('POST', '/orders', {
        amount: input.amount,
        currency: input.currency,
        receipt: input.paymentId, // unique per payment, 36 chars (Razorpay max is 40)
        notes,
        ...input.providerOptions,
      });
      return {
        providerPaymentId: order.id,
        status: 'pending',
        clientAction: {
          type: 'custom',
          data: { provider: 'razorpay', keyId: options.keyId, orderId: order.id, amount: order.amount, currency: order.currency },
        },
        raw: order,
      };
    },

    async capture(orderId, opts) {
      const attempt = await findAttempt(orderId, ['authorized', 'captured'], 'authorized');
      if (attempt.status === 'captured') return { status: 'captured', raw: attempt }; // already done: retry-safe
      const captured = await call<RazorpayPayment>('POST', `/payments/${encodeURIComponent(attempt.id)}/capture`, {
        amount: opts.amount ?? attempt.amount,
        currency: attempt.currency,
      });
      return { status: mapPaymentStatus(captured).status, raw: captured };
    },

    async refund(orderId, opts) {
      const attempt = await findAttempt(orderId, ['captured', 'refunded'], 'captured');
      const refund = await call<{ id: string; amount: number; status: string }>(
        'POST',
        `/payments/${encodeURIComponent(attempt.id)}/refund`,
        {
          ...(opts.amount !== undefined && { amount: opts.amount }),
          ...(opts.reason && { notes: { reason: opts.reason.slice(0, 256) } }),
        },
        { 'X-Refund-Idempotency': await refundIdempotencyKey(opts.idempotencyKey) },
      );
      // Refunds settle asynchronously; the refund.processed webhook carries the final total.
      return {
        status: 'partially_refunded',
        refundedAmount: (attempt.amount_refunded ?? 0) + refund.amount,
        raw: refund,
      };
    },

    async retrieve(orderId) {
      const { status, refundedAmount } = summarizeAttempts(await listAttempts(orderId));
      return { status, refundedAmount };
    },

    async verifyWebhook({ rawBody, headers }) {
      const signature = headers['x-razorpay-signature'];
      if (!signature) {
        throw new PaymentError('webhook_verification_failed', 'Missing X-Razorpay-Signature header', { providerId: id });
      }
      const expected = await hmacHex(options.webhookSecret, rawBody);
      if (!safeEqual(expected, signature.toLowerCase())) {
        throw new PaymentError('webhook_verification_failed', 'Invalid Razorpay signature', { providerId: id });
      }
      let event: {
        event: string;
        created_at?: number;
        payload?: { payment?: { entity: RazorpayPayment }; order?: { entity: { id: string } } };
      };
      try {
        event = JSON.parse(rawBody);
      } catch {
        throw new PaymentError('webhook_verification_failed', 'Malformed Razorpay webhook body', { providerId: id });
      }
      // Razorpay puts the unique event id in a header; automatic retries keep it.
      const eventId = headers['x-razorpay-event-id'] ?? `sha256:${await sha256Hex(rawBody)}`;
      return normalizeEvent(event, eventId, id);
    },
  };
}

const HANDLED_EVENTS = new Set([
  'payment.authorized',
  'payment.captured',
  'payment.failed',
  'payment.pending',
  'order.paid',
  'refund.processed',
]);

export function normalizeEvent(
  event: { event: string; created_at?: number; payload?: { payment?: { entity: RazorpayPayment }; order?: { entity: { id: string } } } },
  eventId: string,
  providerId: string,
): PaymentEvent | null {
  if (!HANDLED_EVENTS.has(event.event)) return null;
  const payment = event.payload?.payment?.entity;
  const orderId = payment?.order_id ?? event.payload?.order?.entity?.id;
  if (!payment || !orderId) return null; // payments outside Orders (e.g. payment links) are not ours

  const mapped = mapPaymentStatus(payment);
  const refundedAmount = mapped.refundedAmount;
  let status = mapped.status;
  // The payload is a snapshot; trust the event type for the transition it reports.
  if (event.event === 'payment.failed') status = 'failed';
  if (event.event === 'payment.authorized' && status === 'pending') status = 'authorized';
  if ((event.event === 'payment.captured' || event.event === 'order.paid') && (status === 'pending' || status === 'authorized')) {
    status = 'captured';
  }

  return {
    id: eventId,
    providerId,
    providerPaymentId: orderId,
    status,
    ...(refundedAmount > 0 && { refundedAmount }),
    occurredAt: new Date((event.created_at ?? Math.floor(Date.now() / 1000)) * 1000),
    raw: event,
  };
}

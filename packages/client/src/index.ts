export type PaymentStatus =
  | 'pending'
  | 'requires_action'
  | 'processing'
  | 'authorized'
  | 'captured'
  | 'failed'
  | 'canceled'
  | 'partially_refunded'
  | 'refunded';

export type ClientAction =
  | { type: 'none' }
  | { type: 'client_secret'; clientSecret: string; publishableKey?: string }
  | { type: 'redirect'; url: string }
  | { type: 'custom'; data: Record<string, unknown> };

export interface PaymentMethod {
  id: string;
  displayName: string;
  capabilities: { capture: boolean; cancel: boolean; refund: boolean; partialRefund: boolean };
  /** Public configuration, such as a publishable key. */
  config: Record<string, unknown>;
}

export interface Payment {
  id: string;
  providerId: string;
  status: PaymentStatus;
  amount: number;
  currency: string;
  clientAction: ClientAction;
  orderId?: string;
}

export interface PaymentsClientOptions {
  /** Where the server handler is mounted, e.g. "/api/payments" or "https://api.example.com/payments". */
  baseUrl: string;
  /** Extra headers, e.g. auth. May be async. */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
  /** Defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  credentials?: RequestCredentials;
}

export class PaymentsClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;
  constructor(code: string, message: string, status: number, retryable = false) {
    super(message);
    this.name = 'PaymentsClientError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

export interface CreateIntentInput {
  providerId: string;
  /**
   * Anything your server's `resolveIntent` reads, such as an order id.
   * Do not rely on amounts sent from here: the server decides what to charge.
   */
  [key: string]: unknown;
}

export interface PaymentsClient {
  listMethods(): Promise<PaymentMethod[]>;
  createIntent(input: CreateIntentInput, options?: { idempotencyKey?: string }): Promise<Payment>;
  getPayment(id: string): Promise<Payment>;
  /** Poll until the payment leaves a transitional status or the timeout passes. */
  waitForSettled(
    id: string,
    options?: { intervalMs?: number; timeoutMs?: number; signal?: AbortSignal },
  ): Promise<Payment>;
}

const SETTLED: ReadonlySet<PaymentStatus> = new Set([
  'authorized',
  'captured',
  'failed',
  'canceled',
  'partially_refunded',
  'refunded',
]);

export function createPaymentsClient(options: PaymentsClientOptions): PaymentsClient {
  const base = options.baseUrl.replace(/\/+$/, '');

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const doFetch = options.fetch ?? globalThis.fetch;
    const extra = typeof options.headers === 'function' ? await options.headers() : (options.headers ?? {});
    const headers = new Headers({ accept: 'application/json', ...extra });
    if (init.body) headers.set('content-type', 'application/json');
    new Headers(init.headers).forEach((v, k) => headers.set(k, v));

    let response: Response;
    try {
      response = await doFetch(`${base}${path}`, {
        ...init,
        headers,
        ...(options.credentials && { credentials: options.credentials }),
      });
    } catch (error) {
      throw new PaymentsClientError('network_error', (error as Error).message || 'Network error', 0, true);
    }

    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const e = data?.error;
      throw new PaymentsClientError(
        e?.code ?? 'http_error',
        e?.message ?? `Request failed with status ${response.status}`,
        response.status,
        Boolean(e?.retryable) || response.status >= 500,
      );
    }
    return data as T;
  }

  const client: PaymentsClient = {
    async listMethods() {
      return (await request<{ methods: PaymentMethod[] }>('/methods')).methods;
    },

    async createIntent(input, opts = {}) {
      const headers: Record<string, string> = {};
      if (opts.idempotencyKey) headers['idempotency-key'] = opts.idempotencyKey;
      const res = await request<{ payment: Payment }>('/intents', {
        method: 'POST',
        body: JSON.stringify(input),
        headers,
      });
      return res.payment;
    },

    async getPayment(id) {
      return (await request<{ payment: Payment }>(`/intents/${encodeURIComponent(id)}`)).payment;
    },

    async waitForSettled(id, opts = {}) {
      const interval = opts.intervalMs ?? 1500;
      const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
      for (;;) {
        const payment = await client.getPayment(id);
        if (SETTLED.has(payment.status)) return payment;
        if (opts.signal?.aborted) throw new PaymentsClientError('aborted', 'Aborted', 0);
        if (Date.now() + interval > deadline) return payment;
        await new Promise((r) => setTimeout(r, interval));
      }
    },
  };
  return client;
}

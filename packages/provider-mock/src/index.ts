import {
  PaymentError,
  type PaymentEvent,
  type PaymentProvider,
  type PaymentStatus,
  type WebhookRequest,
} from '@payments-kit/core';

export interface MockProviderOptions {
  id?: string;
  displayName?: string;
  /** Shared secret that "signs" mock webhooks. */
  webhookSecret?: string;
}

export interface MockProvider extends PaymentProvider {
  /** Build a signed webhook request, as if the gateway had called your server. */
  simulate(
    providerPaymentId: string,
    status: PaymentStatus,
    extra?: { eventId?: string; refundedAmount?: number },
  ): WebhookRequest;
}

interface MockPayment {
  status: PaymentStatus;
  amount: number;
  refunded: number;
}

const SIGNATURE_HEADER = 'x-mock-signature';

export function mockProvider(options: MockProviderOptions = {}): MockProvider {
  const id = options.id ?? 'mock';
  const secret = options.webhookSecret ?? 'mock_whsec';
  const payments = new Map<string, MockPayment>();
  const byIdempotencyKey = new Map<string, string>();
  let counter = 0;

  const need = (providerPaymentId: string): MockPayment => {
    const p = payments.get(providerPaymentId);
    if (!p) throw new PaymentError('payment_not_found', 'Unknown mock payment', { providerId: id });
    return p;
  };

  return {
    id,
    displayName: options.displayName ?? 'Mock Gateway',
    capabilities: { capture: true, cancel: true, refund: true, partialRefund: true },

    publicConfig: () => ({ mode: 'mock' }),

    async createPayment(input) {
      const known = byIdempotencyKey.get(input.idempotencyKey);
      const providerPaymentId = known ?? `mock_pay_${++counter}`;
      if (!known) {
        byIdempotencyKey.set(input.idempotencyKey, providerPaymentId);
        payments.set(providerPaymentId, { status: 'requires_action', amount: input.amount, refunded: 0 });
      }
      return {
        providerPaymentId,
        status: 'requires_action',
        clientAction: { type: 'client_secret', clientSecret: `${providerPaymentId}_secret` },
      };
    },

    async capture(providerPaymentId) {
      const p = need(providerPaymentId);
      p.status = 'captured';
      return { status: p.status };
    },

    async cancel(providerPaymentId) {
      const p = need(providerPaymentId);
      p.status = 'canceled';
      return { status: p.status };
    },

    async refund(providerPaymentId, opts) {
      const p = need(providerPaymentId);
      p.refunded = Math.min(p.amount, p.refunded + (opts.amount ?? p.amount - p.refunded));
      p.status = p.refunded >= p.amount ? 'refunded' : 'partially_refunded';
      return { status: p.status, refundedAmount: p.refunded };
    },

    async retrieve(providerPaymentId) {
      const p = need(providerPaymentId);
      return { status: p.status, refundedAmount: p.refunded };
    },

    async verifyWebhook({ rawBody, headers }) {
      if (headers[SIGNATURE_HEADER] !== secret) {
        throw new PaymentError('webhook_verification_failed', 'Invalid mock signature', { providerId: id });
      }
      let body: { id: string; paymentId: string; status: PaymentStatus; refundedAmount?: number };
      try {
        body = JSON.parse(rawBody);
      } catch {
        throw new PaymentError('webhook_verification_failed', 'Malformed webhook body', { providerId: id });
      }
      const event: PaymentEvent = {
        id: body.id,
        providerId: id,
        providerPaymentId: body.paymentId,
        status: body.status,
        occurredAt: new Date(),
        raw: body,
        ...(body.refundedAmount !== undefined && { refundedAmount: body.refundedAmount }),
      };
      return event;
    },

    simulate(providerPaymentId, status, extra = {}) {
      return {
        rawBody: JSON.stringify({
          id: extra.eventId ?? `evt_${Date.now()}_${Math.random().toString(36).slice(2)}`,
          paymentId: providerPaymentId,
          status,
          ...(extra.refundedAmount !== undefined && { refundedAmount: extra.refundedAmount }),
        }),
        headers: { [SIGNATURE_HEADER]: secret },
      };
    },
  };
}

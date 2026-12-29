import Stripe from 'stripe';
import {
  PaymentError,
  type PaymentEvent,
  type PaymentProvider,
  type PaymentStatus,
} from '@payments-kit/core';

export interface StripeProviderOptions {
  /** Server-side secret key (sk_...). Never sent to the browser. */
  secretKey: string;
  /** Signing secret for your webhook endpoint (whsec_...). */
  webhookSecret: string;
  /** Publishable key (pk_...). Returned to the browser so it can load Stripe.js. */
  publishableKey: string;
  id?: string;
  /** "manual" authorizes first so you can capture later. Default "automatic". */
  captureMethod?: 'automatic' | 'manual';
  /** Provide your own configured Stripe client (also useful in tests). */
  client?: Stripe;
}

export function mapIntentStatus(status: Stripe.PaymentIntent.Status): PaymentStatus {
  switch (status) {
    case 'requires_payment_method':
    case 'requires_confirmation':
      return 'pending';
    case 'requires_action':
      return 'requires_action';
    case 'processing':
      return 'processing';
    case 'requires_capture':
      return 'authorized';
    case 'succeeded':
      return 'captured';
    case 'canceled':
      return 'canceled';
    default:
      return 'pending';
  }
}

function toPaymentError(error: unknown, providerId: string): PaymentError {
  if (error instanceof PaymentError) return error;
  if (error instanceof Stripe.errors.StripeError) {
    const base = { providerId, cause: error };
    if (error.type === 'StripeCardError') {
      return new PaymentError('card_declined', error.message, base);
    }
    if (error.type === 'StripeInvalidRequestError') {
      return new PaymentError('invalid_request', error.message, base);
    }
    const retryable =
      error.type === 'StripeConnectionError' ||
      error.type === 'StripeRateLimitError' ||
      error.type === 'StripeAPIError';
    return new PaymentError('provider_error', error.message, { ...base, retryable });
  }
  return new PaymentError('provider_error', 'Unexpected Stripe adapter error', { providerId, cause: error });
}

export function stripeProvider(options: StripeProviderOptions): PaymentProvider {
  const id = options.id ?? 'stripe';
  const stripe = options.client ?? new Stripe(options.secretKey);

  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      throw toPaymentError(error, id);
    }
  };

  return {
    id,
    displayName: 'Stripe',
    capabilities: { capture: true, cancel: true, refund: true, partialRefund: true },

    publicConfig: () => ({ publishableKey: options.publishableKey }),

    createPayment: (input) =>
      wrap(async () => {
        const intent = await stripe.paymentIntents.create(
          {
            amount: input.amount,
            currency: input.currency.toLowerCase(),
            automatic_payment_methods: { enabled: true },
            capture_method: options.captureMethod ?? 'automatic',
            metadata: { ...input.metadata, paymentId: input.paymentId, ...(input.orderId && { orderId: input.orderId }) },
            ...(input.customer?.email && { receipt_email: input.customer.email }),
            ...(input.providerOptions as Stripe.PaymentIntentCreateParams | undefined),
          },
          { idempotencyKey: input.idempotencyKey },
        );
        if (!intent.client_secret) {
          throw new PaymentError('provider_error', 'Stripe returned no client secret', { providerId: id });
        }
        return {
          providerPaymentId: intent.id,
          status: mapIntentStatus(intent.status),
          clientAction: {
            type: 'client_secret' as const,
            clientSecret: intent.client_secret,
            publishableKey: options.publishableKey,
          },
          raw: intent,
        };
      }),

    capture: (providerPaymentId, opts) =>
      wrap(async () => {
        const intent = await stripe.paymentIntents.capture(
          providerPaymentId,
          opts.amount !== undefined ? { amount_to_capture: opts.amount } : {},
          { idempotencyKey: opts.idempotencyKey },
        );
        return { status: mapIntentStatus(intent.status), raw: intent };
      }),

    cancel: (providerPaymentId, opts) =>
      wrap(async () => {
        const intent = await stripe.paymentIntents.cancel(providerPaymentId, {}, { idempotencyKey: opts.idempotencyKey });
        return { status: mapIntentStatus(intent.status), raw: intent };
      }),

    refund: (providerPaymentId, opts) =>
      wrap(async () => {
        const refund = await stripe.refunds.create(
          {
            payment_intent: providerPaymentId,
            ...(opts.amount !== undefined && { amount: opts.amount }),
            ...(opts.reason === 'duplicate' || opts.reason === 'fraudulent' || opts.reason === 'requested_by_customer'
              ? { reason: opts.reason }
              : {}),
          },
          { idempotencyKey: opts.idempotencyKey },
        );
        // The authoritative refunded total and status arrive via the charge.refunded webhook.
        return {
          status: refund.status === 'failed' ? ('captured' as const) : ('partially_refunded' as const),
          raw: refund,
        };
      }),

    retrieve: (providerPaymentId) =>
      wrap(async () => {
        const intent = await stripe.paymentIntents.retrieve(providerPaymentId, { expand: ['latest_charge'] });
        const charge = typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
        const refunded = charge?.amount_refunded ?? 0;
        let status = mapIntentStatus(intent.status);
        if (status === 'captured' && refunded > 0) {
          status = refunded >= (charge?.amount ?? intent.amount) ? 'refunded' : 'partially_refunded';
        }
        return { status, refundedAmount: refunded };
      }),

    async verifyWebhook({ rawBody, headers }) {
      const signature = headers['stripe-signature'];
      if (!signature) {
        throw new PaymentError('webhook_verification_failed', 'Missing Stripe-Signature header', { providerId: id });
      }
      let event: Stripe.Event;
      try {
        event = await stripe.webhooks.constructEventAsync(rawBody, signature, options.webhookSecret);
      } catch {
        throw new PaymentError('webhook_verification_failed', 'Invalid Stripe signature', { providerId: id });
      }
      return normalizeEvent(event, id);
    },
  };
}

export function normalizeEvent(event: Stripe.Event, providerId: string): PaymentEvent | null {
  const base = { id: event.id, providerId, occurredAt: new Date(event.created * 1000), raw: event };

  if (event.type.startsWith('payment_intent.')) {
    const intent = event.data.object as Stripe.PaymentIntent;
    let status: PaymentStatus | null = null;
    switch (event.type) {
      case 'payment_intent.succeeded':
        status = 'captured';
        break;
      case 'payment_intent.amount_capturable_updated':
        status = 'authorized';
        break;
      case 'payment_intent.payment_failed':
        status = 'failed';
        break;
      case 'payment_intent.canceled':
        status = 'canceled';
        break;
      case 'payment_intent.processing':
        status = 'processing';
        break;
      case 'payment_intent.requires_action':
        status = 'requires_action';
        break;
    }
    return status ? { ...base, providerPaymentId: intent.id, status } : null;
  }

  if (event.type === 'charge.refunded') {
    const charge = event.data.object as Stripe.Charge;
    if (!charge.payment_intent) return null;
    const providerPaymentId =
      typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent.id;
    return {
      ...base,
      providerPaymentId,
      status: charge.amount_refunded >= charge.amount ? 'refunded' : 'partially_refunded',
      refundedAmount: charge.amount_refunded,
    };
  }

  return null;
}

import type {
  PaymentEvent,
  PaymentStatus,
  ProviderCapabilities,
  ProviderCreatePaymentInput,
  ProviderOperationResult,
  ProviderPaymentResult,
  WebhookRequest,
} from './types.js';

/**
 * The contract every gateway adapter implements. Built-in adapters and
 * user-written adapters use the same interface.
 *
 * Adapters must throw PaymentError (never raw gateway errors) and must not
 * include secrets in error messages.
 */
export interface PaymentProvider {
  /** Unique, stable identifier such as "stripe". Used in URLs and stored records. */
  readonly id: string;
  readonly displayName?: string;
  readonly capabilities: ProviderCapabilities;

  /** Values safe to send to browsers (publishable keys, supported currencies). Never secrets. */
  publicConfig?(): Record<string, unknown>;

  createPayment(input: ProviderCreatePaymentInput): Promise<ProviderPaymentResult>;

  /** Required when capabilities.capture is true. */
  capture?(
    providerPaymentId: string,
    options: { amount?: number; idempotencyKey: string },
  ): Promise<ProviderOperationResult>;

  /** Required when capabilities.cancel is true. */
  cancel?(
    providerPaymentId: string,
    options: { idempotencyKey: string },
  ): Promise<ProviderOperationResult>;

  /** Required when capabilities.refund is true. Omitted amount means full refund. */
  refund?(
    providerPaymentId: string,
    options: { amount?: number; reason?: string; idempotencyKey: string },
  ): Promise<ProviderOperationResult>;

  /**
   * Fetch the gateway's current view of a payment. Used by Payments.sync() to repair
   * state after missed webhooks. Optional.
   */
  retrieve?(providerPaymentId: string): Promise<{ status: PaymentStatus; refundedAmount?: number }>;

  /**
   * Verify the signature against the raw body and return a normalized event.
   * Return null for valid events the app does not care about.
   * Throw PaymentError('webhook_verification_failed') on a bad signature.
   */
  verifyWebhook(request: WebhookRequest): Promise<PaymentEvent | null>;
}

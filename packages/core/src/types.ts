/**
 * Normalized payment lifecycle. Every adapter maps its gateway's states onto these.
 */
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

/** What the browser must do next. Contains only values that are safe to expose. */
export type ClientAction =
  | { type: 'none' }
  | { type: 'client_secret'; clientSecret: string; publishableKey?: string }
  | { type: 'redirect'; url: string }
  | { type: 'custom'; data: Record<string, unknown> };

export interface ProviderCapabilities {
  capture: boolean;
  cancel: boolean;
  refund: boolean;
  partialRefund: boolean;
}

/** Input to Payments.createPayment. Amount is in minor units (e.g. cents, paise). */
export interface CreatePaymentInput {
  /** Integer, minor units. 1000 with currency USD = $10.00. */
  amount: number;
  /** ISO 4217 code. */
  currency: string;
  orderId?: string;
  customer?: { id?: string; email?: string; name?: string };
  returnUrl?: string;
  /** Free-form data stored with the payment and passed to the gateway where supported. */
  metadata?: Record<string, string>;
  /** Repeating a request with the same key returns the original payment. */
  idempotencyKey?: string;
  /** Gateway-specific options (escape hatch). Passed through untouched. */
  providerOptions?: Record<string, unknown>;
  /** Opaque id of whoever owns this payment (your user id). Used for access control. */
  owner?: string;
}

/** What an adapter receives. Validated and always carries an idempotency key. */
export interface ProviderCreatePaymentInput extends CreatePaymentInput {
  idempotencyKey: string;
  /** Our internal payment id; adapters should attach it as gateway metadata. */
  paymentId: string;
}

export interface ProviderPaymentResult {
  providerPaymentId: string;
  status: PaymentStatus;
  clientAction: ClientAction;
  /** Untouched gateway response, for debugging and gateway-specific needs. */
  raw?: unknown;
}

export interface ProviderOperationResult {
  status: PaymentStatus;
  refundedAmount?: number;
  raw?: unknown;
}

export interface WebhookRequest {
  /** Exact bytes received, decoded as UTF-8. Do not parse and re-serialize before verifying. */
  rawBody: string;
  /** Header names are lowercase. */
  headers: Record<string, string>;
}

/** Normalized gateway event. */
export interface PaymentEvent {
  /** Unique per gateway; used to ignore duplicate deliveries. */
  id: string;
  providerId: string;
  providerPaymentId: string;
  /** The status the payment moves to. */
  status: PaymentStatus;
  /** Cumulative refunded amount in minor units, when known. */
  refundedAmount?: number;
  occurredAt: Date;
  raw?: unknown;
}

export interface PaymentRecord {
  id: string;
  providerId: string;
  providerPaymentId: string;
  status: PaymentStatus;
  amount: number;
  currency: string;
  refundedAmount: number;
  orderId?: string;
  metadata?: Record<string, string>;
  idempotencyKey: string;
  clientAction: ClientAction;
  owner?: string;
  /** Incremented by the store on every update. Used for compare-and-set. */
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentMethodInfo {
  id: string;
  displayName: string;
  capabilities: ProviderCapabilities;
  /** Public configuration only (publishable keys, supported currencies...). */
  config: Record<string, unknown>;
}

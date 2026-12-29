export type PaymentErrorCode =
  | 'invalid_request'
  | 'provider_not_found'
  | 'provider_disabled'
  | 'unsupported_operation'
  | 'payment_not_found'
  | 'invalid_state'
  | 'card_declined'
  | 'provider_error'
  | 'webhook_verification_failed';

export interface PaymentErrorOptions {
  /** True if repeating the same request later may succeed (network, 5xx, rate limit). */
  retryable?: boolean;
  providerId?: string;
  cause?: unknown;
}

/**
 * The only error type adapters should throw. Messages must never contain secrets.
 */
export class PaymentError extends Error {
  readonly code: PaymentErrorCode;
  readonly retryable: boolean;
  readonly providerId?: string;

  constructor(code: PaymentErrorCode, message: string, options: PaymentErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'PaymentError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    if (options.providerId !== undefined) this.providerId = options.providerId;
  }
}

export function isPaymentError(error: unknown): error is PaymentError {
  return error instanceof PaymentError;
}

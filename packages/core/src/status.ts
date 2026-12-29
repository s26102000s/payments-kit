import type { PaymentStatus } from './types.js';

const RANK: Record<PaymentStatus, number> = {
  pending: 0,
  requires_action: 1,
  processing: 2,
  authorized: 3,
  captured: 4,
  partially_refunded: 5,
  refunded: 6,
  // failed and canceled are handled separately
  failed: -1,
  canceled: -1,
};

const FINAL: ReadonlySet<PaymentStatus> = new Set(['canceled', 'refunded']);

/**
 * Gateways deliver webhooks out of order. This decides whether an incoming status
 * may replace the stored one, so a late "processing" never overwrites "captured".
 *
 * "failed" is not final: Stripe and Razorpay both let the customer retry after a failed
 * attempt. From "failed" only real success signals are accepted, so a stale in-flight
 * event ("processing") cannot revive a payment that actually failed.
 */
export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  if (from === to) return true;
  if (FINAL.has(from)) return false;
  if (from === 'failed') return RANK[to] >= RANK.authorized;
  if (to === 'failed' || to === 'canceled') return RANK[from] < RANK.captured;
  return RANK[to] >= RANK[from];
}

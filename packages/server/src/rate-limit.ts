import type { PaymentsAction, Principal } from './index.js';

type Ctx = { action: PaymentsAction | 'webhook'; principal: Principal | null; request: Request };

export interface MemoryRateLimiterOptions {
  /** Window length. Default 60 seconds. */
  windowMs?: number;
  /** Requests allowed per key per window. Default 60. */
  max?: number;
  /**
   * What to count against. Default: the principal id, else the client IP from
   * `x-forwarded-for` (only trustworthy behind a proxy you control), else one shared bucket.
   */
  key?: (ctx: Ctx) => string;
  /** Limit webhooks too. Default false: gateways burst legitimately and are signature-checked. */
  includeWebhooks?: boolean;
  /** Most keys tracked at once; oldest are evicted. Default 10,000. */
  maxKeys?: number;
}

/**
 * Sliding-window limiter kept in this process's memory. Correct for one server. With several
 * servers each keeps its own counts; use a shared store (Redis etc.) behind the same
 * `(ctx) => boolean` signature for a global limit.
 */
export function createMemoryRateLimiter(options: MemoryRateLimiterOptions = {}) {
  const windowMs = options.windowMs ?? 60_000;
  const max = options.max ?? 60;
  const maxKeys = options.maxKeys ?? 10_000;
  const key =
    options.key ??
    ((ctx: Ctx) =>
      ctx.principal?.id ?? ctx.request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'anonymous');
  const hits = new Map<string, number[]>();

  return (ctx: Ctx): boolean => {
    if (ctx.action === 'webhook' && !options.includeWebhooks) return true;
    const now = Date.now();
    const k = `${ctx.action}:${key(ctx)}`;
    const recent = (hits.get(k) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      hits.set(k, recent);
      return false;
    }
    recent.push(now);
    hits.delete(k); // re-insert so Map order tracks recency
    hits.set(k, recent);
    if (hits.size > maxKeys) hits.delete(hits.keys().next().value!);
    return true;
  };
}

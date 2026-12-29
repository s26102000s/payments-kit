const SECRET_KEY = /secret|password|passwd|token|api[-_]?key|authorization|signature|cookie|client_?secret/i;
const SECRET_VALUE = [
  /\b(sk|rk)_(live|test)_[A-Za-z0-9]+/g, // Stripe secret / restricted keys
  /\bwhsec_[A-Za-z0-9]+/g, // Stripe webhook secrets
  /\bpi_[A-Za-z0-9]+_secret_[A-Za-z0-9]+/g, // Stripe client secrets
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\bBasic\s+[A-Za-z0-9+/=]+/gi,
];

export const REDACTED = '[REDACTED]';

/** Mask secrets inside a string. */
export function redactString(value: string): string {
  return SECRET_VALUE.reduce((s, pattern) => s.replace(pattern, REDACTED), value);
}

/**
 * Deep copy of `value` with secrets masked: values under secret-looking keys, and
 * known secret formats anywhere in strings. Use it before anything reaches a log.
 */
export function redact<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === 'string') return redactString(value) as T;
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value as object)) return '[Circular]' as T;
  seen.add(value as object);
  if (value instanceof Date) return value;
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message) } as T;
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, seen)) as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY.test(k) && v !== null && v !== undefined && v !== '' ? REDACTED : redact(v, seen);
  }
  return out as T;
}

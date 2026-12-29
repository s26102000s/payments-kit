import type { PaymentRecord, PaymentStatus } from './types.js';

export interface StaleQuery {
  statuses: PaymentStatus[];
  updatedBefore: Date;
  createdAfter: Date;
  limit: number;
}

/** Fields a store may change on update. `id` and `version` are managed by the store. */
export type PaymentPatch = Partial<Omit<PaymentRecord, 'id' | 'version'>>;

/**
 * Persistence contract. Implement it for any database (SQL, Mongo, DynamoDB, Redis...)
 * and prove it with `runStoreConformance` from `@payments-kit/core/testing`.
 *
 * Every method below that says "atomic" must be safe under concurrent callers, including
 * callers on different servers. Rely on a database constraint or a conditional write,
 * never on read-then-write in application code.
 */
export interface PaymentStore {
  /**
   * Atomic. Store the record unless one with the same (providerId, idempotencyKey) exists.
   * Returns the stored record: the new one, or the pre-existing one on a duplicate key.
   */
  insert(record: PaymentRecord): Promise<PaymentRecord>;

  get(id: string): Promise<PaymentRecord | null>;
  findByProviderPaymentId(providerId: string, providerPaymentId: string): Promise<PaymentRecord | null>;
  findByIdempotencyKey(providerId: string, key: string): Promise<PaymentRecord | null>;

  /**
   * Atomic compare-and-set. Applies `patch` and increments `version`.
   * If `expectedVersion` is given and does not match the stored version, changes nothing and returns null.
   * Throws if the payment does not exist.
   */
  update(id: string, patch: PaymentPatch, expectedVersion?: number): Promise<PaymentRecord | null>;

  /**
   * Payments for the reconciliation job: status in `statuses`, last updated before `updatedBefore`,
   * created after `createdAfter`, oldest `updatedAt` first, at most `limit` rows.
   */
  listStale(query: StaleQuery): Promise<PaymentRecord[]>;

  /**
   * Atomic. Record that an event was seen.
   * Returns true the first time, false for duplicates (also under concurrent calls).
   */
  markEventProcessed(providerId: string, eventId: string): Promise<boolean>;

  /** Undo markEventProcessed so a failed event can be redelivered. */
  unmarkEventProcessed(providerId: string, eventId: string): Promise<void>;
}

/** In-memory store for tests and demos. Single process only; data is lost on restart. */
export function createMemoryStore(): PaymentStore {
  const records = new Map<string, PaymentRecord>();
  const events = new Set<string>();
  const copy = (r: PaymentRecord): PaymentRecord => ({ ...r });

  const byIdempotency = (providerId: string, key: string) => {
    for (const r of records.values()) {
      if (r.providerId === providerId && r.idempotencyKey === key) return r;
    }
    return null;
  };

  return {
    async insert(record) {
      const existing = byIdempotency(record.providerId, record.idempotencyKey);
      if (existing) return copy(existing);
      records.set(record.id, copy(record));
      return copy(record);
    },
    async get(id) {
      const r = records.get(id);
      return r ? copy(r) : null;
    },
    async findByProviderPaymentId(providerId, providerPaymentId) {
      for (const r of records.values()) {
        if (r.providerId === providerId && r.providerPaymentId === providerPaymentId) return copy(r);
      }
      return null;
    },
    async findByIdempotencyKey(providerId, key) {
      const r = byIdempotency(providerId, key);
      return r ? copy(r) : null;
    },
    async update(id, patch, expectedVersion) {
      const current = records.get(id);
      if (!current) throw new Error(`Payment ${id} not found`);
      if (expectedVersion !== undefined && current.version !== expectedVersion) return null;
      const next = { ...current, ...patch, version: current.version + 1 } as PaymentRecord;
      records.set(id, next);
      return copy(next);
    },
    async listStale({ statuses, updatedBefore, createdAfter, limit }) {
      return [...records.values()]
        .filter(
          (r) =>
            statuses.includes(r.status) &&
            r.updatedAt.getTime() < updatedBefore.getTime() &&
            r.createdAt.getTime() > createdAfter.getTime(),
        )
        .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
        .slice(0, limit)
        .map(copy);
    },
    async markEventProcessed(providerId, eventId) {
      const key = `${providerId}:${eventId}`;
      if (events.has(key)) return false;
      events.add(key);
      return true;
    },
    async unmarkEventProcessed(providerId, eventId) {
      events.delete(`${providerId}:${eventId}`);
    },
  };
}

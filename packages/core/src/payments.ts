import { PaymentError } from './errors.js';
import type { PaymentProvider } from './provider.js';
import { canTransition } from './status.js';
import { createMemoryStore, type PaymentPatch, type PaymentStore } from './store.js';
import type {
  CreatePaymentInput,
  PaymentEvent,
  PaymentMethodInfo,
  PaymentRecord,
  PaymentStatus,
  WebhookRequest,
} from './types.js';

export type EnabledResolver = (providerId: string, context?: unknown) => boolean | Promise<boolean>;

export interface PaymentsOptions {
  providers: PaymentProvider[];
  /**
   * Which providers may create new payments.
   * - omitted: all registered providers
   * - string[]: a fixed allow-list
   * - function: evaluated per request (feature flags, country, tenant, database)
   * Disabling a provider never blocks webhooks, so in-flight payments still settle.
   */
  enabled?: string[] | EnabledResolver;
  store?: PaymentStore;
  /** Called after a webhook event changed a payment. Throw to make the gateway retry. */
  onEvent?: (event: PaymentEvent, payment: PaymentRecord) => void | Promise<void>;
}

export type WebhookResult =
  | { handled: true; payment: PaymentRecord }
  | { handled: false; reason: 'ignored' | 'duplicate' };

export interface Payments {
  listMethods(context?: unknown): Promise<PaymentMethodInfo[]>;
  createPayment(providerId: string, input: CreatePaymentInput, context?: unknown): Promise<PaymentRecord>;
  getPayment(id: string): Promise<PaymentRecord | null>;
  capture(id: string, options?: { amount?: number; idempotencyKey?: string }): Promise<PaymentRecord>;
  cancel(id: string, options?: { idempotencyKey?: string }): Promise<PaymentRecord>;
  refund(
    id: string,
    options?: { amount?: number; reason?: string; idempotencyKey?: string },
  ): Promise<PaymentRecord>;
  /**
   * Ask the gateway for the payment's current state and apply it. Use it from a scheduled job
   * to repair payments whose webhooks were missed. Requires `provider.retrieve`.
   */
  sync(id: string): Promise<PaymentRecord>;
  /**
   * One reconciliation pass: sync payments stuck in a non-final status. Safe to run on several
   * servers at once (updates are compare-and-set), but one runner is enough.
   */
  reconcile(options?: ReconcileOptions): Promise<ReconcileResult>;
  handleWebhook(providerId: string, request: WebhookRequest): Promise<WebhookResult>;
  /** Runtime toggles; only effective when `enabled` is omitted or an array. */
  enable(providerId: string): void;
  disable(providerId: string): void;
  isEnabled(providerId: string, context?: unknown): Promise<boolean>;
  getProvider(providerId: string): PaymentProvider;
}

export interface ReconcileOptions {
  /** Only payments not updated for this long. Default 15 minutes. */
  olderThanMs?: number;
  /** Give up on payments older than this (abandoned checkouts). Default 7 days. */
  maxAgeMs?: number;
  /** Default: pending, requires_action, processing. Add "authorized" if you capture manually. */
  statuses?: PaymentStatus[];
  /** Payments per pass. Default 100. */
  limit?: number;
}

export interface ReconcileResult {
  checked: number;
  changed: number;
  /** Payments whose provider cannot be asked (no `retrieve`). */
  skipped: number;
  failed: { id: string; error: unknown }[];
}

const MAX_UPDATE_ATTEMPTS = 5;

/** An idempotency key must never hand one owner's payment to another owner. */
function sameOwnerOrThrow(existing: PaymentRecord, owner: string | undefined): PaymentRecord {
  if (existing.owner !== undefined && existing.owner !== owner) {
    throw new PaymentError('invalid_request', 'Idempotency key was already used');
  }
  return existing;
}

function assertAmount(value: unknown, label: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new PaymentError('invalid_request', `${label} must be a positive integer in minor units`);
  }
}

function validateCreateInput(input: CreatePaymentInput): void {
  assertAmount(input?.amount, 'amount');
  if (typeof input.currency !== 'string' || !/^[A-Za-z]{3}$/.test(input.currency)) {
    throw new PaymentError('invalid_request', 'currency must be a 3-letter ISO 4217 code');
  }
}

export function createPayments(options: PaymentsOptions): Payments {
  const providers = new Map<string, PaymentProvider>();
  for (const provider of options.providers) {
    if (!provider.id) throw new Error('Every payment provider needs an id');
    if (providers.has(provider.id)) throw new Error(`Duplicate payment provider id "${provider.id}"`);
    providers.set(provider.id, provider);
  }

  const store = options.store ?? createMemoryStore();

  let allowList: Set<string> | null = null;
  let resolver: EnabledResolver | null = null;
  if (typeof options.enabled === 'function') {
    resolver = options.enabled;
  } else {
    const ids = options.enabled ?? [...providers.keys()];
    for (const id of ids) {
      if (!providers.has(id)) throw new Error(`"enabled" references unknown provider "${id}"`);
    }
    allowList = new Set(ids);
  }

  const getProvider = (id: string): PaymentProvider => {
    const provider = providers.get(id);
    if (!provider) throw new PaymentError('provider_not_found', `Unknown payment provider "${id}"`);
    return provider;
  };

  const isEnabled = async (id: string, context?: unknown): Promise<boolean> => {
    if (!providers.has(id)) return false;
    if (resolver) return Boolean(await resolver(id, context));
    return allowList?.has(id) ?? false;
  };

  const requirePayment = async (id: string): Promise<PaymentRecord> => {
    const record = await store.get(id);
    if (!record) throw new PaymentError('payment_not_found', `Payment "${id}" not found`);
    return record;
  };

  /**
   * Read-modify-write that survives concurrent writers: compute the patch from a fresh read,
   * apply it only if nobody changed the record meanwhile, otherwise re-read and recompute.
   */
  const mutate = async (id: string, compute: (current: PaymentRecord) => PaymentPatch): Promise<PaymentRecord> => {
    for (let attempt = 0; attempt < MAX_UPDATE_ATTEMPTS; attempt++) {
      const current = await requirePayment(id);
      const updated = await store.update(id, compute(current), current.version);
      if (updated) return updated;
    }
    throw new PaymentError('invalid_state', 'Payment was modified concurrently; retry', { retryable: true });
  };

  const moveTo = (current: PaymentRecord, status: PaymentStatus): PaymentStatus =>
    canTransition(current.status, status) ? status : current.status;

  const api: Payments = {
    getProvider,
    isEnabled,

    enable(id) {
      getProvider(id);
      if (!allowList) throw new Error('enable() is unavailable when "enabled" is a function');
      allowList.add(id);
    },

    disable(id) {
      getProvider(id);
      if (!allowList) throw new Error('disable() is unavailable when "enabled" is a function');
      allowList.delete(id);
    },

    async listMethods(context) {
      const methods: PaymentMethodInfo[] = [];
      for (const provider of providers.values()) {
        if (!(await isEnabled(provider.id, context))) continue;
        methods.push({
          id: provider.id,
          displayName: provider.displayName ?? provider.id,
          capabilities: provider.capabilities,
          config: provider.publicConfig?.() ?? {},
        });
      }
      return methods;
    },

    async createPayment(providerId, input, context) {
      const provider = getProvider(providerId);
      if (!(await isEnabled(providerId, context))) {
        throw new PaymentError('provider_disabled', `Payment provider "${providerId}" is not enabled`);
      }
      validateCreateInput(input);

      const idempotencyKey = input.idempotencyKey ?? crypto.randomUUID();
      const existing = await store.findByIdempotencyKey(providerId, idempotencyKey);
      if (existing) return sameOwnerOrThrow(existing, input.owner);

      const paymentId = crypto.randomUUID();
      const currency = input.currency.toUpperCase();
      const result = await provider.createPayment({ ...input, currency, idempotencyKey, paymentId });

      const now = new Date();
      const record: PaymentRecord = {
        id: paymentId,
        providerId,
        providerPaymentId: result.providerPaymentId,
        status: result.status,
        amount: input.amount,
        currency,
        refundedAmount: 0,
        idempotencyKey,
        clientAction: result.clientAction,
        version: 0,
        createdAt: now,
        updatedAt: now,
        ...(input.orderId !== undefined && { orderId: input.orderId }),
        ...(input.metadata !== undefined && { metadata: input.metadata }),
        ...(input.owner !== undefined && { owner: input.owner }),
      };
      // Under a concurrent duplicate request the store returns the winner's record.
      return sameOwnerOrThrow(await store.insert(record), input.owner);
    },

    getPayment: (id) => store.get(id),

    async capture(id, opts = {}) {
      const record = await requirePayment(id);
      const provider = getProvider(record.providerId);
      if (!provider.capabilities.capture || !provider.capture) {
        throw new PaymentError('unsupported_operation', `"${record.providerId}" does not support capture`);
      }
      if (record.status !== 'authorized') {
        throw new PaymentError('invalid_state', `Cannot capture a payment in status "${record.status}"`);
      }
      if (opts.amount !== undefined) {
        assertAmount(opts.amount, 'amount');
        if (opts.amount > record.amount) {
          throw new PaymentError('invalid_request', 'capture amount exceeds authorized amount');
        }
      }
      const result = await provider.capture(record.providerPaymentId, {
        ...(opts.amount !== undefined && { amount: opts.amount }),
        idempotencyKey: opts.idempotencyKey ?? `${record.id}:capture`,
      });
      return mutate(id, (c) => ({ status: moveTo(c, result.status), updatedAt: new Date() }));
    },

    async cancel(id, opts = {}) {
      const record = await requirePayment(id);
      const provider = getProvider(record.providerId);
      if (!provider.capabilities.cancel || !provider.cancel) {
        throw new PaymentError('unsupported_operation', `"${record.providerId}" does not support cancel`);
      }
      if (!canTransition(record.status, 'canceled') || record.status === 'canceled') {
        throw new PaymentError('invalid_state', `Cannot cancel a payment in status "${record.status}"`);
      }
      const result = await provider.cancel(record.providerPaymentId, {
        idempotencyKey: opts.idempotencyKey ?? `${record.id}:cancel`,
      });
      return mutate(id, (c) => ({ status: moveTo(c, result.status), updatedAt: new Date() }));
    },

    async refund(id, opts = {}) {
      const record = await requirePayment(id);
      const provider = getProvider(record.providerId);
      if (!provider.capabilities.refund || !provider.refund) {
        throw new PaymentError('unsupported_operation', `"${record.providerId}" does not support refund`);
      }
      if (record.status !== 'captured' && record.status !== 'partially_refunded') {
        throw new PaymentError('invalid_state', `Cannot refund a payment in status "${record.status}"`);
      }
      const remaining = record.amount - record.refundedAmount;
      if (opts.amount !== undefined) {
        assertAmount(opts.amount, 'amount');
        if (!provider.capabilities.partialRefund && opts.amount !== remaining) {
          throw new PaymentError('unsupported_operation', `"${record.providerId}" only supports full refunds`);
        }
        if (opts.amount > remaining) {
          throw new PaymentError('invalid_request', 'refund amount exceeds refundable balance');
        }
      }
      const refunded = opts.amount ?? remaining;
      const result = await provider.refund(record.providerPaymentId, {
        ...(opts.amount !== undefined && { amount: opts.amount }),
        ...(opts.reason !== undefined && { reason: opts.reason }),
        // Random by default: a fixed key would block a second, legitimate partial refund.
        idempotencyKey: opts.idempotencyKey ?? crypto.randomUUID(),
      });
      return mutate(id, (c) => {
        const refundedAmount = Math.min(
          c.amount,
          result.refundedAmount !== undefined
            ? Math.max(c.refundedAmount, result.refundedAmount)
            : c.refundedAmount + refunded,
        );
        // Adapters cannot always tell a final refund from a partial one, so the core decides.
        const status = refundedAmount >= c.amount ? 'refunded' : moveTo(c, result.status);
        return { status, refundedAmount, updatedAt: new Date() };
      });
    },

    async sync(id) {
      const record = await requirePayment(id);
      const provider = getProvider(record.providerId);
      if (!provider.retrieve) {
        throw new PaymentError('unsupported_operation', `"${record.providerId}" does not support sync`);
      }
      const remote = await provider.retrieve(record.providerPaymentId);
      return mutate(id, (c) => {
        const patch: PaymentPatch = { updatedAt: new Date(), status: moveTo(c, remote.status) };
        if (remote.refundedAmount !== undefined && remote.refundedAmount > c.refundedAmount) {
          patch.refundedAmount = Math.min(remote.refundedAmount, c.amount);
        }
        return patch;
      });
    },

    async reconcile(opts = {}) {
      const now = Date.now();
      const stale = await store.listStale({
        statuses: opts.statuses ?? ['pending', 'requires_action', 'processing'],
        updatedBefore: new Date(now - (opts.olderThanMs ?? 15 * 60_000)),
        createdAfter: new Date(now - (opts.maxAgeMs ?? 7 * 24 * 60 * 60_000)),
        limit: opts.limit ?? 100,
      });
      const result: ReconcileResult = { checked: 0, changed: 0, skipped: 0, failed: [] };
      for (const record of stale) {
        if (!providers.get(record.providerId)?.retrieve) {
          result.skipped++;
          continue;
        }
        result.checked++;
        try {
          // sync() always bumps updatedAt, so an unchanged payment drops out of the next pass.
          const updated = await api.sync(record.id);
          if (updated.status !== record.status || updated.refundedAmount !== record.refundedAmount) result.changed++;
        } catch (error) {
          result.failed.push({ id: record.id, error });
        }
      }
      return result;
    },

    async handleWebhook(providerId, request) {
      // Not gated by `enabled`: payments started before a provider was disabled must still settle.
      const provider = getProvider(providerId);
      const event = await provider.verifyWebhook(request);
      if (!event) return { handled: false, reason: 'ignored' };

      const first = await store.markEventProcessed(providerId, event.id);
      if (!first) return { handled: false, reason: 'duplicate' };

      try {
        const record = await store.findByProviderPaymentId(providerId, event.providerPaymentId);
        if (!record) {
          // May arrive before createPayment finished saving. Retryable so the gateway redelivers.
          throw new PaymentError('payment_not_found', 'Webhook references an unknown payment', {
            retryable: true,
            providerId,
          });
        }
        const updated = await mutate(record.id, (c) => {
          const patch: PaymentPatch = { updatedAt: new Date(), status: moveTo(c, event.status) };
          if (event.refundedAmount !== undefined && event.refundedAmount > c.refundedAmount) {
            patch.refundedAmount = Math.min(event.refundedAmount, c.amount);
          }
          return patch;
        });
        await options.onEvent?.(event, updated);
        return { handled: true, payment: updated };
      } catch (error) {
        await store.unmarkEventProcessed(providerId, event.id);
        throw error;
      }
    },
  };
  return api;
}

export interface ReconcilerOptions extends ReconcileOptions {
  /** Time between passes. Default 5 minutes. */
  intervalMs?: number;
  onResult?: (result: ReconcileResult) => void;
  onError?: (error: unknown) => void;
}

/**
 * Run `reconcile()` on a timer. Passes never overlap. Returns a function that stops it.
 * On serverless platforms, call `payments.reconcile()` from a scheduled job instead.
 */
export function startReconciler(payments: Payments, options: ReconcilerOptions = {}): () => void {
  const { intervalMs = 5 * 60_000, onResult, onError, ...reconcileOptions } = options;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      onResult?.(await payments.reconcile(reconcileOptions));
    } catch (error) {
      onError?.(error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  (timer as { unref?: () => void }).unref?.(); // never keeps a Node process alive on its own
  return () => clearInterval(timer);
}

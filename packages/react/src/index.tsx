import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  CreateIntentInput,
  Payment,
  PaymentMethod,
  PaymentsClient,
} from '@payments-kit/client';

const PaymentsContext = createContext<PaymentsClient | null>(null);

export function PaymentsProvider({ client, children }: { client: PaymentsClient; children: ReactNode }) {
  return <PaymentsContext.Provider value={client}>{children}</PaymentsContext.Provider>;
}

export function usePaymentsClient(): PaymentsClient {
  const client = useContext(PaymentsContext);
  if (!client) throw new Error('usePaymentsClient must be used inside <PaymentsProvider>');
  return client;
}

/** Enabled payment methods, as decided by your server. */
export function usePaymentMethods() {
  const client = usePaymentsClient();
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const load = useCallback(async (signal?: { cancelled: boolean }) => {
    setLoading(true);
    setError(null);
    try {
      const result = await client.listMethods();
      if (!signal?.cancelled) setMethods(result);
    } catch (e) {
      if (!signal?.cancelled) setError(e as Error);
    } finally {
      if (!signal?.cancelled) setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    const signal = { cancelled: false };
    void load(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [load]);

  return { methods, loading, error, reload: () => load() };
}

/**
 * Creates a payment on your server. Reuses one idempotency key per attempt, so a
 * double-click or retry does not create two payments. Call `reset()` to start a new attempt.
 */
export function useCreatePayment() {
  const client = usePaymentsClient();
  const [payment, setPayment] = useState<Payment | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const attemptKey = useRef<string>(crypto.randomUUID());

  const create = useCallback(
    async (input: CreateIntentInput) => {
      setLoading(true);
      setError(null);
      try {
        const result = await client.createIntent(input, { idempotencyKey: attemptKey.current });
        setPayment(result);
        return result;
      } catch (e) {
        setError(e as Error);
        throw e;
      } finally {
        setLoading(false);
      }
    },
    [client],
  );

  const reset = useCallback(() => {
    attemptKey.current = crypto.randomUUID();
    setPayment(null);
    setError(null);
  }, []);

  return { create, payment, loading, error, reset };
}

export type { CreateIntentInput, Payment, PaymentMethod, PaymentsClient } from '@payments-kit/client';

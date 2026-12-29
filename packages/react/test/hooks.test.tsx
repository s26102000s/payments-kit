// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createPaymentsClient, type Payment, type PaymentMethod, type PaymentsClient } from '@payments-kit/client';
import { PaymentsProvider, useCreatePayment, usePaymentMethods, usePaymentsClient } from '@payments-kit/react';

afterEach(cleanup);

const method = (id: string): PaymentMethod => ({
  id,
  displayName: id,
  capabilities: { capture: true, cancel: true, refund: true, partialRefund: true },
  config: {},
});

const payment = (id: string, status: Payment['status']): Payment => ({
  id,
  providerId: 'mock',
  status,
  amount: 1000,
  currency: 'USD',
  clientAction: { type: 'none' },
});

/** A client whose calls are recorded and whose answers each test controls. */
function fakeClient(overrides: Partial<PaymentsClient> = {}) {
  const keys: Array<string | undefined> = [];
  const client: PaymentsClient = {
    listMethods: vi.fn(async () => [method('mock')]),
    createIntent: vi.fn(async (_input, options) => {
      keys.push(options?.idempotencyKey);
      return payment(`pay_${keys.length}`, 'pending');
    }),
    getPayment: vi.fn(async (id) => payment(id, 'captured')),
    waitForSettled: vi.fn(async (id) => payment(id, 'captured')),
    ...overrides,
  };
  return { client, keys };
}

const wrap = (client: PaymentsClient) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <PaymentsProvider client={client}>{children}</PaymentsProvider>;
  };

describe('usePaymentsClient', () => {
  it('returns the client from the provider', () => {
    const { client } = fakeClient();
    const { result } = renderHook(() => usePaymentsClient(), { wrapper: wrap(client) });
    expect(result.current).toBe(client);
  });

  it('throws a clear error outside a provider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {}); // React logs the thrown error
    expect(() => renderHook(() => usePaymentsClient())).toThrow('inside <PaymentsProvider>');
    spy.mockRestore();
  });
});

describe('usePaymentMethods', () => {
  it('starts loading, then exposes the methods', async () => {
    const { client } = fakeClient();
    const { result } = renderHook(() => usePaymentMethods(), { wrapper: wrap(client) });
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.methods.map((m) => m.id)).toEqual(['mock']);
    expect(result.current.error).toBeNull();
  });

  it('exposes the error, and reload recovers from it', async () => {
    const listMethods = vi
      .fn<PaymentsClient['listMethods']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue([method('stripe')]);
    const { client } = fakeClient({ listMethods });
    const { result } = renderHook(() => usePaymentMethods(), { wrapper: wrap(client) });

    await waitFor(() => expect(result.current.error?.message).toBe('offline'));
    expect(result.current.methods).toEqual([]);

    await act(async () => {
      await result.current.reload();
    });
    expect(result.current.error).toBeNull();
    expect(result.current.methods.map((m) => m.id)).toEqual(['stripe']);
  });

  it('does not update state after unmount', async () => {
    let resolve!: (m: PaymentMethod[]) => void;
    const listMethods = vi.fn(() => new Promise<PaymentMethod[]>((r) => (resolve = r)));
    const { client } = fakeClient({ listMethods });
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result, unmount } = renderHook(() => usePaymentMethods(), { wrapper: wrap(client) });
    unmount();
    await act(async () => resolve([method('late')]));
    expect(result.current.methods).toEqual([]);
    expect(errorLog).not.toHaveBeenCalled();
    errorLog.mockRestore();
  });
});

describe('useCreatePayment', () => {
  it('creates a payment and exposes it', async () => {
    const { client } = fakeClient();
    const { result } = renderHook(() => useCreatePayment(), { wrapper: wrap(client) });
    expect(result.current.payment).toBeNull();

    await act(async () => {
      await result.current.create({ providerId: 'mock', orderId: 'o1' });
    });

    expect(client.createIntent).toHaveBeenCalledWith(
      { providerId: 'mock', orderId: 'o1' },
      { idempotencyKey: expect.any(String) },
    );
    expect(result.current.payment?.id).toBe('pay_1');
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('reuses the idempotency key for a double click or retry within one attempt', async () => {
    const { client, keys } = fakeClient();
    const { result } = renderHook(() => useCreatePayment(), { wrapper: wrap(client) });

    await act(async () => {
      await Promise.all([result.current.create({ providerId: 'mock' }), result.current.create({ providerId: 'mock' })]);
    });
    await act(async () => {
      await result.current.create({ providerId: 'mock' });
    });

    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
  });

  it('keeps the same key after a failed request, so a retry cannot double-charge', async () => {
    const createIntent = vi
      .fn<PaymentsClient['createIntent']>()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue(payment('pay_1', 'pending'));
    const { client } = fakeClient({ createIntent });
    const { result } = renderHook(() => useCreatePayment(), { wrapper: wrap(client) });

    await act(async () => {
      await expect(result.current.create({ providerId: 'mock' })).rejects.toThrow('timeout');
    });
    expect(result.current.error?.message).toBe('timeout');
    expect(result.current.loading).toBe(false);

    await act(async () => {
      await result.current.create({ providerId: 'mock' });
    });
    expect(result.current.error).toBeNull();

    const [first, second] = createIntent.mock.calls.map((c) => c[1]?.idempotencyKey);
    expect(first).toBeTruthy();
    expect(second).toBe(first);
  });

  it('reset() starts a new attempt with a new key and clears state', async () => {
    const { client, keys } = fakeClient();
    const { result } = renderHook(() => useCreatePayment(), { wrapper: wrap(client) });

    await act(async () => {
      await result.current.create({ providerId: 'mock' });
    });
    act(() => result.current.reset());
    expect(result.current.payment).toBeNull();
    expect(result.current.error).toBeNull();

    await act(async () => {
      await result.current.create({ providerId: 'mock' });
    });

    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('failed, retried, captured: the failed payment is reset, the retry gets a new key and settles', async () => {
    const { client, keys } = fakeClient({
      waitForSettled: vi
        .fn<PaymentsClient['waitForSettled']>()
        .mockImplementation(async (id) => payment(id, id === 'pay_1' ? 'failed' : 'captured')),
    });
    const { result } = renderHook(() => ({ create: useCreatePayment(), client: usePaymentsClient() }), {
      wrapper: wrap(client),
    });

    // Attempt 1 ends as failed.
    let first!: Payment;
    await act(async () => {
      first = await result.current.create.create({ providerId: 'mock' });
    });
    const settled1 = await result.current.client.waitForSettled(first.id);
    expect(settled1.status).toBe('failed');

    // The app resets after a failure, as the README shows.
    act(() => result.current.create.reset());

    // Attempt 2 is a new payment and ends as captured.
    let second!: Payment;
    await act(async () => {
      second = await result.current.create.create({ providerId: 'mock' });
    });
    const settled2 = await result.current.client.waitForSettled(second.id);

    expect(settled2.status).toBe('captured');
    expect(second.id).not.toBe(first.id);
    expect(keys[1]).not.toBe(keys[0]);
  });
});

describe('with the real client', () => {
  it('sends the idempotency key as a header and a fresh one after reset()', async () => {
    const seen: Array<string | null> = [];
    const fetchFake: typeof fetch = async (_url, init) => {
      seen.push(new Headers(init?.headers).get('idempotency-key'));
      return new Response(JSON.stringify({ payment: payment(`pay_${seen.length}`, 'pending') }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    };
    const client = createPaymentsClient({ baseUrl: 'https://example.test/payments', fetch: fetchFake });
    const { result } = renderHook(() => useCreatePayment(), { wrapper: wrap(client) });

    await act(async () => {
      await result.current.create({ providerId: 'mock' });
    });
    act(() => result.current.reset());
    await act(async () => {
      await result.current.create({ providerId: 'mock' });
    });

    expect(seen[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[1]).not.toBe(seen[0]);
  });
});

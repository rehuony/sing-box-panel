import type { ReactNode } from 'react';

import { describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';

import { deferred } from '@/tests/deferred';
import { useHeldQueryError } from '@/hooks/use-held-query-error';

describe('holding a failed read while it reads again', () => {
  it('keeps the error while the read is out, for the same key only', async () => {
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={cache}>{children}</QueryClientProvider>
    );
    const failure = new Error('unreachable');
    let answer: () => Promise<string> = () => Promise.reject(failure);
    const { result, rerender } = renderHook(({ id }) => {
      const query = useQuery({ queryKey: ['reading', id], queryFn: () => answer() });
      return { error: useHeldQueryError(query, id), query };
    }, { initialProps: { id: 'first' }, wrapper });
    await waitFor(() => expect(result.current.error).toBe(failure));

    // Reading again returns the query to pending; the error stays until data arrives.
    const retry = deferred<string>();
    answer = () => retry.promise;
    act(() => void result.current.query.refetch());
    await waitFor(() => expect(result.current.query.isPending).toBe(true));
    expect(result.current.error).toBe(failure);
    await act(async () => retry.resolve('read'));
    await waitFor(() => expect(result.current.query.data).toBe('read'));
    expect(result.current.error).toBeNull();

    // Another key reads without the failure of the one before it.
    answer = () => Promise.reject(failure);
    rerender({ id: 'second' });
    await waitFor(() => expect(result.current.error).toBe(failure));
    answer = () => new Promise(() => {});
    rerender({ id: 'third' });
    expect(result.current.query.isPending).toBe(true);
    expect(result.current.error).toBeNull();
  });
});

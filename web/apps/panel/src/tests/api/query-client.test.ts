import { describe, expect, it, vi } from 'vitest';

import type { ApiClient } from '@/api/api-client';

import { queries } from '@/api/queries';
import { deferred } from '@/tests/deferred';
import { createMockApiClient } from '@/tests/api/mock-api-client';
import { createQueryClient, resetQuerySession, withQueryInvalidation } from '@/api/query-client';

describe('session query cache', () => {
  it('deduplicates navigation reads and keeps resource invalidation local', async () => {
    const cache = createQueryClient();
    const raw = createMockApiClient();
    const client = withQueryInvalidation(raw, cache);
    try {
      await Promise.all([
        cache.fetchQuery(queries.sources(client)), cache.fetchQuery(queries.sources(client)),
        cache.fetchQuery(queries.fleetNodes(client)),
      ]);
      expect(raw.listSubscriptionSources).toHaveBeenCalledOnce();
      await client.refreshSubscriptionSource('one');
      await Promise.all([cache.fetchQuery(queries.sources(client)), cache.fetchQuery(queries.fleetNodes(client))]);
      expect(raw.listSubscriptionSources).toHaveBeenCalledTimes(2);
      expect(raw.listFleetNodes).toHaveBeenCalledOnce();
    } finally {
      cache.clear();
    }
  });

  it('invalidates cached client files as soon as Network routing is saved', async () => {
    const cache = createQueryClient();
    const client = withQueryInvalidation(createMockApiClient(), cache);
    cache.setQueryData(['preview', 'sing-box'], {});
    cache.setQueryData(['preview', 'loon'], {});
    await client.saveRouting({ groups: [], tables: [] }, 'version');
    expect(cache.getQueryState(['preview', 'sing-box'])?.isInvalidated).toBe(true);
    expect(cache.getQueryState(['preview', 'loon'])?.isInvalidated).toBe(true);
    cache.clear();
  });

  it('keeps pending IP lookups and errors across draft exit batches', async () => {
    const cache = createQueryClient();
    const client = createMockApiClient();
    const ids = Array.from({ length: 129 }, (_, i) => `exit_${i}`);
    client.getNetworkPlaces.mockImplementation(async (_signal, exits = []) => ({
      geo: exits.length === 128 ? { pending: true } : { last_error: 'IP.SB unavailable' },
      nodes: exits.map(node_id => ({ node_id })),
      users: [],
    }));
    const result = await cache.fetchQuery(queries.networkExitPlaces(client, ids));
    expect(result.nodes.map(node => node.node_id)).toEqual(ids);
    expect(result.geo).toEqual({ pending: true, last_error: 'IP.SB unavailable' });
    cache.clear();
  });

  it('cancels old reads before a write and invalidates even an ambiguous failure', async () => {
    const cache = createQueryClient();
    const raw = createMockApiClient();
    const client = withQueryInvalidation(raw, cache);
    let captured: AbortSignal | undefined;
    raw.listSubscriptionNodes.mockImplementationOnce(signal => {
      captured = signal;
      return new Promise(() => {});
    });
    raw.refreshSubscriptionSource.mockRejectedValueOnce(new TypeError('connection closed'));
    const read = cache.fetchQuery(queries.nodes(client)).catch(() => undefined);
    await vi.waitFor(() => expect(captured).toBeDefined());
    await expect(client.refreshSubscriptionSource('one')).rejects.toThrow('connection closed');
    await read;
    expect(captured?.aborted).toBe(true);
    await cache.fetchQuery(queries.nodes(client));
    expect(raw.listSubscriptionNodes).toHaveBeenCalledTimes(2);
    cache.clear();
  });

  it('clears all retained data on a session change', async () => {
    const cache = createQueryClient();
    const raw = createMockApiClient();
    const client = withQueryInvalidation(raw, cache);
    await cache.fetchQuery(queries.fleetNodes(client));
    await client.logout();
    expect(cache.getQueryCache().getAll()).toHaveLength(0);
    cache.clear();
  });
  it('rejects a write response from an expired session before it can restore old data', async () => {
    const pending = deferred<Awaited<ReturnType<ApiClient['savePanelSettings']>>>();
    const raw = createMockApiClient({ savePanelSettings: vi.fn(() => pending.promise) });
    const cache = createQueryClient();
    const client = withQueryInvalidation(raw, cache);
    const saved = client.savePanelSettings({} as Parameters<ApiClient['savePanelSettings']>[0]);
    const rejection = expect(saved).rejects.toMatchObject({ name: 'AbortError' });
    await Promise.resolve();
    resetQuerySession(cache);
    pending.resolve({ settings: await raw.getPanelSettings(), reauthentication_required: false });
    await rejection;
    expect(cache.getQueryCache().getAll()).toEqual([]);
  });
});

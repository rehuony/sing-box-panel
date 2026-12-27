import type { QueryClient } from '@tanstack/react-query';

import { describe, expect, it, vi } from 'vitest';
import { useQueryClient } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import type { FleetNode, FleetStatus } from '@/api/api-client';

import '@/i18n';
import { NodeWorkspace } from '@/components/node-workspace';
import { ApiClientProvider } from '@/api/api-client-context';
import { useCurrentNode } from '@/stores/current-node.store';
import { createMockApiClient, testFleetStatus, testMetrics, testNode } from '@/tests/api/mock-api-client';

describe('node workspace', () => {
  it('offers the way back to the fleet only after confirming the node is missing', async () => {
    const client = createMockApiClient();
    client.getFleetStatus.mockRejectedValueOnce(new Error('unreachable')).mockResolvedValue({ items: [] });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(
        <ApiClientProvider client={client}>
          <MemoryRouter initialEntries={[`/nodes/${testNode.id}`]}>
            <Routes><Route element={<NodeWorkspace />} path='/nodes/:nodeId' /></Routes>
          </MemoryRouter>
        </ApiClientProvider>,
      );
      expect(await screen.findByText('unreachable')).toBeVisible();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(screen.queryByRole('link')).not.toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(await screen.findByRole('link', { name: 'All nodes' })).toHaveAttribute('href', '/nodes');
      expect(screen.getByText('This node does not exist')).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-renders its view when the node changes, not when it only reports again', async () => {
    let cache: QueryClient | undefined;
    let renders = 0;
    function View() {
      cache = useQueryClient();
      renders += 1;
      return <output>{useCurrentNode().name}</output>;
    }
    // The cache tells its readers on the next task.
    const report = (node: FleetNode) => act(async () => {
      cache!.setQueryData<FleetStatus>(['fleetStatus'], { items: [{ metrics: testMetrics, node }] });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    render(
      <ApiClientProvider client={createMockApiClient({ getFleetStatus: async () => testFleetStatus })}>
        <MemoryRouter initialEntries={[`/nodes/${testNode.id}`]}>
          <Routes>
            <Route element={<NodeWorkspace />} path='/nodes/:nodeId'>
              <Route element={<View />} index />
            </Route>
          </Routes>
        </MemoryRouter>
      </ApiClientProvider>,
    );
    await screen.findByText('edge', { selector: 'output' });
    const settled = renders;

    const seen = '2026-08-26T07:12:10Z';
    await report({ ...testNode, last_seen_at: seen });
    expect(renders).toBe(settled);

    await report({ ...testNode, last_seen_at: seen, name: 'edge-renamed' });
    expect(screen.getByText('edge-renamed', { selector: 'output' })).toBeInTheDocument();
  });
});

import { toast } from '@shared/components/ui/toast-manager';
import { afterEach, describe, expect, it, vi } from 'vitest';

import i18n from '@/i18n';
import { createQueryClient } from '@/api/query-client';
import { useCommandSession } from '@/stores/command-session.store';
import { remindRestart } from '@/components/status-line/remind-restart';
import { createMockApiClient, testMetrics, testNetwork, testNode, testRuntimeStatus } from '@/tests/api/mock-api-client';

const t = i18n.getFixedT('en');

afterEach(() => {
  useCommandSession.getState().reset();
  vi.restoreAllMocks();
});

describe('remindRestart', () => {
  it('offers to restart the nodes that run an older configuration, leaving out those it cannot', async () => {
    const runtime = { ...testRuntimeStatus, enabled_core: { core_artifact_id: 'core_1', exact_core_version: '1.13.19' } };
    const edge = { ...testNode, runtime };
    const offline = { ...edge, id: 'node_offline', name: 'offline', state: 'offline' as const };
    const client = createMockApiClient({
      getNetwork: vi.fn().mockResolvedValue({ ...testNetwork, restart_required: [edge.id, offline.id] }),
      getFleetStatus: vi.fn().mockResolvedValue({
        items: [{ node: edge, metrics: testMetrics }, { node: offline, metrics: testMetrics }],
      }),
    });
    const add = vi.spyOn(toast, 'add');
    await remindRestart({ cache: createQueryClient(), client, t });
    expect(add).toHaveBeenCalledOnce();
    const shown = add.mock.calls[0]![0];
    expect(shown.title).toBe('1 node runs an older configuration');
    expect(shown.description).toBe(testNode.name);

    shown.actionProps!.onClick!({} as never);
    await vi.waitFor(() => expect(client.runFleetCommand)
      .toHaveBeenCalledWith({ action: 'restart', node_ids: [testNode.id] }, expect.any(AbortSignal)));
  });

  it('stays quiet while every node runs what the panel sends', async () => {
    const add = vi.spyOn(toast, 'add');
    await remindRestart({ cache: createQueryClient(), client: createMockApiClient(), t });
    expect(add).not.toHaveBeenCalled();
  });
});

import type { TFunction } from 'i18next';
import type { QueryClient } from '@tanstack/react-query';

import { toast } from '@shared/components/ui/toast-manager';

import type { ApiClient } from '@/api/api-client';

import { queries } from '@/api/queries';

import { batchNames, batchTargets, runBatch } from './run-batch';

const REMINDER = 'restart-reminder';

/**
 * After a change to what the network sends its nodes, offers to restart the
 * nodes that run an older configuration: the toast names them, and its action
 * restarts them as one batch. A node that is offline or has no core starts the
 * new configuration on its own, so it is left out.
 */
export async function remindRestart(
  { cache, client, t }: { cache: QueryClient; client: ApiClient; t: TFunction },
): Promise<void> {
  const [network, fleet] = await Promise.all([
    cache.fetchQuery({ ...queries.network(client), staleTime: 0 }),
    cache.ensureQueryData(queries.fleetStatus(client)),
  ]).catch(() => [null, null] as const);
  if (!network || !fleet) return;
  const pending = new Set(network.restart_required);
  const { targets } = batchTargets('restart', fleet.items.filter(item => pending.has(item.node.id)));
  if (targets.length === 0) return;
  toast.add({
    id: REMINDER,
    type: 'info',
    timeout: 10_000,
    title: t('network.restart.title', { count: targets.length }),
    description: batchNames(targets, t),
    actionProps: {
      children: t('network.restart.action'),
      onClick: () => {
        toast.close(REMINDER);
        void runBatch({ action: 'restart', cache, client, nodes: targets, t });
      },
    },
  });
}

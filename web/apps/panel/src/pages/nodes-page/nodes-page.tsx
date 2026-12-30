import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';

import { queries } from '@/api/queries';
import { useHashTab } from '@/hooks/use-hash-tab';
import { useApiClient } from '@/api/api-client-context';
import { useFleetView } from '@/stores/fleet-view.store';
import { FleetPage } from '@/pages/fleet-page/fleet-page';

import { SubscriptionNodePanel } from './subscription-node-panel';

const AREAS = ['own', 'imported'] as const;
const countFace = 'min-w-[2ch] text-center font-[family-name:var(--font-data)] text-xs text-[var(--color-text-faint)] tabular-nums';

/**
 * The nodes window: the machines that run the node service, with their load
 * and traffic, and the nodes subscriptions bring in, beside their sources.
 * Each section keeps its own filters and actions in the strip after the
 * section tabs.
 */
export function NodesPage() {
  const { t } = useTranslation();
  const client = useApiClient();
  const [area, selectArea] = useHashTab('nodes-', AREAS, 'own');
  const fleet = useQuery(queries.fleetStatus(client));
  const pool = useQuery(queries.nodes(client));
  const counts = {
    own: fleet.data?.items.length,
    imported: pool.data?.items.filter(node => node.origin.kind !== 'inbound').length,
  };
  // The selection takes over the status line on both tabs, even when the last node leaves.
  useEffect(() => {
    if (counts.own === 0) useFleetView.getState().clearSelection();
  }, [counts.own]);
  const sectionTabs = (
    <Tabs className='max-w-full min-w-0 flex-none' onValueChange={selectArea} value={area}>
      <TabsList aria-label={t('nodes.tabs.label')} className='max-w-full overflow-x-auto [scrollbar-width:none]' variant='pill'>
        {AREAS.map(value => (
          <TabsTrigger className='flex-none' key={value} value={value}>
            {t(`nodes.tabs.${value}`)}
            <span className={countFace}>{counts[value] ?? '—'}</span>
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
  return area === 'own' ? <FleetPage sectionTabs={sectionTabs} /> : <SubscriptionNodePanel sectionTabs={sectionTabs} />;
}

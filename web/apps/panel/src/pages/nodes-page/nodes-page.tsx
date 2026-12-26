import type { ReactNode } from 'react';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';

import { queries } from '@/api/queries';
import { useHashTab } from '@/hooks/use-hash-tab';
import { useApiClient } from '@/api/api-client-context';
import { FleetPage } from '@/pages/fleet-page/fleet-page';
import { StripDivider, TitleStrip } from '@/components/title-strip';
import { WorkspaceToolbarActions } from '@/components/workspace-toolbar';

import { SubscriptionNodePanel } from './subscription-node-panel';

const AREAS = ['own', 'imported'] as const;
const countFace = 'font-[family-name:var(--font-data)] text-xs text-[var(--color-text-faint)] tabular-nums';

/** The nodes the sources import beside the sources that feed them, under the window's section tabs. */
function ImportedNodes({ sectionTabs }: { sectionTabs: ReactNode }) {
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null);
  return (
    <section className='flex min-h-0 min-w-0 flex-1 flex-col gap-[var(--workspace-content-gap)] [contain:size]'>
      <TitleStrip className='@container/nodes'>
        {sectionTabs}
        <StripDivider className='@max-[48rem]/nodes:hidden' />
        <WorkspaceToolbarActions className='@max-[48rem]/nodes:basis-full' ref={setToolbarTarget} />
      </TitleStrip>
      <SubscriptionNodePanel toolbarTarget={toolbarTarget} />
    </section>
  );
}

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
  return area === 'own' ? <FleetPage sectionTabs={sectionTabs} /> : <ImportedNodes sectionTabs={sectionTabs} />;
}

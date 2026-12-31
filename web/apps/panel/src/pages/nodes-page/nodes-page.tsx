import type { ReactNode } from 'react';

import { CirclePlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useState } from 'react';

import type { SubscriptionNodeList } from '@/api/api-client';

import { queries } from '@/api/queries';
import { useHashTab } from '@/hooks/use-hash-tab';
import { compareText } from '@/utils/compare-text';
import { useApiClient } from '@/api/api-client-context';
import { SearchField } from '@/components/search-field';
import { SelectField } from '@/components/select-field';
import { useFleetView } from '@/stores/fleet-view.store';
import { usePageVisible } from '@/hooks/use-page-visible';
import { FleetPage } from '@/pages/fleet-page/fleet-page';
import { WorkspaceToolbarActions } from '@/components/workspace-toolbar';
import { StripAction, StripDivider, TitleStrip } from '@/components/title-strip';
import { SubscriptionContentState } from '@/components/subscription-content-state';

import type { SourceDialogMode } from './subscription-source-dialog';

import { poolCard } from './node-card-classes';
import { ALL_PROTOCOLS } from './subscription-node-pool';

const SubscriptionNodePanel = lazy(() => import('./subscription-node-panel')
  .then(module => ({ default: module.SubscriptionNodePanel })));

const AREAS = ['own', 'imported'] as const;
const countFace = 'min-w-[2ch] text-center font-[family-name:var(--font-data)] text-xs text-[var(--color-text-faint)] tabular-nums';

function importedCount(pool: SubscriptionNodeList) {
  return pool.items.reduce((count, node) => node.origin.kind === 'inbound' ? count : count + 1, 0);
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
  // Only changes in the counts affect the tabs. Live metrics belong to the fleet view.
  const own = useQuery({ ...queries.fleetStatus(client), select: fleet => fleet.items.length }).data;
  const imported = useQuery({ ...queries.nodes(client), select: importedCount }).data;
  const counts = { own, imported };
  // The selection takes over the status line on both tabs, even when the last node leaves.
  useEffect(() => {
    if (own === 0) useFleetView.getState().clearSelection();
  }, [own]);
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

/** Start both reads with the tab, in parallel with the sortable grid and source editor. */
function ImportedNodes({ sectionTabs }: { sectionTabs: ReactNode }) {
  const { t } = useTranslation();
  const client = useApiClient();
  const enabled = usePageVisible();
  const list = useQuery({
    ...queries.nodes(client),
    enabled,
    refetchInterval: enabled ? 15_000 : false,
    // The strip reads only data. Keep an error that arrives before the grid first renders.
    notifyOnChangeProps: ['data', 'error', 'isPending'],
  });
  const sourceList = useQuery({ ...queries.sources(client), enabled, refetchInterval: enabled ? 15_000 : false });
  const [sourceDialog, setSourceDialog] = useState<SourceDialogMode | null>(null);
  const [protocol, setProtocol] = useState(ALL_PROTOCOLS);
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search.trim().toLowerCase());
  const items = list.data?.items;
  const protocolChoices = useMemo(() => {
    const protocols = new Set<string>();
    for (const node of items ?? []) {
      if (node.origin.kind !== 'inbound') protocols.add(node.protocol);
    }
    return [
      { label: t('subscriptions.pool.allProtocols'), value: ALL_PROTOCOLS },
      ...[...protocols].sort(compareText).map(value => ({ label: value, value })),
    ];
  }, [items, t]);
  const protocolValue = protocolChoices.some(choice => choice.value === protocol) ? protocol : ALL_PROTOCOLS;
  const loading = (
    <>
      <div aria-hidden='true' className={poolCard} />
      <div className={poolCard}><SubscriptionContentState loading /></div>
    </>
  );
  return (
    <section className='flex min-h-0 min-w-0 flex-1 flex-col gap-[var(--workspace-content-gap)] [contain:size]'>
      <TitleStrip className='@container/nodes'>
        {sectionTabs}
        <StripDivider className='@max-[48rem]/nodes:hidden' />
        <WorkspaceToolbarActions className='flex-wrap gap-y-1 @max-[48rem]/nodes:basis-full'>
          <SelectField
            active={protocolValue !== ALL_PROTOCOLS}
            aria-label={t('subscriptions.pool.protocolFilter')}
            className='max-w-40 min-w-0 flex-none'
            items={protocolChoices}
            onValueChange={setProtocol}
            value={protocolValue}
            variant='flat'
          />
          <StripDivider className='max-sm:hidden' />
          <SearchField className='max-sm:order-last max-sm:basis-full' label={t('subscriptions.pool.search')} onValueChange={setSearch} value={search} />
          <StripDivider className='max-sm:hidden' />
          <StripAction
            className='ms-auto'
            icon={<CirclePlus aria-hidden='true' data-icon='inline-start' />}
            label={t('subscriptions.sources.add')}
            onClick={() => setSourceDialog({ kind: 'create' })}
          />
        </WorkspaceToolbarActions>
      </TitleStrip>
      {/* On a phone the rail takes a capped band above the grid. */}
      <div className='grid min-h-0 flex-1 grid-cols-[16rem_minmax(0,1fr)] gap-3 max-md:grid-cols-1 max-md:grid-rows-[minmax(0,10.5rem)_minmax(0,1fr)]'>
        <Suspense fallback={loading}>
          <SubscriptionNodePanel
            list={list}
            onSourceDialogChange={setSourceDialog}
            protocol={protocolValue}
            query={query}
            sourceDialog={sourceDialog}
            sourceList={sourceList}
          />
        </Suspense>
      </div>
    </section>
  );
}

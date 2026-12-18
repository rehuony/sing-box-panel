import { TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@shared/components/ui/button';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@shared/components/ui/popover';

import type { IssueItem } from '@/components/issue-list';
import type { NodePublication, SubscriptionDiagnostic } from '@/api/api-client';

import { queries } from '@/api/queries';
import { nodePath } from '@/utils/node-path';
import { IssueList } from '@/components/issue-list';
import { useApiClient } from '@/api/api-client-context';

/**
 * The fleet nodes that publish nothing or leave out some of their inbounds,
 * as a warning in the strip whose popover groups them by cause, each node
 * opening its configuration.
 */
export function PoolDiagnostics({ diagnostics, publications }: {
  diagnostics: SubscriptionDiagnostic[];
  publications: NodePublication[];
}) {
  const { t, i18n } = useTranslation();
  const client = useApiClient();
  const fleet = useQuery(queries.fleetNodes(client));
  const names = new Map<string, string>([
    ...publications.map(item => [item.node_id, item.node_name] as const),
    ...(fleet.data?.items ?? []).map(item => [item.id, item.name] as const),
  ]);
  const byCode = new Map<string, IssueItem[]>();
  diagnostics.forEach((item, index) => {
    byCode.set(item.code, [...byCode.get(item.code) ?? [], {
      key: `${index}`,
      name: item.node_id ? names.get(item.node_id) ?? item.node_id : t('subscriptions.pool.diagnostics.unknownNode'),
      detail: item.item_index >= 0 ? `${item.collection}[${item.item_index}]` : undefined,
      to: item.node_id ? nodePath(item.node_id, 'configuration') : undefined,
    }]);
  });
  const groups = [...byCode]
    .map(([code, items]) => ({
      key: code,
      title: i18n.exists(`subscriptions.issues.${code}`) ? t(`subscriptions.issues.${code}`) : t('subscriptions.issues.unknown', { code }),
      items,
    }))
    .sort((left, right) => right.items.length - left.items.length);
  const label = t('subscriptions.pool.diagnostics.label', { count: diagnostics.length });
  return (
    <Popover>
      <PopoverTrigger render={<Button aria-label={label} className='flex-none' size='sm' variant='flat' />}>
        <TriangleAlert aria-hidden='true' className='text-[var(--color-warning)]' data-icon='inline-start' />
        <span className='font-[family-name:var(--font-data)] tabular-nums'>{diagnostics.length}</span>
      </PopoverTrigger>
      <PopoverContent align='end' className='max-h-[min(22.5rem,var(--available-height))] w-[min(22.5rem,calc(100vw-2rem),var(--available-width))] gap-0 overflow-hidden p-0'>
        <PopoverTitle className='sr-only'>{t('subscriptions.pool.diagnostics.title')}</PopoverTitle>
        <ScrollArea><IssueList groups={groups} /></ScrollArea>
      </PopoverContent>
    </Popover>
  );
}

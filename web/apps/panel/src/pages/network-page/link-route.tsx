import { useState } from 'react';
import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Spinner } from '@shared/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';

import type { NetworkLinkRoute } from '@/api/api-client';

import { queries } from '@/api/queries';
import { ApiRequestError } from '@/api/api-client';
import { useApiClient } from '@/api/api-client-context';

import { Part } from './panel-parts';
import { dataFace } from './panel-text';
import { cityOf } from './network-model';

type Direction = 'back' | 'out';

/** The failures a trace names, each by the reason it gives. */
const FAILURES: Record<string, string> = {
  network_link_not_found: 'network.route.untraced',
  network_link_untraced: 'network.route.untraced',
  node_offline: 'network.route.offline',
  node_upgrade_required: 'network.route.upgrade',
  route_trace_host_invalid: 'network.route.host',
  route_trace_unsupported: 'network.route.unsupported',
};

/** The network most hops belong to, taken as the link's carrier, with its name. */
function carrierOf(route: NetworkLinkRoute): { asn: number; organization: string } | null {
  const counts = new Map<number, number>();
  for (const hop of route.hops) {
    if (hop.place?.asn) counts.set(hop.place.asn, (counts.get(hop.place.asn) ?? 0) + 1);
  }
  let carrier: number | undefined;
  for (const [asn, count] of counts) {
    if (carrier === undefined || count > counts.get(carrier)!) carrier = asn;
  }
  if (carrier === undefined) return null;
  return { asn: carrier, organization: route.hops.find(hop => hop.place?.asn === carrier)?.place?.organization ?? '' };
}

/**
 * One way of a link hop by hop, as its node traces it: out from the entry,
 * back from the exit where the exit is a fleet node that is online.
 */
export function LinkRoute({ back, entry, exit }: { back: boolean; entry: string; exit: string }) {
  const { i18n, t } = useTranslation();
  const client = useApiClient();
  const [direction, setDirection] = useState<Direction>('out');
  const way = back ? direction : 'out';
  const route = useQuery({
    ...queries.networkLinkRoute(client, entry, exit, way),
    // A node that comes back online or is updated can trace again.
    refetchInterval: query => (query.state.status === 'error' ? 60_000 : false),
  });
  const tabs = back
    ? (
        <Tabs onValueChange={value => setDirection(value as Direction)} value={direction}>
          <TabsList aria-label={t('network.route.direction')} className='h-(--control-height-xs)' variant='pill'>
            <TabsTrigger className='flex-none text-xs' value='out'>{t('network.route.out')}</TabsTrigger>
            <TabsTrigger className='flex-none text-xs' value='back'>{t('network.route.back')}</TabsTrigger>
          </TabsList>
        </Tabs>
      )
    : null;
  let body;
  if (route.data) {
    const carrier = route.data.geo ? null : carrierOf(route.data);
    body = (
      <>
        {route.data.geo && <p className='px-4 pb-1 text-xs text-muted-foreground'>{t('network.route.incomplete')}</p>}
        {carrier
          ? (
              <p className='truncate px-4 pb-1 text-compact'>
                <b className='font-medium'>{carrier.organization}</b>
                {' '}
                <span className={cn(dataFace, 'text-muted-foreground')}>{`AS${carrier.asn}`}</span>
              </p>
            )
          : null}
        <ol className='grid auto-rows-[1.5rem] grid-cols-[auto_fit-content(116px)_auto_minmax(0,1fr)_auto] items-center gap-x-2 px-4 text-xs whitespace-nowrap'>
          {route.data.hops.map((hop) => {
            const city = cityOf(hop.place, i18n.language);
            return (
              <li className='contents' key={hop.ttl}>
                <span className={cn(dataFace, 'text-[var(--color-text-faint)] tabular-nums')}>{hop.ttl}</span>
                <span className={cn(dataFace, 'truncate')} title={hop.address}>{hop.address ?? '—'}</span>
                <span className={cn(dataFace, hop.place?.asn && hop.place.asn === carrier?.asn ? 'font-medium' : 'text-muted-foreground')}>
                  {hop.place?.asn ? `AS${hop.place.asn}` : ''}
                </span>
                <span className='truncate text-muted-foreground' title={city}>{city}</span>
                <span className={cn(dataFace, 'text-right text-[var(--color-text-secondary)] tabular-nums')}>
                  {hop.round_trip_ms === undefined ? '—' : hop.round_trip_ms.toFixed(1)}
                </span>
              </li>
            );
          })}
        </ol>
        {route.data.reached
          ? null
          : <p className='truncate px-4 pt-1 text-xs text-muted-foreground'>{t('network.route.unreached', { address: route.data.address })}</p>}
      </>
    );
  } else {
    const failure = route.error instanceof ApiRequestError ? FAILURES[route.error.code] : undefined;
    body = (
      <div className='flex h-24 items-center justify-center px-4 text-center text-compact text-muted-foreground'>
        {route.isError ? t(failure ?? 'network.route.failed') : <Spinner />}
      </div>
    );
  }
  return <Part end={tabs} title={t('network.route.title')}>{body}</Part>;
}

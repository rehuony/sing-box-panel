import type { FormEvent, ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { Button } from '@shared/components/ui/button';
import { toast } from '@shared/components/ui/toast-manager';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { House, LayoutGrid, Server, Tags, ZoomIn, ZoomOut } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';

import { useTheme } from '@/theme';
import { queries } from '@/api/queries';
import { useHashTab } from '@/hooks/use-hash-tab';
import { matchTarget } from '@/utils/traffic-target';
import { useApiClient } from '@/api/api-client-context';
import { RegionState } from '@/components/region-state';
import { toastFailure } from '@/components/error-notice';
import { usePageVisible } from '@/hooks/use-page-visible';
import { StripDivider, StripSearch, TitleStrip } from '@/components/title-strip';
import { SubscriptionContentState } from '@/components/subscription-content-state';

import type { Focus } from './network-model';
import type { ViewControls } from './world-map';
import type { TopologyControls } from './topology-view';

import { WorldMap } from './world-map';
import { NetworkPanel } from './network-panel';
import { TopologyView } from './topology-view';
import { buildModel, sceneOf } from './network-model';

const VIEWS = ['map', 'topology'] as const;

/** A view tool: an icon action named by its tooltip, pressed while its option is on. */
function Tool({ children, label, onClick, pressed }: {
  children: ReactNode;
  label: string;
  onClick: () => void;
  pressed?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Button aria-label={label} aria-pressed={pressed} className='aria-pressed:bg-accent' onClick={onClick} size='icon-sm' variant='ghost' />}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

const bar = 'pointer-events-auto flex h-10 flex-none items-center rounded-[var(--radius-control)] border border-border bg-[var(--color-surface)] shadow-[var(--shadow-card)]';
const divider = <span aria-hidden='true' className='mx-1 h-4 w-px bg-border' />;

function Mark({ className, label }: { className: string; label: string }) {
  return (
    <span className='flex items-center gap-[7px] whitespace-nowrap'>
      <i aria-hidden='true' className={className} />
      {label}
    </span>
  );
}

/**
 * The network: where its parts are on a map, or how they connect as cards,
 * and where traffic to one domain or address goes. One panel shows what is
 * in focus; the legend sits at the bottom left and the view's tools at the
 * bottom right.
 */
export function NetworkPage() {
  const { t } = useTranslation();
  const client = useApiClient();
  const visible = usePageVisible();
  const { resolvedTheme } = useTheme();
  const [view, selectView] = useHashTab('network-', VIEWS, 'map');
  const fleet = useQuery(queries.fleetStatus(client));
  // Where the rules send traffic and where its parts are change on their own; both are read again while in view.
  const network = useQuery({ ...queries.network(client), enabled: visible, refetchInterval: visible ? 30_000 : false });
  const places = useQuery({
    ...queries.networkPlaces(client), enabled: visible, refetchInterval: visible ? 60_000 : false,
  });
  const pool = useQuery({ ...queries.nodes(client), enabled: visible });
  const rules = useQuery({ ...queries.rules(client), enabled: visible });
  const tokens = useQuery({ ...queries.tokens(client), enabled: visible });
  // The nodes measure their exits every 30 seconds.
  const probes = useQuery({
    ...queries.networkProbes(client), enabled: visible, refetchInterval: visible ? 30_000 : false,
  });
  const model = useMemo(() => buildModel({
    fleet: fleet.data?.items ?? [], network: network.data, places: places.data, pool: pool.data?.items,
    probes: probes.data, sets: rules.data?.sets, tokens: tokens.data,
  }), [fleet.data, network.data, places.data, pool.data, probes.data, rules.data, tokens.data]);
  const [focus, setFocus] = useState<Focus | null>(null);
  const scene = useMemo(() => sceneOf(model, focus), [model, focus]);
  const [names, setNames] = useState(false);
  const [search, setSearch] = useState('');
  const mapRef = useRef<ViewControls>(null);
  const topologyRef = useRef<TopologyControls>(null);
  const controls = view === 'map' ? mapRef : topologyRef;

  const trace = async (event: FormEvent) => {
    event.preventDefault();
    const text = search.trim();
    if (!text) return;
    // A node's or a key's name brings it into focus.
    const name = text.toLowerCase();
    const node = model.order.find(id => model.nodes.get(id)!.name.toLowerCase() === name);
    if (node) return setFocus({ id: node, kind: 'node' });
    const user = model.users.find(each => each.key.label.toLowerCase() === name);
    if (user) return setFocus({ id: user.id, kind: 'user' });
    const target = matchTarget(text);
    if (!target) {
      toast.add({ title: t('network.trace.invalid'), type: 'error' });
      return;
    }
    try {
      setFocus({ kind: 'trace', trace: await client.traceNetwork(target) });
    } catch (reason) {
      toastFailure(t('network.trace.failed'), reason);
    }
  };

  const focusID = focus?.kind === 'node' || focus?.kind === 'user' ? focus.id : null;
  const geo = places.data?.geo;
  // The geolocation source, credited as its licence asks, or the download it waits for.
  const source = geo?.city_release
    ? <a className='pointer-events-auto whitespace-nowrap text-[var(--color-text-faint)] hover:text-foreground' href='https://db-ip.com' rel='noreferrer' target='_blank'>{t('network.attribution')}</a>
    : (
        <span className='flex items-center gap-1.5 whitespace-nowrap' title={geo?.last_error}>
          <i aria-hidden='true' className='size-1.5 rounded-full bg-[var(--color-warning)]' />
          {t('network.geoPending')}
        </span>
      );
  let content: ReactNode;
  if (fleet.data === undefined) {
    content = <SubscriptionContentState loading={fleet.isPending} />;
  } else if (fleet.data.items.length === 0) {
    content = <RegionState icon={Server} title={t('network.empty')} />;
  } else {
    content = (
      <>
        {view === 'map'
          ? (
              <WorldMap
                controls={mapRef}
                dark={resolvedTheme === 'dark'}
                focusID={focusID}
                labels={names}
                model={model}
                onFocus={setFocus}
                panelOpen={focus !== null}
                scene={scene}
                trace={focus?.kind === 'trace' ? focus.trace : null}
              />
            )
          : (
              <TopologyView
                controls={topologyRef}
                focusID={focusID}
                model={model}
                onFocus={setFocus}
                panelOpen={focus !== null}
                scene={scene}
                tracing={focus?.kind === 'trace'}
              />
            )}
        {focus ? <NetworkPanel focus={focus} model={model} network={network.data} onFocus={setFocus} /> : null}
        <div className='pointer-events-none absolute inset-x-3 bottom-3 flex items-end justify-between gap-2 max-sm:inset-x-2 max-sm:bottom-2'>
          <div className={cn(bar, 'min-w-0 shrink gap-4 overflow-hidden px-3 text-xs text-[var(--color-text-secondary)] max-sm:gap-3 max-sm:px-2.5')}>
            <span className='flex items-center gap-4 max-sm:gap-3'>
              <Mark className='size-2 rounded-full bg-[var(--color-network-user)]' label={t('network.legend.users')} />
              <Mark className='size-2 rounded-full bg-[var(--color-success)]' label={t('network.legend.nodes')} />
              <Mark className='size-2 rounded-full bg-[var(--color-danger)]' label={t('network.legend.offline')} />
              <span aria-hidden='true' className='h-4 w-px bg-border max-md:hidden' />
              <span className='flex items-center gap-4 max-md:hidden'>
                <Mark className='h-0.5 w-4 rounded-full bg-[var(--color-map-line)]' label={t('network.legend.link')} />
                <Mark className='h-0.5 w-4 rounded-full bg-[var(--color-highlight-magenta)]' label={t('network.legend.trace')} />
                <Mark className='h-0 w-4 border-t-[1.5px] border-dashed border-[var(--color-warning)]' label={t('network.legend.broken')} />
              </span>
            </span>
            {view === 'map'
              ? (
                  <span className='flex items-center gap-4 max-sm:hidden'>
                    <span aria-hidden='true' className='h-4 w-px bg-border' />
                    {source}
                  </span>
                )
              : null}
          </div>
          <div className='flex flex-none flex-col items-end gap-1.5'>
            {/* A phone has no room for the source in the legend; it sits above the tools, as map credits do. */}
            {view === 'map' ? <span className='px-1 text-[11px] sm:hidden'>{source}</span> : null}
            <div aria-label={t('network.tools.label')} className={cn(bar, 'gap-0.5 p-1')} role='toolbar'>
              {view === 'map'
                ? <Tool label={t('network.tools.names')} onClick={() => setNames(on => !on)} pressed={names}><Tags aria-hidden='true' /></Tool>
                : <Tool label={t('network.tools.tidy')} onClick={() => topologyRef.current?.tidy()}><LayoutGrid aria-hidden='true' /></Tool>}
              {divider}
              {/* A phone zooms by pinching, which leaves the legend room for its names. */}
              <span className='contents max-sm:hidden'>
                <Tool label={t('network.tools.zoomOut')} onClick={() => controls.current?.zoomOut()}><ZoomOut aria-hidden='true' /></Tool>
                <Tool label={t('network.tools.zoomIn')} onClick={() => controls.current?.zoomIn()}><ZoomIn aria-hidden='true' /></Tool>
              </span>
              <Tool label={t('network.tools.home')} onClick={() => controls.current?.home()}><House aria-hidden='true' /></Tool>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <section
      className='flex min-h-0 min-w-0 flex-1 flex-col gap-[var(--workspace-content-gap)] [contain:size]'
      onKeyDown={(event) => {
        if (event.key === 'Escape' && focus && !event.defaultPrevented) setFocus(null);
      }}
    >
      <h1 className='sr-only'>{t('nav.network')}</h1>
      <TitleStrip>
        <Tabs className='max-w-full min-w-0 flex-none' onValueChange={value => selectView(value as typeof VIEWS[number])} value={view}>
          <TabsList aria-label={t('network.views')} variant='pill'>
            {VIEWS.map(value => <TabsTrigger className='flex-none' key={value} value={value}>{t(`network.view.${value}`)}</TabsTrigger>)}
          </TabsList>
        </Tabs>
        <StripDivider />
        <form className='flex min-w-0 flex-1' onSubmit={event => void trace(event)} role='search'>
          <StripSearch label={t('network.trace.label')} onValueChange={setSearch} value={search} />
        </form>
      </TitleStrip>
      <div className='relative min-h-0 flex-1 overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-map-floor)]'>
        {content}
      </div>
    </section>
  );
}

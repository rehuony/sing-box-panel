import type { FormEvent, ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@shared/components/ui/button';
import { toast } from '@shared/components/ui/toast-manager';
import { useLocation, useNavigate } from 'react-router-dom';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { ArrowUpRight, ChevronDown, House, Layers, LayoutGrid, Redo2, Route, Save, Server, Tags, Undo2, ZoomIn, ZoomOut } from 'lucide-react';

import { useTheme } from '@/theme';
import { queries } from '@/api/queries';
import { useHashTab } from '@/hooks/use-hash-tab';
import { matchTarget } from '@/utils/traffic-target';
import { useApiClient } from '@/api/api-client-context';
import { RegionState } from '@/components/region-state';
import { toastFailure } from '@/components/error-notice';
import { usePageVisible } from '@/hooks/use-page-visible';
import { SubscriptionContentState } from '@/components/subscription-content-state';
import { StripAction, StripDivider, StripSearch, TitleStrip } from '@/components/title-strip';

import type { Catalog } from './routing-graph';
import type { ViewControls } from './world-map';
import type { TopologyControls } from './topology-view';
import type { Focus, RouteFocus, TopologyPick } from './network-model';

import { WorldMap } from './world-map';
import { PickMenu } from './topology-menu';
import { SetIcon } from './topology-sheet';
import { kindColor } from './topology-names';
import { NetworkPanel } from './network-panel';
import { TopologyView } from './topology-view';
import { buildModel, sceneOf } from './network-model';
import { useRoutingDraft } from './use-routing-draft';
import { CLIENT, DIRECT, REJECT, RoutingGraph } from './routing-graph';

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

const bar = 'pointer-events-auto flex h-10 flex-none items-center rounded-[var(--radius-control)] border border-border bg-[var(--color-surface)] shadow-[var(--shadow-card)] select-none';
const divider = <span aria-hidden='true' className='mx-1 h-4 w-px bg-border' />;

function Mark({ className, label }: { className: string; label: string }) {
  return (
    <span className='flex items-center gap-[7px] whitespace-nowrap'>
      <i aria-hidden='true' className={className} />
      {label}
    </span>
  );
}

const swatch = 'size-3 rounded-[3px] border';
const tintedSwatch = cn(swatch, 'border-[color-mix(in_oklab,var(--k)_60%,var(--color-border))] bg-[color-mix(in_oklab,var(--k)_20%,var(--color-popover))]');

/**
 * The network: where its parts are on a map, or how traffic flows between
 * them as cards, where its routing is edited, and where traffic to one
 * domain or address goes. One panel shows what is in focus; the legend sits
 * at the bottom left and the view's tools at the bottom right.
 */
export function NetworkPage() {
  const { t } = useTranslation();
  const client = useApiClient();
  const visible = usePageVisible();
  const location = useLocation();
  const navigate = useNavigate();
  const { resolvedTheme } = useTheme();
  const [view, selectView] = useHashTab('network-', VIEWS, 'map');
  const fleet = useQuery(queries.fleetStatus(client));
  // Where traffic goes and where the network's parts are change on their own; both are read again while in view.
  const network = useQuery({ ...queries.network(client), enabled: visible, refetchInterval: visible ? 30_000 : false });
  const places = useQuery({
    ...queries.networkPlaces(client), enabled: visible, refetchInterval: visible ? 60_000 : false,
  });
  const pool = useQuery({ ...queries.nodes(client), enabled: visible });
  const rules = useQuery({ ...queries.rules(client), enabled: visible });
  const routing = useQuery(queries.routing(client));
  const tokens = useQuery({ ...queries.tokens(client), enabled: visible });
  // The nodes measure the nodes they send traffic to every 30 seconds.
  const probes = useQuery({
    ...queries.networkProbes(client), enabled: visible, refetchInterval: visible ? 30_000 : false,
  });
  const model = useMemo(() => buildModel({
    fleet: fleet.data?.items ?? [], network: network.data, places: places.data, pool: pool.data?.items,
    probes: probes.data, routing: routing.data, sets: rules.data?.sets, tokens: tokens.data,
  }), [fleet.data, network.data, places.data, pool.data, probes.data, routing.data, rules.data, tokens.data]);
  const catalog = useMemo<Catalog>(() => ({
    fleet: new Map((fleet.data?.items ?? []).map(each => [each.node.id, { name: each.node.name }])),
    imported: new Map((pool.data?.items ?? []).filter(each => each.origin.kind === 'source').map(each => [
      each.id, { name: each.display_name, protocol: each.protocol, source: each.origin.source_name ?? '' },
    ])),
  }), [fleet.data, pool.data]);
  const draft = useRoutingDraft(routing.data);
  const graph = useMemo(() => (draft.plan ? new RoutingGraph(draft.plan, catalog) : null), [catalog, draft.plan]);

  const [focus, setFocus] = useState<Focus | null>(null);
  const scene = useMemo(() => sceneOf(model, routing.data, focus), [model, routing.data, focus]);
  const [pick, setPick] = useState<TopologyPick | null>(null);
  const [route, setRoute] = useState<RouteFocus | null>(null);
  const [names, setNames] = useState(false);
  const [search, setSearch] = useState('');
  const mapRef = useRef<ViewControls>(null);
  const topologyRef = useRef<TopologyControls>(null);
  const controls = view === 'map' ? mapRef : topologyRef;
  const sets = useMemo(() => rules.data?.sets ?? [], [rules.data]);

  // The rules window opens a set's way here, on the topology; the address then drops the set it asked for.
  const wanted = new URLSearchParams(location.search).get('set');
  const [opened, setOpened] = useState<string | null>(null);
  if (wanted && wanted !== opened) {
    setOpened(wanted);
    setRoute({ kind: 'set', set: wanted });
    setPick(null);
  }
  useEffect(() => {
    if (wanted) void navigate({ hash: '#network-topology', pathname: location.pathname }, { replace: true, state: location.state });
  }, [location.pathname, location.state, navigate, wanted]);

  /** A name on the map's panel: a node's or a group's as saved, the client's role, direct or reject. */
  const nameOf = (id: string): string => {
    if (id === CLIENT) return t('network.topology.kind.client');
    if (id === DIRECT) return t('network.topology.kind.direct');
    if (id === REJECT) return t('network.topology.kind.reject');
    return routing.data?.groups.find(group => group.id === id)?.name
      ?? model.nodes.get(id)?.name ?? catalog.fleet.get(id)?.name ?? catalog.imported.get(id)?.name ?? id;
  };

  const trace = async (event: FormEvent) => {
    event.preventDefault();
    const text = search.trim();
    if (!text) return;
    // A node's, a group's or a key's name brings it into focus.
    const name = text.toLowerCase();
    if (view === 'topology' && graph) {
      const node = [...catalog.fleet, ...catalog.imported].find(([, each]) => each.name.toLowerCase() === name)?.[0];
      const group = graph.plan.groups.find(each => each.name.toLowerCase() === name)?.id;
      const place = group ?? (node ? graph.groupOf(node)?.id ?? node : undefined);
      if (place) {
        setRoute(null);
        return setPick({ id: place, kind: 'node' });
      }
    } else {
      const node = model.order.find(id => model.nodes.get(id)!.name.toLowerCase() === name);
      if (node) return setFocus({ id: node, kind: 'node' });
      const user = model.users.find(each => each.key.label.toLowerCase() === name);
      if (user) return setFocus({ id: user.id, kind: 'user' });
    }
    const target = matchTarget(text);
    if (!target) {
      toast.add({ title: t('network.trace.invalid'), type: 'error' });
      return;
    }
    try {
      const found = await client.traceNetwork(target);
      setFocus({ kind: 'trace', trace: found });
      setRoute({ kind: 'trace', trace: found });
      setPick(null);
    } catch (reason) {
      toastFailure(t('network.trace.failed'), reason);
    }
  };

  const save = () => {
    if (draft.saving || draft.changes === 0) return;
    const empty = draft.plan?.groups.find(group => group.members.length === 0);
    if (empty) {
      toast.add({ title: t('network.edit.emptyGroup', { name: empty.name }), type: 'warning' });
      setPick({ id: empty.id, kind: 'node' });
      selectView('topology');
      return;
    }
    draft.save();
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
  const filterSet = route?.kind === 'set' && route.set !== '*' ? sets.find(set => set.id === route.set) : undefined;
  let filterLabel = t('network.filter.all');
  if (route?.kind === 'set') filterLabel = filterSet?.name ?? t('network.filter.rest');

  let content: ReactNode;
  if (fleet.data === undefined) {
    content = <SubscriptionContentState loading={fleet.isPending} />;
  } else if (fleet.data.items.length === 0) {
    content = <RegionState icon={Server} title={t('network.empty')} />;
  } else if (view === 'topology' && !graph) {
    content = <SubscriptionContentState kind='rules' loading={routing.isPending} title={t('network.edit.loadFailed')} />;
  } else {
    content = (
      <>
        {view === 'map'
          ? (
              <>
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
                {focus
                  ? (
                      <NetworkPanel
                        focus={focus}
                        model={model}
                        nameOf={nameOf}
                        network={network.data}
                        onFocus={setFocus}
                      />
                    )
                  : null}
              </>
            )
          : (
              <TopologyView
                catalog={catalog}
                controls={topologyRef}
                draft={draft}
                graph={graph!}
                model={model}
                onPick={setPick}
                onRoute={setRoute}
                pick={pick}
                route={route}
                rules={rules.data}
              />
            )}
        <div className='pointer-events-none absolute inset-x-3 bottom-3 flex items-end justify-between gap-2 max-sm:inset-x-2 max-sm:bottom-2'>
          {view === 'map'
            ? (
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
                  <span className='flex items-center gap-4 max-sm:hidden'>
                    <span aria-hidden='true' className='h-4 w-px bg-border' />
                    {source}
                  </span>
                </div>
              )
            : (
                <div className={cn(bar, 'min-w-0 shrink gap-3.5 overflow-hidden px-3.5 text-xs text-[var(--color-text-secondary)] max-sm:hidden')}>
                  <Mark className={cn(tintedSwatch, kindColor.client)} label={t('network.topology.kind.client')} />
                  <Mark className={cn(swatch, 'border-[var(--color-border-strong)] bg-popover')} label={t('network.topology.kind.mine')} />
                  <Mark className={cn(tintedSwatch, kindColor.imported)} label={t('network.topology.kind.imported')} />
                  <Mark className={cn(swatch, 'mb-0.5 h-2.5 border-[var(--color-border-strong)] bg-popover shadow-[0_3px_0_-1px_var(--color-popover),0_3px_0_0_var(--color-border-strong)]')} label={t('network.topology.kind.group')} />
                  <Mark className={cn(tintedSwatch, kindColor.direct)} label={t('network.topology.kind.direct')} />
                  <Mark className={cn(tintedSwatch, kindColor.reject)} label={t('network.topology.kind.reject')} />
                  <span aria-hidden='true' className='h-4 w-px bg-border max-md:hidden' />
                  <span className='flex items-center gap-1.5 whitespace-nowrap max-md:hidden'>
                    <ArrowUpRight aria-hidden='true' className={cn('size-[13px] text-[var(--k)]', kindColor.direct)} />
                    {t('network.topology.kind.exit')}
                  </span>
                  <Mark className='size-2 rounded-full bg-[var(--color-danger)] max-md:hidden' label={t('network.legend.offline')} />
                </div>
              )}
          <div className='flex flex-none flex-col items-end gap-1.5'>
            {/* A phone has no room for the source in the legend; it sits above the tools, as map credits do. */}
            {view === 'map' ? <span className='px-1 text-[11px] sm:hidden'>{source}</span> : null}
            <div aria-label={t('network.tools.label')} className={cn(bar, 'gap-0.5 p-1')} role='toolbar'>
              {view === 'map'
                ? <Tool label={t('network.tools.names')} onClick={() => setNames(on => !on)} pressed={names}><Tags aria-hidden='true' /></Tool>
                : (
                    <>
                      <Tool label={t('network.tools.undo')} onClick={draft.undo}><Undo2 aria-hidden='true' /></Tool>
                      <Tool label={t('network.tools.redo')} onClick={draft.redo}><Redo2 aria-hidden='true' /></Tool>
                      {divider}
                      <Tool label={t('network.tools.tidy')} onClick={() => topologyRef.current?.tidy()}><LayoutGrid aria-hidden='true' /></Tool>
                    </>
                  )}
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
        if (view === 'map' && event.key === 'Escape' && focus && !event.defaultPrevented) setFocus(null);
      }}
    >
      <h1 className='sr-only'>{t('nav.network')}</h1>
      <TitleStrip>
        <Tabs className='max-w-full min-w-0 flex-none' onValueChange={value => selectView(value as typeof VIEWS[number])} value={view}>
          <TabsList aria-label={t('network.views')} variant='pill'>
            {VIEWS.map(value => <TabsTrigger className='flex-none' key={value} value={value}>{t(`network.view.${value}`)}</TabsTrigger>)}
          </TabsList>
        </Tabs>
        {/* On a phone the search takes a row of its own in both views, so switching views moves nothing. */}
        <StripDivider className='max-sm:hidden' />
        <form className='flex min-w-0 flex-1 max-sm:order-last max-sm:basis-full' onSubmit={event => void trace(event)} role='search'>
          <StripSearch
            label={t('network.trace.label')}
            onValueChange={(value) => {
              setSearch(value);
              if (!value && route?.kind === 'trace') setRoute(null);
            }}
            value={search}
          />
        </form>
        {view === 'topology'
          ? (
              <>
                <StripDivider className='max-sm:hidden' />
                <span className='flex-1 sm:hidden' />
                <PickMenu
                  align='end'
                  entries={[
                    { icon: <Layers />, label: t('network.filter.all'), value: '' },
                    { separator: true },
                    ...sets.map(set => ({ icon: <SetIcon icon={set.icon} />, label: set.name, value: set.id })),
                    { separator: true },
                    { icon: <Route />, label: t('network.filter.rest'), value: '*' },
                  ]}
                  label={t('network.filter.label')}
                  onPick={(value) => {
                    setRoute(value ? { kind: 'set', set: value } : null);
                    setPick(null);
                  }}
                  trigger={(
                    <button
                      aria-label={`${t('network.filter.label')}: ${filterLabel}`}
                      className={cn(
                        'flex h-(--control-height-sm) max-w-44 min-w-0 flex-none cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-compact outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)] data-popup-open:bg-[var(--color-hover)] max-sm:max-w-28',
                        route?.kind === 'set' && 'bg-accent',
                      )}
                      title={t('network.filter.label')}
                      type='button'
                    >
                      <span aria-hidden='true' className='flex flex-none text-muted-foreground [&_svg]:size-4'>
                        {filterSet ? <SetIcon icon={filterSet.icon} /> : route?.kind === 'set' ? <Route /> : <Layers />}
                      </span>
                      <span className='min-w-0 truncate max-sm:sr-only'>{filterLabel}</span>
                      <ChevronDown aria-hidden='true' className='size-3.5 flex-none text-[var(--color-text-faint)]' />
                    </button>
                  )}
                  value={route?.kind === 'set' ? route.set : ''}
                />
                <StripDivider />
                <span className='text-compact whitespace-nowrap text-[var(--color-text-faint)] tabular-nums max-sm:hidden' role='status'>
                  {draft.changes > 0 ? t('network.edit.unsaved', { count: draft.changes }) : null}
                </span>
                <StripAction
                  icon={<Undo2 aria-hidden='true' data-icon='inline-start' />}
                  label={t('network.edit.discard')}
                  labelClassName='max-sm:sr-only'
                  onClick={() => {
                    if (!draft.saving && draft.changes > 0) draft.discard();
                  }}
                />
                <StripDivider />
                <StripAction
                  aria-busy={draft.saving || undefined}
                  icon={<Save aria-hidden='true' data-icon='inline-start' />}
                  label={t(draft.saving ? 'network.edit.saving' : 'network.edit.save')}
                  labelClassName='max-sm:sr-only'
                  onClick={save}
                />
              </>
            )
          : null}
      </TitleStrip>
      <div className='relative min-h-0 flex-1 overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-map-floor)]'>
        {content}
      </div>
    </section>
  );
}

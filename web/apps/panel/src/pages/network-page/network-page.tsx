import type { FormEvent, ReactNode } from 'react';

import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { toast } from '@shared/components/ui/toast-manager';
import { useLocation, useNavigate } from 'react-router-dom';
import { LayoutGrid, Redo2, Save, Server, Undo2 } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useTheme } from '@/theme';
import { queries } from '@/api/queries';
import { useHashTab } from '@/hooks/use-hash-tab';
import { matchTarget } from '@/utils/traffic-target';
import { useApiClient } from '@/api/api-client-context';
import { SearchField } from '@/components/search-field';
import { toastFailure } from '@/components/error-notice';
import { usePageVisible } from '@/hooks/use-page-visible';
import { RegionError, RegionState } from '@/components/region-state';
import { StripAction, StripDivider, TitleStrip } from '@/components/title-strip';
import { SubscriptionContentState } from '@/components/subscription-content-state';

import type { Catalog } from './routing-graph';
import type { TopologyControls } from './topology-view';
import type { Focus, RouteFocus, TopologyPick } from './network-model';

import { NetworkMap } from './network-map';
import { buildModel } from './network-model';
import { TopologyView } from './topology-view';
import { Tool, ViewTools } from './view-tools';
import { useRoutingDraft } from './use-routing-draft';
import { CLIENT, DIRECT, REJECT, RoutingGraph } from './routing-graph';

const VIEWS = ['map', 'topology'] as const;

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
  // The map has no place to say that one of these is missing; one that could not be read is read again on its own.
  const part = {
    enabled: visible,
    refetchInterval: ({ state }: { state: { status: string } }) => (state.status === 'error' ? 10_000 : false as const),
  };
  const pool = useQuery({ ...queries.nodes(client), ...part });
  const rules = useQuery({ ...queries.rules(client), ...part });
  const routing = useQuery({ ...queries.routing(client), ...part });
  const tokens = useQuery({ ...queries.tokens(client), ...part });
  // The nodes measure the nodes they send traffic to every 30 seconds.
  const probes = useQuery({
    ...queries.networkProbes(client), enabled: visible, refetchInterval: visible ? 30_000 : false,
  });
  // The map opens on the network as a whole, so it waits for the places and until every part was read or could not be.
  const located = places.data !== undefined
    && [network, pool, routing, tokens].every(part => part.data !== undefined || part.isFetchedAfterMount);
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
  const [pick, setPick] = useState<TopologyPick | null>(null);
  const [route, setRoute] = useState<{ kind: 'set'; id: string } | Extract<Focus, { kind: 'trace' }> | null>(null);
  const [names, setNames] = useState(true);
  const [search, setSearch] = useState('');
  const zoomRef = useRef<HTMLSpanElement>(null);
  const topologyRef = useRef<TopologyControls>(null);
  /** The trace under way. Opening anything else lets go of it, and so does another trace or clearing the search. */
  const askedRef = useRef<object>(null);
  const letGo = useCallback(() => {
    askedRef.current = null;
  }, []);
  useEffect(() => {
    if (focus) letGo();
  }, [focus, letGo]);
  useEffect(() => {
    if (pick) letGo();
  }, [letGo, pick]);
  useEffect(() => {
    if (route) letGo();
  }, [letGo, route]);
  // What was in focus is gone, and its panel with it.
  if ((focus?.kind === 'node' && !model.nodes.has(focus.id))
    || (focus?.kind === 'user' && !model.users.some(user => user.id === focus.id))
    || (focus?.kind === 'link' && !model.links.some(link => link.key === focus.key))) {
    setFocus(null);
  }
  // So may a place or a line be, as a change to the routing is undone.
  if (graph && ((pick?.kind === 'node' && !graph.place(pick.id)) || (pick?.kind === 'line' && !graph.line(pick.key)))) {
    setPick(null);
  }

  // The rules window opens a set's way here, on the topology; the address then drops the set it asked for.
  const wanted = new URLSearchParams(location.search).get('set');
  if (wanted && (route?.kind !== 'set' || route.id !== wanted)) {
    setRoute({ id: wanted, kind: 'set' });
    setPick(null);
  }
  useEffect(() => {
    if (!wanted) return;
    void navigate({ hash: '#network-topology', pathname: location.pathname }, { replace: true, state: location.state });
  }, [location.pathname, location.state, navigate, wanted]);

  const path = useMemo<RouteFocus | null>(() => {
    if (!graph || !route) return null;
    if (route.kind === 'trace') return { ...route, walk: graph.traceOf(route.trace.matches.map(match => match.set_id)) };
    const set = model.sets.get(route.id);
    return set ? { kind: 'set', set, walk: graph.pathOf(set.id) } : null;
  }, [graph, model.sets, route]);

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
    // A touch screen's keyboard would stand over what is found.
    if (window.matchMedia('(pointer: coarse)').matches) (document.activeElement as HTMLElement | null)?.blur();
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
    const asked = {};
    askedRef.current = asked;
    try {
      const found = await client.traceNetwork(target);
      if (askedRef.current !== asked) return;
      setFocus({ kind: 'trace', trace: found });
      setRoute({ kind: 'trace', trace: found });
      setPick(null);
    } catch (reason) {
      if (askedRef.current === asked) toastFailure(t('network.trace.failed'), reason);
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

  // What else is missing is read first, so the map still opens on the whole network.
  const readPlaces = async () => {
    const missing = [network, pool, routing, tokens].filter(each => each.data === undefined);
    await Promise.all(missing.map(each => each.refetch()));
    await places.refetch();
  };
  let waiting: ReactNode = null;
  if (!located) {
    waiting = places.isError && places.data === undefined
      ? <RegionError className='flex-1' error={places.error} reload={() => void readPlaces()} title={t('network.map.loadFailed')} />
      : <SubscriptionContentState loading />;
  }

  let content: ReactNode;
  if (fleet.data === undefined) {
    content = fleet.isPending
      ? <SubscriptionContentState loading />
      : <RegionError className='flex-1' error={fleet.error} reload={() => void fleet.refetch()} title={t('nodes.loadFailed')} />;
  } else if (fleet.data.items.length === 0) {
    content = <RegionState icon={Server} title={t('network.empty')} />;
  } else if (view === 'topology' && !graph) {
    content = <SubscriptionContentState kind='rules' loading={routing.isPending} title={t('network.edit.loadFailed')} />;
  } else if (view === 'map') {
    content = (
      <NetworkMap
        dark={resolvedTheme === 'dark'}
        focus={focus}
        geo={places.data?.geo}
        model={model}
        nameOf={nameOf}
        names={names}
        network={network.data}
        onFocus={setFocus}
        onList={letGo}
        onNames={setNames}
        routing={routing.data}
        waiting={waiting}
      />
    );
  } else {
    content = (
      <>
        <TopologyView
          catalog={catalog}
          controls={topologyRef}
          draft={draft}
          graph={graph!}
          model={model}
          onPick={setPick}
          onCloseRoute={() => setRoute(null)}
          pick={pick}
          route={path}
          rules={rules.data}
          zoomRef={zoomRef}
        />
        <div className='pointer-events-none absolute inset-x-3 bottom-3 flex items-end justify-between gap-2 max-sm:inset-x-2 max-sm:bottom-2'>
          <ViewTools
            controls={topologyRef}
            trailing={<Tool label={t('network.tools.tidy')} onClick={() => topologyRef.current?.tidy()}><LayoutGrid aria-hidden='true' /></Tool>}
            zoomRef={zoomRef}
          >
            <Tool label={t('network.tools.undo')} onClick={draft.undo}><Undo2 aria-hidden='true' /></Tool>
            <Tool label={t('network.tools.redo')} onClick={draft.redo}><Redo2 aria-hidden='true' /></Tool>
          </ViewTools>
        </div>
      </>
    );
  }

  return (
    <section className='flex min-h-0 min-w-0 flex-1 flex-col gap-[var(--workspace-content-gap)] [contain:size]'>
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
          <SearchField
            label={t('network.trace.label')}
            onValueChange={(value) => {
              setSearch(value);
              if (value) return;
              letGo();
              if (route?.kind === 'trace') setRoute(null);
            }}
            value={search}
          />
        </form>
        {view === 'topology'
          ? (
              <>
                <StripDivider className='max-sm:hidden' />
                <span className='flex-1 sm:hidden' />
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
                <StripDivider className='max-sm:hidden' />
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
      <div className='relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-map-floor)]'>
        {content}
      </div>
    </section>
  );
}

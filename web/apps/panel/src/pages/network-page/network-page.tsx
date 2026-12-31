import type { FormEvent, ReactNode } from 'react';

import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { toast } from '@shared/components/ui/toast-manager';
import { useLocation, useNavigate } from 'react-router-dom';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';

import type { FleetStatus } from '@/api/api-client';

import { useTheme } from '@/theme';
import { useHashTab } from '@/hooks/use-hash-tab';
import { matchTarget } from '@/utils/traffic-target';
import { useApiClient } from '@/api/api-client-context';
import { RegionError } from '@/components/region-state';
import { SearchField } from '@/components/search-field';
import { toastFailure } from '@/components/error-notice';
import { usePageVisible } from '@/hooks/use-page-visible';
import { mergeNetworkPlaces, queries } from '@/api/queries';
import { HostRouteDialog } from '@/components/host-route-dialog';
import { useHeldQueryError } from '@/hooks/use-held-query-error';
import { affectedHosts, routedHosts } from '@/utils/host-routing';
import { StripAction, StripDivider, TitleStrip } from '@/components/title-strip';
import { SubscriptionContentState } from '@/components/subscription-content-state';
import { nodeAddress, nodeOrigin } from '@/pages/nodes-page/subscription-node-pool';

import type { Catalog } from './routing-graph';
import type { Focus, RouteFocus, TopologyPick } from './network-model';

import { NetworkMap } from './network-map';
import { useRoutingDraft } from './use-routing-draft';
import { addCard, hasMissingReferences } from './topology-workspace';
import { CLIENT, DIRECT, REJECT, RoutingGraph } from './routing-graph';
import { buildModel, linkKey, linksByLine, projectRouting, stepsOf, syncOf } from './network-model';

const TopologyView = lazy(() => import('./topology-view').then(module => ({ default: module.TopologyView })));
const VIEWS = ['map', 'topology'] as const;

/** Query structural sharing keeps the catalog stable when only telemetry changes. */
function networkFleet(fleet: FleetStatus) {
  return { ...fleet, names: fleet.items.map(({ node }) => ({ id: node.id, name: node.name })) };
}

/**
 * The network: where its parts are on a map, or how traffic flows between
 * them as cards, where its routing is edited, and where traffic to one
 * domain or address goes. The topology has a node library and the map
 * has a legend.
 */
export function NetworkPage() {
  const { t } = useTranslation();
  const client = useApiClient();
  const visible = usePageVisible();
  const [hosts, setHosts] = useState<string[]>([]);
  const location = useLocation();
  const navigate = useNavigate();
  const { resolvedTheme } = useTheme();
  const [view, selectView] = useHashTab('network-', VIEWS, 'map');
  const fleet = useQuery({ ...queries.fleetStatus(client), select: networkFleet });
  // Where traffic goes and where the network's parts are change on their own; both are read again while in view.
  const network = useQuery({
    ...queries.network(client), enabled: visible,
    refetchInterval: ({ state }) => visible && (state.data?.syncing ? 1_000 : 30_000),
  });
  const places = useQuery({
    ...queries.networkPlaces(client), enabled: visible,
    refetchInterval: ({ state }) => visible && (state.data?.geo.pending ? 3_000 : 60_000),
  });
  // The map has no place to say that one of these is missing; one that could not be read is read again on its own.
  const part = {
    enabled: visible,
    refetchInterval: ({ state }: { state: { status: string } }) => (state.status === 'error' ? 10_000 : false as const),
  };
  const pool = useQuery({ ...queries.nodes(client), ...part });
  const rules = useQuery({ ...queries.rules(client), ...part });
  const routing = useQuery({
    ...queries.routing(client), enabled: visible,
    refetchInterval: ({ state }) => state.status === 'error' ? 10_000 : 30_000,
  });
  const tokens = useQuery({ ...queries.tokens(client), ...part });
  const fleetError = useHeldQueryError(fleet);
  const networkError = useHeldQueryError(network);
  const placesError = useHeldQueryError(places);
  const routingError = useHeldQueryError(routing);
  // Only saved links have measurements. A draft-only link has nothing to poll.
  const probes = useQuery({
    ...queries.networkProbes(client), enabled: visible && !!network.data?.links.length, refetchInterval: 30_000,
  });
  // The map opens on the network as a whole, so it waits for the places and until every part was read or could not be.
  const located = places.data !== undefined
    && [network, pool, routing, tokens].every(part => part.data !== undefined || part.isFetchedAfterMount);
  const eligibleIDs = useMemo(() => new Set(network.data?.eligible_nodes), [network.data?.eligible_nodes]);
  const eligible = useMemo(() => (fleet.data?.items ?? []).filter(each => eligibleIDs.has(each.node.id)),
    [fleet.data?.items, eligibleIDs]);
  const fleetNames = fleet.data?.names;
  // The pool may retain the last known addresses of temporarily unavailable hosts.
  const entries = useMemo(() => new Set(network.data?.client_entries), [network.data?.client_entries]);
  const proxies = useMemo(() => pool.data?.items.filter(node =>
    node.origin.kind === 'source' || entries.has(node.origin.node_id!)), [entries, pool.data]);
  const catalog = useMemo<Catalog>(() => {
    const issues = new Map([
      ...routing.data?.unresolved?.missing_nodes.map(id => [id, 'missing'] as const) ?? [],
      ...routing.data?.unresolved?.unavailable.map(id => [id, 'unavailable'] as const) ?? [],
    ]);
    const included = (fleetNames ?? []).filter(node => eligibleIDs.has(node.id));
    const names = new Map(included.map(({ id, name }) => [id, { name, relayOnly: !entries.has(id) }]));
    // The fleet still knows the name of a node whose proxy entry is gone.
    for (const { id, name } of fleetNames ?? []) {
      if (issues.has(id)) names.set(id, { name, relayOnly: true });
    }
    return {
      issues,
      missingSets: new Set(routing.data?.unresolved?.missing_sets),
      fleet: names,
      imported: new Map((proxies ?? []).map(each => [
        each.id, {
          name: each.display_name, protocol: each.protocol, source: nodeOrigin(each),
          host: each.origin.node_id, sourceID: each.origin.source_id, address: nodeAddress(each),
        },
      ])),
    };
  }, [eligibleIDs, entries, fleetNames, proxies, routing.data?.unresolved]);
  const draft = useRoutingDraft(routing.data);
  const graph = useMemo(() => (draft.plan ? new RoutingGraph(draft.plan, catalog) : null), [catalog, draft.plan]);
  const preview = useMemo(() => graph && draft.dirty ? projectRouting(graph) : undefined, [graph, draft.dirty]);
  const exits = useMemo(() => {
    if (!preview || !places.data) return [];
    const known = new Set(places.data.nodes.map(node => node.node_id));
    return [...preview.targets].filter((id) => {
      const proxy = catalog.imported.get(id);
      return proxy && !proxy.host && !known.has(id);
    }).sort();
  }, [catalog.imported, places.data, preview]);
  const extra = useQuery({
    ...queries.networkExitPlaces(client, exits),
    enabled: visible && view === 'map' && exits.length > 0,
    refetchInterval: ({ state }) => {
      if (state.status === 'error') return 10_000;
      if (state.data?.geo.pending) return 3_000;
      // The panel caches a failed IP.SB lookup for one minute.
      return state.data?.geo.last_error ? 60_000 : false;
    },
  });
  useEffect(() => {
    if (extra.error) toastFailure(t('network.map.loadFailed'), extra.error);
  }, [extra.error, t]);
  // An untouched editor can include unresolved references that the effective routing rejects.
  const mapGraph = useMemo(() => !preview && routing.data?.unresolved
    ? new RoutingGraph(routing.data, catalog)
    : graph, [catalog, graph, preview, routing.data]);
  const allPlaces = useMemo(() => places.data && extra.data
    ? mergeNetworkPlaces([places.data, extra.data])
    : places.data, [places.data, extra.data]);
  const model = useMemo(() => buildModel({
    fleet: eligible, network: network.data, places: allPlaces, pool: proxies, preview,
    probes: probes.data, routing: routing.data, sets: rules.data?.sets, tokens: tokens.data,
  }), [
    allPlaces, eligible, network.data, proxies, preview,
    probes.data, routing.data, rules.data, tokens.data,
  ]);

  const [focus, setFocus] = useState<Focus | null>(null);
  const [pick, setPick] = useState<TopologyPick | null>(null);
  const [route, setRoute] = useState<{ kind: 'set'; id: string } | Extract<Focus, { kind: 'trace' }> | null>(null);
  const [names, setNames] = useState(true);
  const [search, setSearch] = useState('');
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

  // Undo can remove a card from the canvas while it still exists in the
  // library. The inspector follows what is actually drawn.
  const keep = draft.workspace?.keep;
  const drawing = useMemo(() => {
    if (!graph || !keep) return null;
    const on = graph.onSheet(keep);
    if (path) on.add(CLIENT);
    const lines = graph.drawn(on, path ? new Set([...keep, ...path.walk.places]) : keep);
    return { lines, on };
  }, [graph, keep, path]);
  if (drawing && pick && (pick.kind === 'node' ? !drawing.on.has(pick.id) : !drawing.lines.some(line => line.key === pick.key))) {
    setPick(null);
  }

  const mapFocus = useMemo<Focus | null>(() => {
    if (focus?.kind !== 'trace' || !preview || path?.kind !== 'trace') return focus;
    return { kind: 'trace', trace: { ...focus.trace, steps: stepsOf(path.walk) } };
  }, [focus, path, preview]);

  // Follow the selection on tab changes, including the browser's back and forward actions.
  const [lastView, setLastView] = useState(view);
  if (lastView !== view) {
    setLastView(view);
    if (view === 'map' && mapGraph) {
      if (route?.kind === 'trace') {
        setFocus(route);
      } else if (pick?.kind === 'node' && model.inbounds.has(pick.id)) {
        setFocus({ kind: 'node', id: model.inbounds.get(pick.id)!.origin.node_id! });
      } else if (pick?.kind === 'node' && model.nodes.has(pick.id)) {
        setFocus(pick);
      } else if (pick && (pick.kind === 'node' ? mapGraph.group(pick.id) : linksByLine(mapGraph, model.links).has(pick.key))) {
        setFocus({ kind: 'selection', pick });
      } else {
        setFocus(null);
      }
    }
  } else if (focus?.kind === 'selection' && !(focus.pick.kind === 'node' ? mapGraph?.group(focus.pick.id) : mapGraph?.line(focus.pick.key))) {
    setFocus(null);
  }

  const focusMap = useCallback((next: Focus | null) => {
    setFocus(next);
    setRoute(next?.kind === 'trace' ? next : null);
    if (next?.kind === 'node') {
      setPick({ kind: 'node', id: graph?.groupOf(next.id)?.id ?? next.id });
    } else if (next?.kind === 'link') {
      const [from, to] = next.key.split('>') as [string, string];
      setPick({ kind: 'line', key: linkKey(graph?.groupOf(from)?.id ?? from, graph?.groupOf(to)?.id ?? to) });
    } else {
      setPick(null);
    }
  }, [graph]);

  /** The map and the editor use the same group names, including renames before save. */
  const nameOf = (id: string): string => {
    if (id === CLIENT) return t('network.topology.kind.client');
    if (id === DIRECT) return t('network.topology.kind.direct');
    if (id === REJECT) return t('network.topology.kind.reject');
    return mapGraph?.group(id)?.name
      ?? model.nodes.get(id)?.name ?? catalog.fleet.get(id)?.name ?? catalog.imported.get(id)?.name ?? id;
  };

  const trace = (event: FormEvent) => {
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
        if (!drawing?.on.has(place)) draft.edit(state => addCard(state, place));
        return setPick({ id: place, kind: 'node' });
      }
    } else {
      const node = model.order.find(id => model.nodes.get(id)!.name.toLowerCase() === name);
      if (node) return focusMap({ id: node, kind: 'node' });
      const inbound = proxies?.find(each => each.origin.kind === 'inbound' && each.display_name.toLowerCase() === name);
      if (inbound) return focusMap({ id: inbound.origin.node_id!, kind: 'node' });
      const user = model.users.find(each => each.key.label.toLowerCase() === name);
      if (user) return focusMap({ id: user.id, kind: 'user' });
    }
    const target = matchTarget(text);
    if (!target) {
      toast.add({ title: t('network.trace.invalid'), type: 'error' });
      return;
    }
    void traceTarget(target);
  };

  async function traceTarget(target: string) {
    const asked = {};
    askedRef.current = asked;
    try {
      const found = await client.traceNetwork(target);
      if (askedRef.current !== asked) return;
      focusMap({ kind: 'trace', trace: found });
    } catch (reason) {
      if (askedRef.current === asked) toastFailure(t('network.trace.failed'), reason);
    } finally {
      if (askedRef.current === asked) letGo();
    }
  }

  // After a save the server's trace can differ from the draft, e.g. it can reject an unreachable hop.
  const refreshTrace = useEffectEvent(() => {
    if (route?.kind === 'trace' && !askedRef.current) void traceTarget(route.trace.target);
  });
  useEffect(() => {
    refreshTrace();
  }, [routing.data?.updated_at]);

  const save = () => {
    if (draft.saving || !draft.dirty) return;
    const empty = draft.plan?.groups.find(group => group.members.length === 0);
    if (empty) {
      toast.add({ title: t('network.edit.emptyGroup', { name: empty.name }), type: 'warning' });
      if (!drawing?.on.has(empty.id)) draft.edit(state => addCard(state, empty.id));
      setPick({ id: empty.id, kind: 'node' });
      selectView('topology');
      return;
    }
    if (draft.plan && hasMissingReferences(draft.plan, draft.unresolved)) {
      toast.add({ title: t('network.canvas.fixFirst'), type: 'warning' });
      selectView('topology');
      setPick(null);
      setRoute(null);
      return;
    }
    const affected = fleet.data && routing.data && draft.plan
      ? affectedHosts(routedHosts(fleet.data), draft.changes, [routing.data, draft.plan])
      : [];
    if (affected.length > 0) setHosts(affected);
    else draft.save();
  };

  // What else is missing is read first, so the map still opens on the whole network.
  const readPlaces = async () => {
    const missing = [network, pool, routing, tokens].filter(each => each.data === undefined);
    await Promise.all(missing.map(each => each.refetch()));
    await places.refetch();
  };
  let waiting: ReactNode = null;
  if (!located) {
    waiting = placesError && places.data === undefined
      ? <RegionError className='flex-1' error={placesError} reload={() => void readPlaces()} title={t('network.map.loadFailed')} />
      : <SubscriptionContentState loading />;
  }

  const empty = !eligible.length && !catalog.imported.size && pool.isSuccess;
  let content: ReactNode;
  if (fleet.data === undefined) {
    content = fleet.isPending && !fleetError
      ? <SubscriptionContentState loading />
      : <RegionError className='flex-1' error={fleetError} reload={() => void fleet.refetch()} title={t('nodes.loadFailed')} />;
  } else if (network.data === undefined) {
    content = network.isPending && !networkError
      ? <SubscriptionContentState loading />
      : <RegionError className='flex-1' error={networkError} reload={() => void network.refetch()} title={t('network.edit.loadFailed')} />;
  } else if (view === 'topology' && !graph) {
    content = <SubscriptionContentState kind='rules' loading={routing.isPending && !routingError} title={t('network.edit.loadFailed')} />;
  } else if (view === 'map') {
    content = (
      <NetworkMap
        dark={resolvedTheme === 'dark'}
        empty={empty ? t(fleet.data.items.length ? 'network.legend.noInbound' : 'network.empty') : undefined}
        focus={mapFocus}
        graph={mapGraph}
        geo={allPlaces?.geo}
        model={model}
        nameOf={nameOf}
        names={names}
        network={network.data}
        onFocus={focusMap}
        onList={letGo}
        onNames={setNames}
        waiting={waiting}
      />
    );
  } else {
    content = (
      <Suspense fallback={<SubscriptionContentState loading />}>
        <TopologyView
          draft={draft}
          drawing={drawing!}
          empty={empty && fleet.data.items.length ? t('network.noInbound') : undefined}
          graph={graph!}
          model={model}
          onPick={setPick}
          onCloseRoute={() => setRoute(null)}
          pick={pick}
          route={path}
          rules={rules.data}
          sync={syncOf(network.data, fleet.data.items)}
        />
      </Suspense>
    );
  }

  return (
    <section className='flex min-h-0 min-w-0 flex-1 flex-col gap-[var(--workspace-content-gap)] [contain:size]'>
      <h1 className='sr-only'>{t('nav.network')}</h1>
      <TitleStrip>
        <Tabs className='max-w-full min-w-0 flex-none' onValueChange={selectView} value={view}>
          <TabsList aria-label={t('network.views')} variant='pill'>
            {VIEWS.map(value => <TabsTrigger className='flex-none' key={value} value={value}>{t(`network.view.${value}`)}</TabsTrigger>)}
          </TabsList>
        </Tabs>
        {/* On a phone the search takes a row of its own in both views, so switching views moves nothing. */}
        <StripDivider className='max-sm:hidden' />
        <form className='flex min-w-0 flex-1 max-sm:order-last max-sm:basis-full' onSubmit={trace} role='search'>
          <SearchField
            label={t('network.trace.label')}
            onValueChange={(value) => {
              setSearch(value);
              if (value) return;
              letGo();
              if (route?.kind === 'trace') focusMap(null);
            }}
            value={search}
          />
        </form>
        {view === 'topology'
          ? draft.dirty && (
            <>
              <StripDivider className='max-sm:hidden' />
              <StripAction
                aria-busy={draft.saving || undefined}
                className='ms-auto text-primary'
                disabled={draft.saving}
                icon={<Check aria-hidden='true' data-icon='inline-start' />}
                aria-label={draft.saving ? t('network.edit.saving') : undefined}
                label={t('network.edit.save')}
                onClick={save}
              />
            </>
          )
          : preview && (
            <>
              <StripDivider className='max-sm:hidden' />
              <span className='truncate text-compact text-[var(--color-warning-text)]' role='status'>{t('network.map.preview')}</span>
            </>
          )}
      </TitleStrip>
      <div className='relative flex min-h-0 flex-1 flex-col overflow-clip rounded-[var(--radius-card)] border bg-[var(--color-map-floor)]'>
        {content}
      </div>
      {hosts.length > 0 && <HostRouteDialog apply={draft.save} close={() => setHosts([])} names={hosts} />}
    </section>
  );
}

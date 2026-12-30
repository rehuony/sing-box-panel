import type { QueryClient } from '@tanstack/react-query';

import { queryOptions } from '@tanstack/react-query';

import { listInstalledCoreArtifacts } from '@/utils/installed-core-artifacts';

import type { ApiClient, FleetStatus, NetworkPlaces, SystemStatus } from './api-client';

import { ApiRequestError } from './api-client';

type Platform = NonNullable<SystemStatus['platform']>;

/** Draft exits can span several requests. Keep their lookup status alongside the saved network's. */
export function mergeNetworkPlaces(parts: NetworkPlaces[]): NetworkPlaces {
  return {
    nodes: parts.flatMap(part => part.nodes),
    users: parts.flatMap(part => part.users),
    geo: {
      pending: parts.some(part => part.geo.pending),
      last_error: parts.find(part => part.geo.last_error)?.geo.last_error,
    },
  };
}

/** How many fleet stream frames each cache has applied, so a read can tell that one overtook it. */
const fleetStreamFrames = new WeakMap<QueryClient, number>();

/**
 * Applies a fleet stream frame to the fleet status query. A read of the
 * status that was in flight when the frame arrived is older than the frame,
 * so it keeps what the frame wrote instead of its own answer.
 */
export function applyFleetStreamFrame(cache: QueryClient, update: (current: FleetStatus | undefined) => FleetStatus) {
  fleetStreamFrames.set(cache, (fleetStreamFrames.get(cache) ?? 0) + 1);
  cache.setQueryData<FleetStatus>(['fleetStatus'], update);
}

export const queries = {
  settings: (client: ApiClient) => queryOptions({ queryKey: ['settings'], queryFn: ({ signal }) => client.getPanelSettings(signal), staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false }),
  fleetNodes: (client: ApiClient) => queryOptions({ queryKey: ['fleetNodes'], queryFn: ({ signal }) => client.listFleetNodes(signal), staleTime: 15_000 }),
  // The fleet stream drives this query. It restarts with every node whenever
  // the page shows again, so focus does not read the status as well; a stream
  // that stays down hands over to a read.
  fleetStatus: (client: ApiClient) => queryOptions({
    queryKey: ['fleetStatus'], staleTime: 5_000, refetchOnWindowFocus: false,
    queryFn: async ({ client: cache, queryKey, signal }) => {
      const frames = fleetStreamFrames.get(cache) ?? 0;
      const status = await client.getFleetStatus(signal);
      if ((fleetStreamFrames.get(cache) ?? 0) === frames) return status;
      return cache.getQueryData<FleetStatus>(queryKey) ?? status;
    },
  }),
  // Kept between visits so the settings window opens on what was last read while it reads again.
  nodeSettings: (client: ApiClient) => queryOptions({ queryKey: ['nodeSettings', client.nodeID], queryFn: ({ signal }) => client.getNodeSettings(signal), staleTime: 0, refetchOnWindowFocus: false }),
  hostNetwork: (client: ApiClient) => queryOptions({
    queryKey: ['hostNetwork', client.nodeID], queryFn: ({ signal }) => client.getHostNetwork(signal),
    staleTime: 0, retry: false, refetchInterval: ({ state }) => {
      if (!state.data) return false;
      if (state.data.pending) return 3000;
      if (state.error || !state.data.online) return 5000;
      return 15_000;
    },
  }),
  systemStatus: (client: ApiClient) => queryOptions({ queryKey: ['systemStatus'], queryFn: ({ signal }) => client.getSystemStatus(signal), staleTime: 0 }),
  systemUpdate: (client: ApiClient) => queryOptions({ queryKey: ['systemUpdate'], queryFn: ({ signal }) => client.getSystemUpdate(signal), staleTime: 0 }),
  panelBackups: (client: ApiClient) => queryOptions({ queryKey: ['panelBackups'], queryFn: ({ signal }) => client.listPanelBackups(signal), staleTime: 0 }),
  // Node-scoped reads carry the node in their key, so nodes never share data.
  coreLogFiles: (client: ApiClient) => queryOptions({ queryKey: ['coreLogFiles', client.nodeID], queryFn: ({ signal }) => client.listCoreLogFiles(signal), staleTime: 5000 }),
  runtime: (client: ApiClient) => queryOptions({ queryKey: ['runtime', client.nodeID], queryFn: ({ signal }) => client.getRuntimeStatus(signal), staleTime: 0 }),
  installed: (client: ApiClient, platform: Platform | undefined) => queryOptions({
    queryKey: ['installed', client.nodeID, platform],
    queryFn: ({ signal }) => platform ? listInstalledCoreArtifacts(client, platform, signal) : Promise.resolve([]),
    enabled: platform !== undefined, staleTime: 15_000,
  }),
  catalog: (client: ApiClient, platform: Platform | undefined) => queryOptions({
    queryKey: ['catalog', platform], enabled: platform !== undefined, staleTime: 60_000,
    queryFn: async ({ signal }) => {
      try {
        return await client.listCatalogAssets({ architecture: platform?.arch }, signal);
      } catch (error) {
        // Only an uninitialized catalog needs a remote refresh. A network or
        // authentication failure must not turn a navigation read into a write.
        if (!(error instanceof ApiRequestError) || error.code !== 'catalog_not_initialized') throw error;
        await client.refreshCatalog(false, signal);
        return client.listCatalogAssets({ architecture: platform?.arch }, signal);
      }
    },
    select: data => ({
      ...data, assets: data.assets.filter(asset => asset.os === platform?.os && asset.arch === platform.arch),
    }),
  }),
  /** Every version the catalog has an archive of, newest first, for installing on several platforms at once. */
  catalogVersions: (client: ApiClient) => queryOptions({
    queryKey: ['catalog', 'versions'], staleTime: 60_000,
    queryFn: async ({ signal }) => {
      try {
        return await client.listCatalogAssets({}, signal);
      } catch (error) {
        if (!(error instanceof ApiRequestError) || error.code !== 'catalog_not_initialized') throw error;
        await client.refreshCatalog(false, signal);
        return client.listCatalogAssets({}, signal);
      }
    },
    select: data => [...new Set(data.assets.map(asset => asset.version))]
      .sort((left, right) => right.localeCompare(left, 'en', { numeric: true })),
  }),
  /** The subscription node pool in its saved order. */
  nodes: (client: ApiClient) => queryOptions({ queryKey: ['nodes'], queryFn: ({ signal }) => client.listSubscriptionNodes(signal), staleTime: 5_000 }),
  /** The rule sets, saved as a whole. */
  rules: (client: ApiClient) => queryOptions({ queryKey: ['rules'], queryFn: ({ signal }) => client.getRules(signal), staleTime: 5_000 }),
  /** The network's routing, saved as a whole; saving rule sets may drop sets from it. */
  routing: (client: ApiClient) => queryOptions({ queryKey: ['routing'], queryFn: ({ signal }) => client.getRouting(signal), staleTime: 5_000 }),
  network: (client: ApiClient) => queryOptions({ queryKey: ['network'], queryFn: ({ signal }) => client.getNetwork(signal), staleTime: 5_000 }),
  /** Where the network's parts are; places change slowly, with the nodes' addresses and the keys' downloads. */
  networkPlaces: (client: ApiClient) => queryOptions({
    queryKey: ['network', 'places'], queryFn: ({ signal }) => client.getNetworkPlaces(signal), staleTime: 60_000,
  }),
  networkExitPlaces: (client: ApiClient, ids: string[]) => queryOptions({
    queryKey: ['network', 'places', 'exits', ids],
    queryFn: async ({ signal }) => {
      const batches: NetworkPlaces[] = [];
      for (let i = 0; i < ids.length; i += 128) {
        batches.push(await client.getNetworkPlaces(signal, ids.slice(i, i + 128)));
      }
      return mergeNetworkPlaces(batches);
    },
    staleTime: 60_000,
  }),
  /** How each entry last reached its exits; the nodes measure every 30 seconds. */
  networkProbes: (client: ApiClient) => queryOptions({
    queryKey: ['network', 'probes'], queryFn: ({ signal }) => client.getNetworkProbes(signal), staleTime: 15_000,
  }),
  /** One way of a link traced hop by hop; a trace sends some hundred datagrams, so it is kept a while. */
  networkLinkRoute: (client: ApiClient, entryNodeID: string, exitID: string, direction: 'back' | 'out') => queryOptions({
    queryKey: ['network', 'route', entryNodeID, exitID, direction],
    queryFn: ({ signal }) => client.traceNetworkLink(entryNodeID, exitID, direction, signal),
    retry: false,
    // Reopening a partial trace can try again once the lookup failure expires.
    staleTime: ({ state }) => state.data?.geo ? 60_000 : 300_000,
  }),
  /** The last day of one link's measurements, in five-minute buckets. */
  networkProbeHistory: (client: ApiClient, entryNodeID: string, exitID: string) => queryOptions({
    queryKey: ['network', 'probes', 'history', entryNodeID, exitID],
    queryFn: ({ signal }) => client.getNetworkProbeHistory(entryNodeID, exitID, signal),
    staleTime: 60_000,
  }),
  /** The one subscription configuration. */
  profile: (client: ApiClient) => queryOptions({ queryKey: ['profile'], queryFn: ({ signal }) => client.getSubscriptionProfile(signal), staleTime: 5_000 }),
  sources: (client: ApiClient) => queryOptions({
    queryKey: ['sources'], staleTime: 5_000,
    queryFn: async ({ signal }) => (await client.listSubscriptionSources(signal)).items,
  }),
  tokens: (client: ApiClient) => queryOptions({
    queryKey: ['tokens'], staleTime: 5_000,
    queryFn: async ({ signal }) => (await client.listSubscriptionTokens(signal)).items,
  }),
};

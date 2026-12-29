import { QueryClient } from '@tanstack/react-query';

import type { ApiClient } from './api-client';

import { ApiRequestError } from './api-client';

const sessions = new WeakMap<QueryClient, number>();
export function resetQuerySession(cache: QueryClient) {
  sessions.set(cache, (sessions.get(cache) ?? 0) + 1);
  cache.clear();
}

export function createQueryClient() {
  return new QueryClient({ defaultOptions: {
    queries: {
      gcTime: 300_000,
      retry: false, // The HTTP boundary retries transient GET failures once.
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    },
    mutations: { retry: false },
  } });
}

export function retryableRead(error: unknown): boolean {
  return error instanceof TypeError
    || (error instanceof ApiRequestError && [408, 429, 500, 502, 503, 504].includes(error.status));
}

type QueryRoot
  = | 'catalog' | 'coreLogFiles' | 'fleetNodes' | 'fleetStatus' | 'hostNetwork' | 'installed' | 'nodes' | 'nodeSettings'
    | 'network' | 'panelBackups' | 'preview' | 'profile' | 'routing' | 'rules' | 'runtime' | 'schema' | 'settings' | 'sources' | 'systemUpdate' | 'tokens';

// What a node runs decides which nodes run an older configuration than the panel sends.
const runtimeChange: readonly QueryRoot[] = ['runtime', 'hostNetwork', 'nodes', 'installed', 'network', 'routing', 'preview'];
const coreArtifactChange: readonly QueryRoot[] = ['installed', 'schema'];
// A pool node that goes takes its rule targets and its entry with it.
const sourceChange: readonly QueryRoot[] = ['sources', 'nodes', 'rules', 'profile', 'preview', 'network', 'routing'];
const nodeChange: readonly QueryRoot[] = ['nodes', 'preview'];
const fleetChange: readonly QueryRoot[] = ['fleetNodes', 'fleetStatus', 'nodes', 'rules', 'profile', 'preview', 'network', 'routing'];
const releaseChange: readonly QueryRoot[] = ['fleetNodes', 'fleetStatus'];

// Keyed by ApiClient method, so renaming or removing a write is a type error
// here instead of a silently skipped invalidation.
const invalidations: Partial<Record<keyof ApiClient, readonly QueryRoot[]>> = {
  startRuntime: runtimeChange,
  stopRuntime: runtimeChange,
  restartRuntime: runtimeChange,
  rollbackRuntime: runtimeChange,
  enableCore: runtimeChange,
  disableCore: runtimeChange,
  installCore: coreArtifactChange,
  importCoreArchive: coreArtifactChange,
  removeCoreArtifact: coreArtifactChange,
  refreshCatalog: ['catalog'],
  createSubscriptionSource: sourceChange,
  updateSubscriptionSource: sourceChange,
  deleteSubscriptionSource: sourceChange,
  refreshSubscriptionSource: sourceChange,
  saveRouting: ['preview', 'network'],
  saveRules: ['rules', 'preview', 'network', 'routing'],
  saveSubscriptionProfile: ['profile', 'preview'],
  resumeNetwork: ['network'],
  updateNetworkInbound: ['network'],
  updateSubscriptionNode: nodeChange,
  setSubscriptionNodeOrder: nodeChange,
  createSubscriptionToken: ['tokens'],
  deleteSubscriptionToken: ['tokens'],
  rotateSubscriptionToken: ['tokens'],
  setSubscriptionTokenEnabled: ['tokens'],
  clearCoreLog: ['coreLogFiles'],
  deleteCoreLogFile: ['coreLogFiles'],
  savePanelSettings: ['nodes', 'settings'],
  renameNode: fleetChange,
  deleteNode: fleetChange,
  changeHostNetwork: ['hostNetwork', 'fleetStatus', 'runtime'],
  saveNodeSettings: ['nodeSettings', 'fleetStatus', 'nodes', 'network', 'routing', 'preview'],
  // A node's own configuration carries the network's part in the revision it runs.
  saveConfigurationFile: ['network'],
  createPanelBackup: ['panelBackups'],
  deletePanelBackup: ['panelBackups'],
  applyPanelRestore: ['panelBackups'],
  checkSystemUpdate: ['systemUpdate'],
  startSystemUpdate: ['systemUpdate'],
  updateNode: releaseChange,
};

// A fleet batch runs the single-node commands, so it changes what they change.
const fleetCommandChange: readonly QueryRoot[] = [...runtimeChange, ...coreArtifactChange, ...releaseChange];
// Of those, what one node owns, keyed by the node after the root.
const nodeScoped: readonly QueryRoot[] = ['hostNetwork', 'installed', 'runtime'];

/**
 * A fleet batch streams its results, so this boundary cannot see it end. Its
 * reader calls this once the batch ends, however it ends: views of the fleet
 * and of the touched nodes read what the batch can have changed again.
 */
export function invalidateFleetCommand(cache: QueryClient, nodeIDs: readonly string[]): Promise<void> {
  const touched = new Set<unknown>(nodeIDs);
  return cache.invalidateQueries({
    predicate: ({ queryKey: [root, node] }) => fleetCommandChange.includes(root as QueryRoot)
      && (!nodeScoped.includes(root as QueryRoot) || touched.has(node)),
  });
}

function affectedQueries(method: string): readonly QueryRoot[] {
  return Object.hasOwn(invalidations, method) ? invalidations[method as keyof ApiClient] ?? [] : [];
}

/**
 * The provider owns this boundary for every injected client. Reads stay
 * transport-only; React queries are the sole owner of retained server data.
 */
export function withQueryInvalidation(client: ApiClient, cache: QueryClient): ApiClient {
  const methods = new Map<PropertyKey, unknown>();
  return new Proxy(client, {
    get(target, property, receiver) {
      const method = Reflect.get(target, property, receiver);
      if (typeof method !== 'function' || typeof property !== 'string') return method;
      if (methods.has(property)) return methods.get(property);
      const keys = affectedQueries(property);
      const session = ['login', 'logout'].includes(property);
      if (!keys.length && !session) return method;
      const wrapped = async (...args: unknown[]) => {
        if (session) resetQuerySession(cache);
        const epoch = sessions.get(cache) ?? 0;
        const targets = property === 'refreshCatalog' && args[0] === false ? [] : keys;
        await Promise.all(targets.map(key => cache.cancelQueries({ queryKey: [key] })));
        try {
          const result = await Reflect.apply(method, target, args);
          if ((sessions.get(cache) ?? 0) !== epoch) throw new DOMException('Session changed', 'AbortError');
          return result;
        } catch (error) {
          if (retryableRead(error) && (sessions.get(cache) ?? 0) === epoch) {
            await Promise.all(targets.map(key => cache.invalidateQueries({ queryKey: [key] })));
          }
          throw error;
        } finally {
          // Do not refetch once per item in a batch. The action owner refreshes
          // active lists once; other consumers revalidate on focus/navigation.
          if ((sessions.get(cache) ?? 0) === epoch) {
            await Promise.all(targets.map(key => cache.invalidateQueries({ queryKey: [key], refetchType: 'none' })));
          }
          if (session && (sessions.get(cache) ?? 0) === epoch) resetQuerySession(cache);
        }
      };
      methods.set(property, wrapped);
      return wrapped;
    },
  });
}

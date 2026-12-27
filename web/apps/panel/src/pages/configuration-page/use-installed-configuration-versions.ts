import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';

import type { CoreArtifact } from '@/api/api-client';

import { queries } from '@/api/queries';
import { useApiClient } from '@/api/api-client-context';
import { useRegionRetry } from '@/hooks/use-region-retry';
import { useHeldQueryError } from '@/hooks/use-held-query-error';
import { installedCoreVersions } from '@/utils/installed-core-artifacts';
import { nodePlatform, useCurrentNode } from '@/stores/current-node.store';

export function useInstalledConfigurationVersions() {
  const client = useApiClient();
  const platform = nodePlatform(useCurrentNode());
  const installed = useQuery(queries.installed(client, platform));
  const runtime = useQuery(queries.runtime(client));
  const installedError = useHeldQueryError(installed, `${client.nodeID}:${platform?.os}/${platform?.arch}`);
  const runtimeError = useHeldQueryError(runtime, client.nodeID);
  const error = installedError ?? runtimeError;
  const state = {
    status: error
      ? 'error' as const
      : (platform && installed.isPending) || runtime.isPending ? 'loading' as const : 'ready' as const,
    artifacts: installed.data ?? [],
    runtime: runtime.data ?? null,
    error,
  };
  const versions = useMemo(() => installedCoreVersions(state.artifacts), [state.artifacts]);
  const artifactsByVersion = useMemo(() => {
    const result = new Map<string, CoreArtifact>();
    state.artifacts.forEach((artifact) => {
      if (!result.has(artifact.exact_version)) result.set(artifact.exact_version, artifact);
    });
    return result;
  }, [state.artifacts]);

  // Reads again only what failed, so a retry after an outage does not refetch what already arrived.
  function retry() {
    if (installed.error) void installed.refetch();
    if (runtime.error) void runtime.refetch();
  }

  useRegionRetry(retry, state.status === 'error');
  return { ...state, artifactsByVersion, versions };
}

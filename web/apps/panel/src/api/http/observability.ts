import type { HttpApiContext } from './shared';
import type { ApiClient, CoreLogChunk, CoreLogFile,
  DashboardStreamSnapshot,
  HostNetwork,
  MetricsSnapshot,
  NodeSettings,
  NodeUpdate,
  RecentMetrics } from '../api-client';

import { ApiRequestError } from '../api-client';
import { readJSONEvents } from './event-stream';

export function createObservabilityHttpApi(context: HttpApiContext) {
  const { buildQuery, fetcher, nodeUrl, openEventStream, request, writeHeaders, writeJSONHeaders } = context;
  return {
    listCoreLogFiles(signal) {
      return request<{ items: CoreLogFile[] }>(fetcher, `${nodeUrl()}/core/logs/files`, {
        method: 'GET',
        signal,
      });
    },
    deleteCoreLogFile(file, signal) {
      return request<void>(fetcher, `${nodeUrl()}/core/logs/files${buildQuery({ file })}`, {
        method: 'DELETE',
        headers: writeHeaders(),
        signal,
      });
    },
    clearCoreLog(file, signal) {
      return request<void>(fetcher, `${nodeUrl()}/core/logs/content${buildQuery({ file })}`, {
        method: 'DELETE',
        signal,
        headers: writeHeaders(),
      });
    },
    readCoreLog(file, offset = -1, generation, signal) {
      return request<CoreLogChunk>(
        fetcher,
        `${nodeUrl()}/core/logs/content${buildQuery({ file, offset, generation: generation || undefined })}`,
        { method: 'GET', signal },
      );
    },
    async* streamCoreLog(file, offset = -1, generation, signal) {
      const response = await openEventStream(
        fetcher,
        `${nodeUrl()}/core/logs/stream${buildQuery({ file, offset, generation: generation || undefined })}`,
        { method: 'GET', signal },
      );
      yield* readJSONEvents<CoreLogChunk>(response, 'output');
    },
    async* streamMetrics(signal) {
      const response = await openEventStream(fetcher, `${nodeUrl()}/metrics/stream`, {
        method: 'GET',
        signal,
      });
      let receivedSnapshot = false;
      for await (const snapshot of readJSONEvents<{
        metrics: MetricsSnapshot;
        runtime: import('../api-client').RuntimeStatus;
      }>(response, 'metrics')) {
        receivedSnapshot = true;
        yield snapshot;
      }
      if (!receivedSnapshot && !signal?.aborted) {
        throw new ApiRequestError('The metrics stream closed before its initial snapshot.', {
          code: 'stream_invalid',
          status: 200,
        });
      }
    },
    async* streamDashboard(signal) {
      const response = await openEventStream(fetcher, `${nodeUrl()}/dashboard/stream`, {
        method: 'GET',
        signal,
      });
      let receivedSnapshot = false;
      for await (const snapshot of readJSONEvents<DashboardStreamSnapshot>(response, 'dashboard')) {
        receivedSnapshot = true;
        yield snapshot;
      }
      if (!receivedSnapshot && !signal?.aborted) {
        throw new ApiRequestError('The dashboard stream closed before its initial snapshot.', {
          code: 'stream_invalid',
          status: 200,
        });
      }
    },
    getMetrics(signal) {
      return request<MetricsSnapshot>(fetcher, `${nodeUrl()}/metrics`, {
        method: 'GET',
        signal,
      });
    },
    getRecentMetrics(signal) {
      return request<RecentMetrics>(fetcher, `${nodeUrl()}/metrics/recent`, { method: 'GET', signal });
    },
    getHostNetwork(signal) {
      return request<HostNetwork>(fetcher, `${nodeUrl()}/host-network`, { method: 'GET', signal });
    },
    previewHostNetwork(input, signal) {
      return request<HostNetwork>(fetcher, `${nodeUrl()}/host-network/preview`, {
        method: 'POST', signal, headers: writeJSONHeaders(), body: JSON.stringify(input),
      });
    },
    changeHostNetwork(action, planId, signal) {
      return request<HostNetwork>(fetcher, `${nodeUrl()}/host-network/${action}`, {
        method: 'POST', signal, headers: writeJSONHeaders(), body: JSON.stringify({ plan_id: planId }),
      });
    },
    getNodeSettings(signal) {
      return request<NodeSettings>(fetcher, `${nodeUrl()}/settings`, { method: 'GET', signal });
    },
    updateNode(signal) {
      return request<NodeUpdate>(fetcher, `${nodeUrl()}/update`, { method: 'POST', headers: writeHeaders(), signal });
    },
    saveNodeSettings(input, signal) {
      return request<NodeSettings>(fetcher, `${nodeUrl()}/settings`, {
        method: 'PUT',
        signal,
        headers: writeJSONHeaders(),
        body: JSON.stringify(input),
      });
    },
  } satisfies Partial<ApiClient>;
}

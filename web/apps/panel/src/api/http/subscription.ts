import type { HttpApiContext } from './shared';
import type {
  ApiClient,
  CreatedSubscriptionToken,
  Network,
  NetworkInbound,
  NetworkLinkRoute,
  NetworkPlaces,
  NetworkProbeHistory,
  NetworkProbes,
  NetworkTrace,
  Routing,
  RuleListEntries,
  RuleListStatus,
  RuleMatches,
  Rules,
  SubscriptionNodeDetail,
  SubscriptionNodeList,
  SubscriptionPreview,
  SubscriptionProfile,
  SubscriptionSource,
  SubscriptionSourceList,
  SubscriptionSourcePreview,
  SubscriptionToken,
  SubscriptionTokenList,
  SubscriptionTokenRotation,
} from '../api-client';

export function createSubscriptionHttpApi(context: HttpApiContext) {
  const {
    baseUrl, buildQuery, fetcher, quoteETag, request, writeHeaders, writeJSONHeaders,
  } = context;
  return {
    getRules(signal) {
      return request<Rules>(fetcher, `${baseUrl}/rules`, { method: 'GET', signal });
    },
    saveRules(input, updatedAt, signal) {
      return request<Rules>(fetcher, `${baseUrl}/rules`, {
        method: 'PUT', body: JSON.stringify(input), headers: writeJSONHeaders({ 'If-Match': quoteETag(updatedAt) }), signal,
      });
    },
    matchRule(target, signal) {
      return request<RuleMatches>(fetcher, `${baseUrl}/rules/match${buildQuery({ target })}`, { method: 'GET', signal });
    },
    getRuleListEntries(source, signal) {
      return request<RuleListEntries>(fetcher, `${baseUrl}/rules/lists/entries${buildQuery({ source })}`, { method: 'GET', signal });
    },
    async refreshRuleLists(sources, signal) {
      const result = await request<{ lists: RuleListStatus[] }>(fetcher, `${baseUrl}/rules/lists/refresh`, {
        method: 'POST', body: JSON.stringify({ sources }), headers: writeJSONHeaders(), signal,
      });
      return result.lists;
    },
    getRouting(signal) {
      return request<Routing>(fetcher, `${baseUrl}/routing`, { method: 'GET', signal });
    },
    saveRouting(input, updatedAt, signal) {
      return request<Routing>(fetcher, `${baseUrl}/routing`, {
        method: 'PUT', body: JSON.stringify(input), headers: writeJSONHeaders({ 'If-Match': quoteETag(updatedAt) }), signal,
      });
    },
    getNetwork(signal) {
      return request<Network>(fetcher, `${baseUrl}/network`, { method: 'GET', signal });
    },
    getNetworkPlaces(signal, exits) {
      const query = buildQuery({ exits: exits?.join(',') });
      return request<NetworkPlaces>(fetcher, `${baseUrl}/network/places${query}`, { method: 'GET', signal });
    },
    getNetworkProbes(signal) {
      return request<NetworkProbes>(fetcher, `${baseUrl}/network/probes`, { method: 'GET', signal });
    },
    traceNetworkLink(entryNodeID, exitID, direction, signal) {
      return request<NetworkLinkRoute>(
        fetcher, `${baseUrl}/network/route${buildQuery({ direction, entry_node_id: entryNodeID, exit_id: exitID })}`, { method: 'GET', signal },
      );
    },
    getNetworkProbeHistory(entryNodeID, exitID, signal) {
      return request<NetworkProbeHistory>(
        fetcher, `${baseUrl}/network/probes/history${buildQuery({ entry_node_id: entryNodeID, exit_id: exitID })}`, { method: 'GET', signal },
      );
    },
    traceNetwork(target, signal) {
      return request<NetworkTrace>(fetcher, `${baseUrl}/network/trace${buildQuery({ target })}`, { method: 'GET', signal });
    },
    resumeNetwork(nodeID, signal) {
      return request<void>(fetcher, `${baseUrl}/network/resume/${encodeURIComponent(nodeID)}`, {
        method: 'POST', headers: writeHeaders(), signal,
      });
    },
    updateNetworkInbound(nodeID, input, signal) {
      return request<NetworkInbound>(fetcher, `${baseUrl}/network/inbounds/${encodeURIComponent(nodeID)}`, {
        method: 'PUT', body: JSON.stringify(input), headers: writeJSONHeaders(), signal,
      });
    },
    getSubscriptionProfile(signal) {
      return request<SubscriptionProfile>(fetcher, `${baseUrl}/subscription/profile`, { method: 'GET', signal });
    },
    saveSubscriptionProfile(input, updatedAt, signal) {
      return request<SubscriptionProfile>(fetcher, `${baseUrl}/subscription/profile`, {
        method: 'PUT', body: JSON.stringify(input), headers: writeJSONHeaders({ 'If-Match': quoteETag(updatedAt) }), signal,
      });
    },
    previewSubscription(subscriptionClient, signal) {
      return request<SubscriptionPreview>(fetcher, `${baseUrl}/subscription/preview${buildQuery({ client: subscriptionClient })}`, { method: 'GET', signal });
    },
    listSubscriptionNodes(signal) {
      return request<SubscriptionNodeList>(fetcher, `${baseUrl}/subscription/nodes`, { method: 'GET', signal });
    },
    setSubscriptionNodeOrder(ids, signal) {
      return request<SubscriptionNodeList>(fetcher, `${baseUrl}/subscription/node-order`, {
        method: 'PUT', body: JSON.stringify({ ids }), headers: writeJSONHeaders(), signal,
      });
    },
    getSubscriptionNode(id, signal) {
      return request<SubscriptionNodeDetail>(fetcher, `${baseUrl}/subscription/nodes/${encodeURIComponent(id)}`, { method: 'GET', signal });
    },
    updateSubscriptionNode(id, input, updatedAt, signal) {
      return request<SubscriptionNodeDetail>(fetcher, `${baseUrl}/subscription/nodes/${encodeURIComponent(id)}`, {
        method: 'PUT', body: JSON.stringify(input), headers: writeJSONHeaders({ 'If-Match': quoteETag(updatedAt) }), signal,
      });
    },
    listSubscriptionSources(signal) {
      return request<SubscriptionSourceList>(fetcher, `${baseUrl}/subscription/sources`, { method: 'GET', signal });
    },
    setSubscriptionSourceOrder(ids, signal) {
      return request<void>(fetcher, `${baseUrl}/subscription/source-order`, {
        method: 'PUT', body: JSON.stringify({ ids }), headers: writeJSONHeaders(), signal,
      });
    },
    getSubscriptionSource(sourceID, signal) {
      return request<SubscriptionSource>(
        fetcher,
        `${baseUrl}/subscription/sources/${encodeURIComponent(sourceID)}`,
        { method: 'GET', signal },
      );
    },
    createSubscriptionSource(input, signal) {
      return request<SubscriptionSource>(fetcher, `${baseUrl}/subscription/sources`, {
        method: 'POST',
        body: JSON.stringify(input),
        headers: writeJSONHeaders(),
        signal,
      });
    },
    updateSubscriptionSource(sourceID, input, updatedAt, signal) {
      return request<SubscriptionSource>(
        fetcher,
        `${baseUrl}/subscription/sources/${encodeURIComponent(sourceID)}`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
          headers: writeJSONHeaders({ 'If-Match': quoteETag(updatedAt) }),
          signal,
        },
      );
    },
    deleteSubscriptionSource(sourceID, updatedAt, signal) {
      return request<void>(fetcher, `${baseUrl}/subscription/sources/${encodeURIComponent(sourceID)}`, {
        method: 'DELETE', headers: writeHeaders({ 'If-Match': quoteETag(updatedAt) }), signal,
      });
    },
    refreshSubscriptionSource(sourceID, signal) {
      return request<SubscriptionSource>(fetcher, `${baseUrl}/subscription/sources/${encodeURIComponent(sourceID)}/refresh`, {
        method: 'POST',
        headers: writeHeaders(),
        signal,
      });
    },
    previewSubscriptionSource(input, signal) {
      return request<SubscriptionSourcePreview>(fetcher, `${baseUrl}/subscription/sources/preview`, {
        method: 'POST', body: JSON.stringify(input), headers: writeJSONHeaders(), signal,
      });
    },
    listSubscriptionTokens(signal) {
      return request<SubscriptionTokenList>(fetcher, `${baseUrl}/subscription/tokens`, { method: 'GET', signal });
    },
    setSubscriptionTokenOrder(ids, signal) {
      return request<void>(fetcher, `${baseUrl}/subscription/token-order`, {
        method: 'PUT', body: JSON.stringify({ ids }), headers: writeJSONHeaders(), signal,
      });
    },
    getSubscriptionTokenSecret(tokenID, signal) {
      return request<{ token: string }>(fetcher, `${baseUrl}/subscription/tokens/${encodeURIComponent(tokenID)}/secret`, { method: 'GET', signal });
    },
    getSubscriptionToken(tokenID, signal) {
      return request<SubscriptionToken>(
        fetcher,
        `${baseUrl}/subscription/tokens/${encodeURIComponent(tokenID)}`,
        { method: 'GET', signal },
      );
    },
    createSubscriptionToken(input, signal) {
      return request<CreatedSubscriptionToken>(
        fetcher,
        `${baseUrl}/subscription/tokens`,
        {
          method: 'POST',
          body: JSON.stringify({
            label: input.label,
            expires_at: input.expiresAt,
            download_limit: input.downloadLimit,
          }),
          headers: writeJSONHeaders(),
          signal,
        },
      );
    },
    rotateSubscriptionToken(tokenID, expiresAt, signal) {
      return request<SubscriptionTokenRotation>(
        fetcher,
        `${baseUrl}/subscription/tokens/${encodeURIComponent(tokenID)}/rotate`,
        {
          method: 'POST',
          body: JSON.stringify({ expires_at: expiresAt }),
          headers: writeJSONHeaders(),
          signal,
        },
      );
    },
    setSubscriptionTokenEnabled(tokenID, enabled, signal) {
      return request<SubscriptionToken>(
        fetcher,
        `${baseUrl}/subscription/tokens/${encodeURIComponent(tokenID)}/${enabled ? 'enable' : 'disable'}`,
        { method: 'POST', headers: writeHeaders(), signal },
      );
    },
    deleteSubscriptionToken(tokenID, signal) {
      return request<void>(fetcher, `${baseUrl}/subscription/tokens/${encodeURIComponent(tokenID)}`, {
        method: 'DELETE',
        headers: writeHeaders(),
        signal,
      });
    },

  } satisfies Partial<ApiClient>;
}

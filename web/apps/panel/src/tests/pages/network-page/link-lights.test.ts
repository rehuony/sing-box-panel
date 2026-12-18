import { describe, expect, it } from 'vitest';

import type { Network } from '@/api/api-client';
import type { NodeStatus } from '@/utils/fleet-summary';

import { newLights } from '@/pages/network-page/link-lights';
import { buildModel } from '@/pages/network-page/network-model';
import { testMetrics, testNode } from '@/tests/api/mock-api-client';

const network: Network = {
  entries: [{
    inbound_tags: ['in'], node_id: 'hk', routes: ['de', 'us', 'jp'].map(exit => ({ kind: 'node', node_id: exit, set_id: exit })),
  }],
  inbounds: [],
  restart_required: [],
};

/** The fleet with hk's live sample at a time, carrying its traffic to each exit. */
function model(at: string, links: [string, number, number][]) {
  const live = {
    accepted: true, active_connections: 3, activation_bundle_id: 'bundle', download_bytes_per_second: 0, download_total: 0,
    links: links.map(([exit, upload, download]) => ({
      download_bytes_per_second: download, exit_id: exit, upload_bytes_per_second: upload,
    })),
    memory_bytes: 0, pid: 7, process_start_token: 'start', sampled_at: at, upload_bytes_per_second: 0, upload_total: 0,
  };
  const fleet: NodeStatus[] = ['hk', 'de', 'us', 'jp'].map(id => ({
    metrics: id === 'hk' ? { ...testMetrics, live_sample: live } : testMetrics, node: { ...testNode, id, name: id, state: 'online' },
  }));
  return buildModel({ fleet, network, places: undefined, pool: [], probes: undefined, sets: [], tokens: [] });
}

describe('link lights', () => {
  it('lights the two busiest links once per reading, each way that moved, and the focused ones in a focus', () => {
    const seen = new Map<string, string>();
    const first = model('2026-12-18T08:00:00Z', [['de', 100, 9000], ['us', 0, 0], ['jp', 4000, 0]]);
    expect(first.links.find(link => link.to === 'de')?.rate).toEqual({ at: '2026-12-18T08:00:00Z', download: 9000, upload: 100 });
    // us moved nothing and stays dark.
    expect(newLights(first, seen, null)).toEqual([
      { download: true, key: 'hk>de', upload: true },
      { download: false, key: 'hk>jp', upload: true },
    ]);
    expect(newLights(first, seen, null)).toEqual([]);

    const next = model('2026-12-18T08:00:10Z', [['de', 100, 9000], ['us', 0, 50], ['jp', 4000, 0]]);
    expect(newLights(next, seen, new Set(['hk>us']))).toEqual([{ download: true, key: 'hk>us', upload: false }]);
  });
});

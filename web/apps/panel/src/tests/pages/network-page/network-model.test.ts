import { describe, expect, it } from 'vitest';

import type { NodeStatus } from '@/utils/fleet-summary';
import type { Network, NetworkProbes, NetworkTrace } from '@/api/api-client';

import { testMetrics, testNode } from '@/tests/api/mock-api-client';
import { buildModel, sceneOf, SITE } from '@/pages/network-page/network-model';

function status(id: string, state: 'offline' | 'online'): NodeStatus {
  return { metrics: testMetrics, node: { ...testNode, id, name: id, state } };
}

const fleet = [status('hk', 'online'), status('de', 'offline'), status('idle', 'online')];

// hk reached imported once in four tries and de not at all, but de is offline anyway; jp measured nothing hk runs.
const probes: NetworkProbes = {
  items: [
    { entry_node_id: 'hk', exit_id: 'imported', measured_at: '2026-12-18T08:00:00Z', received: 3, round_trip_ms: 42.5, sent: 4, stale: false },
    { entry_node_id: 'hk', exit_id: 'de', measured_at: '2026-12-18T08:00:00Z', received: 0, sent: 4, stale: false },
    { entry_node_id: 'jp', exit_id: 'de', measured_at: '2026-12-18T08:00:00Z', received: 4, round_trip_ms: 9, sent: 4, stale: false },
  ],
};

const network: Network = {
  entries: [{
    inbound_tags: ['in'], node_id: 'hk', routes: [
      { kind: 'node', node_id: 'de', set_id: 'video' },
      { kind: 'client', set_id: 'local' },
      { kind: 'node', node_id: 'imported', set_id: 'ai' },
      { kind: 'node', node_id: 'de', set_id: 'dev' },
      { kind: 'self' },
    ],
  }],
  inbounds: [],
  restart_required: [],
};

describe('network model', () => {
  it('links each entry to the nodes it sends rule sets out of, and nowhere for what clients handle', () => {
    const model = buildModel({ fleet, network, places: undefined, pool: [], probes, sets: [], tokens: [] });
    expect(model.order).toEqual(['hk', 'de', 'idle', 'imported']);
    expect(model.links).toEqual([
      {
        broken: true, from: 'hk', key: 'hk>de', offline: true, reading: { received: 0, roundTripMs: undefined, sent: 4, stale: false },
        sets: ['video', 'dev'], to: 'de',
      },
      {
        broken: false, from: 'hk', key: 'hk>imported', offline: false, reading: { received: 3, roundTripMs: 42.5, sent: 4, stale: false },
        sets: ['ai'], to: 'imported',
      },
    ]);
    expect(model.nodes.get('hk')).toMatchObject({ entry: true, exitSets: [null] });
    expect(model.nodes.get('imported')).toMatchObject({ entry: false, exitSets: ['ai'], imported: true });
    expect(model.nodes.get('idle')).toMatchObject({ entry: false, exitSets: [] });
  });

  it('breaks a link whose latest reading opened nothing, unless the reading is old', () => {
    const items = [{ entry_node_id: 'hk', exit_id: 'imported', measured_at: '2026-12-18T08:00:00Z', received: 0, sent: 4, stale: false }];
    const fresh = buildModel({ fleet, network, places: undefined, pool: [], probes: { items }, sets: [], tokens: [] });
    expect(fresh.links.find(link => link.to === 'imported')).toMatchObject({ broken: true, offline: false });
    const probes = { items: items.map(each => ({ ...each, stale: true })) };
    const old = buildModel({ fleet, network, places: undefined, pool: [], probes, sets: [], tokens: [] });
    expect(old.links.find(link => link.to === 'imported')).toMatchObject({ broken: false, reading: { stale: true } });
  });

  it('lights the way a trace takes from each entry, out to the destination when it is placed', () => {
    const model = buildModel({ fleet, network, places: undefined, pool: [], probes, sets: [], tokens: [] });
    const trace: NetworkTrace = {
      match: { set_id: 'video', target: { kind: 'node', node_id: 'de' } },
      place: { city: { en: 'Ashburn' }, country: { en: 'United States' }, country_code: 'US', latitude: 39, longitude: -77 },
      target: 'video.example',
      ways: [
        { entry_node_id: 'hk', route: { kind: 'node', node_id: 'de', set_id: 'video' } },
        { entry_node_id: 'idle', route: { kind: 'self', set_id: 'video' } },
        { entry_node_id: 'phone', route: { kind: 'client', set_id: 'video' } },
      ],
    };
    const scene = sceneOf(model, { kind: 'trace', trace });
    expect(scene?.places).toEqual(new Set(['hk', 'de', SITE, 'idle']));
    expect(scene?.links).toEqual(new Set(['hk>de', `de>${SITE}`, `idle>${SITE}`]));
    expect(sceneOf(model, { kind: 'trace', trace: { ...trace, place: undefined } })?.links).toEqual(new Set(['hk>de']));
  });
});

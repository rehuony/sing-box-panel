import { describe, expect, it } from 'vitest';

import type { NodeStatus } from '@/utils/fleet-summary';
import type { Network, NetworkProbes, NetworkTrace, Routing } from '@/api/api-client';

import { testMetrics, testNode } from '@/tests/api/mock-api-client';
import { buildModel, sceneOf, SITE } from '@/pages/network-page/network-model';

function status(id: string, state: 'offline' | 'online'): NodeStatus {
  return { metrics: testMetrics, node: { ...testNode, id, name: id, state } };
}

const fleet = [status('hk', 'online'), status('de', 'offline'), status('jp', 'online'), status('idle', 'online')];

// The client goes through hk; hk sends video to a group of de and jp and the rest out directly.
const routing: Routing = {
  groups: [{ id: 'group_eu', kind: 'fleet', members: ['de', 'jp'], mode: 'urltest', name: 'Far' }],
  tables: [
    { lines: [], rest: 'hk', unit: 'client' },
    { lines: [{ sets: ['video'], target: 'group_eu' }], rest: 'direct', unit: 'hk' },
  ],
  updated_at: '2026-12-18T08:00:00Z',
};

const network: Network = {
  inbounds: [],
  links: [{ from: 'hk', to: 'de' }, { from: 'hk', to: 'jp', problem: 'address_unavailable' }],
  restart_required: [],
};

// hk reached de once in four tries, but de is offline anyway; jp has no way there.
const probes: NetworkProbes = {
  items: [{ entry_node_id: 'hk', exit_id: 'de', measured_at: '2026-12-18T08:00:00Z', received: 1, round_trip_ms: 42.5, sent: 4, stale: false }],
};

function build(extra: Partial<Parameters<typeof buildModel>[0]> = {}) {
  return buildModel({ fleet, network, places: undefined, pool: [], probes, routing, sets: [], tokens: [], ...extra });
}

describe('network model', () => {
  it('links nodes as the network reports, breaking those offline or without a way, and marks what the routing uses', () => {
    const model = build();
    expect(model.links).toEqual([
      { broken: true, from: 'hk', key: 'hk>de', offline: true, problem: undefined, reading: { received: 1, roundTripMs: 42.5, sent: 4, stale: false }, to: 'de' },
      { broken: true, from: 'hk', key: 'hk>jp', offline: false, problem: 'address_unavailable', to: 'jp' },
    ]);
    expect([...model.nodes.values()].filter(node => node.used).map(node => node.id)).toEqual(['hk', 'de', 'jp']);
  });

  it('breaks a link whose latest reading opened nothing, unless the reading is old', () => {
    const items = [{ entry_node_id: 'hk', exit_id: 'de', measured_at: '2026-12-18T08:00:00Z', received: 0, sent: 4, stale: false }];
    const online = fleet.map(each => ({ ...each, node: { ...each.node, state: 'online' as const } }));
    const links = [{ from: 'hk', to: 'de' }];
    const fresh = build({ fleet: online, network: { ...network, links }, probes: { items } });
    expect(fresh.links[0]).toMatchObject({ broken: true, offline: false });
    const stale = items.map(each => ({ ...each, stale: true }));
    const old = build({ fleet: online, network: { ...network, links }, probes: { items: stale } });
    expect(old.links[0]).toMatchObject({ broken: false, reading: { stale: true } });
  });

  it('lights the hops a trace takes, a group standing for its members, out to the destination where it is placed', () => {
    const model = build();
    const trace: NetworkTrace = {
      matches: [{ line: { kind: 'domain_suffix', value: 'video.example' }, set_id: 'video' }],
      place: { city: { en: 'Ashburn' }, country: { en: 'United States' }, country_code: 'US', latitude: 39, longitude: -77 },
      steps: [{ target: 'hk', unit: 'client' }, { set_id: 'video', target: 'group_eu', unit: 'hk' }],
      target: 'video.example',
    };
    const scene = sceneOf(model, routing, { kind: 'trace', trace });
    expect(scene?.places).toEqual(new Set(['hk', 'de', 'jp', SITE]));
    expect(scene?.links).toEqual(new Set(['hk>de', 'hk>jp', `de>${SITE}`, `jp>${SITE}`]));
    // Traffic hk sends out directly leaves at hk.
    const direct = { ...trace, steps: [{ target: 'hk', unit: 'client' }, { target: 'direct', unit: 'hk' }] };
    expect(sceneOf(model, routing, { kind: 'trace', trace: direct })?.links).toEqual(new Set([`hk>${SITE}`]));
  });
});

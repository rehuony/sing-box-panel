import type { NodeStatus } from '@/utils/fleet-summary';
import type {
  GeoNames,
  GeoPlace,
  Network,
  NetworkPlaces,
  NetworkProbes,
  NetworkRoute,
  NetworkTrace,
  RuleSet,
  SubscriptionNode,
  SubscriptionToken,
} from '@/api/api-client';

/** A fleet node, or an imported node an entry sends traffic out of. */
export interface NetNode {
  id: string;
  name: string;
  /** Clients enter the network here. */
  entry: boolean;
  online: boolean;
  address?: string;
  place?: GeoPlace;
  imported: boolean;
  status?: NodeStatus;
  pool?: SubscriptionNode;
  /** The rule sets that leave here, null standing for the rest of the traffic. */
  exitSets: (string | null)[];
}

/** A key's last download: where a user is. */
export interface NetUser {
  id: string;
  address: string;
  place?: GeoPlace;
  key: SubscriptionToken;
}

/** How the entry last reached the exit: a few TCP connections, as the entry measured them. */
export interface LinkReading {
  sent: number;
  /** The entry has reported no newer round for three rounds: kept, and shown as old. */
  stale: boolean;
  received: number;
  /** The median connection's time; absent when none opened. */
  roundTripMs?: number;
}

/** An entry's traffic to an exit in bytes a second, upload toward the exit, and when the entry read it. */
export interface LinkRate {
  at: string;
  upload: number;
  download: number;
}

/** A link from an entry to the node it sends some rule sets out of. */
export interface NetLink {
  to: string;
  key: string;
  from: string;
  /** Offline, or the entry's latest current reading opened no connection. */
  broken: boolean;
  /** What the entry moved to the exit and back over its latest live interval; absent while it has no reading. */
  rate?: LinkRate;
  /** One end is offline. */
  offline: boolean;
  /** Absent while the entry has not measured it: an exit it reaches over UDP or through another node. */
  reading?: LinkReading;
  /** The rule sets it carries, null standing for the rest of the traffic. */
  sets: (string | null)[];
}

export interface NetModel {
  /** Fleet nodes in the fleet's order, then imported exits. */
  order: string[];
  links: NetLink[];
  users: NetUser[];
  sets: Map<string, RuleSet>;
  nodes: Map<string, NetNode>;
}

export const userID = (keyID: string) => `key:${keyID}`;
export const SITE = 'site';
export const linkKey = (from: string, to: string) => `${from}>${to}`;

export function buildModel({ fleet, network, places, pool, probes, sets, tokens }: {
  fleet: readonly NodeStatus[];
  network: Network | undefined;
  places: NetworkPlaces | undefined;
  probes: NetworkProbes | undefined;
  pool: readonly SubscriptionNode[] | undefined;
  sets: readonly RuleSet[] | undefined;
  tokens: readonly SubscriptionToken[] | undefined;
}): NetModel {
  const placed = new Map((places?.nodes ?? []).map(each => [each.node_id, each]));
  const nodes = new Map<string, NetNode>();
  for (const status of fleet) {
    const where = placed.get(status.node.id);
    nodes.set(status.node.id, {
      address: where?.address, entry: false, exitSets: [], id: status.node.id, imported: false, name: status.node.name,
      online: status.node.state === 'online', place: where?.place, status,
    });
  }
  const byPool = new Map((pool ?? []).map(each => [each.id, each]));
  const links = new Map<string, NetLink>();
  for (const entry of network?.entries ?? []) {
    const node = nodes.get(entry.node_id);
    if (node) node.entry = true;
    for (const route of entry.routes) {
      const exit = exitOf(entry.node_id, route);
      if (exit === null) continue;
      let target = nodes.get(exit);
      if (!target) {
        const imported = byPool.get(exit);
        const where = placed.get(exit);
        target = {
          address: where?.address, entry: false, exitSets: [], id: exit, imported: true,
          name: imported?.display_name ?? exit, online: true, place: where?.place, pool: imported,
        };
        nodes.set(exit, target);
      }
      const set = route.set_id ?? null;
      if (!target.exitSets.includes(set)) target.exitSets.push(set);
      if (exit === entry.node_id) continue;
      const key = linkKey(entry.node_id, exit);
      const link = links.get(key) ?? { broken: false, from: entry.node_id, key, offline: false, sets: [], to: exit };
      if (!link.sets.includes(set)) link.sets.push(set);
      links.set(key, link);
    }
  }
  for (const probe of probes?.items ?? []) {
    const link = links.get(linkKey(probe.entry_node_id, probe.exit_id));
    if (!link) continue;
    link.reading = { received: probe.received, roundTripMs: probe.round_trip_ms, sent: probe.sent, stale: probe.stale };
  }
  for (const link of links.values()) {
    const live = nodes.get(link.from)?.status?.metrics.live_sample;
    const rate = live?.links?.find(each => each.exit_id === link.to);
    if (live && rate) {
      const { download_bytes_per_second: download, upload_bytes_per_second: upload } = rate;
      link.rate = { at: live.sampled_at, download, upload };
    }
    link.offline = !nodes.get(link.from)?.online || !nodes.get(link.to)?.online;
    link.broken = link.offline || (link.reading !== undefined && !link.reading.stale && link.reading.received === 0);
  }
  const keys = new Map((tokens ?? []).map(each => [each.id, each]));
  const users: NetUser[] = [];
  for (const each of places?.users ?? []) {
    const key = keys.get(each.key_id);
    if (key) users.push({ address: each.address, id: userID(key.id), key, place: each.place });
  }
  return {
    links: [...links.values()], nodes, order: [...nodes.keys()], users,
    sets: new Map((sets ?? []).map(each => [each.id, each])),
  };
}

/**
 * Where a route's traffic leaves: the entry itself, another node, or nowhere
 * in the network for traffic the client handles.
 */
export function exitOf(entry: string, route: NetworkRoute): string | null {
  if (route.kind === 'client') return null;
  if (route.kind === 'node' && route.node_id) return route.node_id;
  return entry;
}

/** What is in focus. */
export type Focus
  = | { kind: 'node'; id: string }
    | { kind: 'user'; id: string }
    | { kind: 'link'; key: string }
    | { kind: 'trace'; trace: NetworkTrace };

/** The places and links a focus lights up; everything else fades. */
export interface Scene {
  links: Set<string>;
  places: Set<string>;
}

export function sceneOf(model: NetModel, focus: Focus | null): Scene | null {
  if (!focus) return null;
  const scene: Scene = { links: new Set(), places: new Set() };
  if (focus.kind === 'node') {
    scene.places.add(focus.id);
    for (const link of model.links) {
      if (link.from !== focus.id && link.to !== focus.id) continue;
      scene.links.add(link.key);
      scene.places.add(link.from).add(link.to);
    }
  } else if (focus.kind === 'user') {
    scene.places.add(focus.id);
  } else if (focus.kind === 'link') {
    const link = model.links.find(each => each.key === focus.key);
    if (link) {
      scene.links.add(link.key);
      scene.places.add(link.from).add(link.to);
    }
  } else {
    for (const way of focus.trace.ways) {
      const exit = exitOf(way.entry_node_id, way.route);
      if (exit === null) continue;
      scene.places.add(way.entry_node_id).add(exit);
      if (exit !== way.entry_node_id) scene.links.add(linkKey(way.entry_node_id, exit));
      if (focus.trace.place) {
        scene.places.add(SITE);
        scene.links.add(linkKey(exit, SITE));
      }
    }
  }
  return scene;
}

/** A place's name in the interface language, falling back to English. */
export function placeName(names: GeoNames | undefined, language: string): string {
  if (!names) return '';
  return (language.startsWith('zh') ? names['zh-CN'] : undefined) ?? names.en ?? '';
}

/** The city, or the country where the city is not known. */
export function cityOf(place: GeoPlace | undefined, language: string): string {
  if (!place) return '';
  return placeName(place.city, language) || placeName(place.country, language);
}

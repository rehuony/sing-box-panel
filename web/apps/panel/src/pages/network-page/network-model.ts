import type { NodeStatus } from '@/utils/fleet-summary';
import type {
  GeoNames,
  GeoPlace,
  Network,
  NetworkLink,
  NetworkPlaces,
  NetworkProbes,
  NetworkTrace,
  Routing,
  RuleSet,
  SubscriptionNode,
  SubscriptionToken,
} from '@/api/api-client';

import type { Plan, RoutingGraph, Walk } from './routing-graph';

import { CLIENT, DIRECT, isEnd, REJECT, stubOf } from './routing-graph';

/** A fleet node, or an imported node of the pool. */
export interface NetNode {
  id: string;
  name: string;
  online: boolean;
  address?: string;
  place?: GeoPlace;
  imported: boolean;
  status?: NodeStatus;
  pool?: SubscriptionNode;
}

/** A key's last download: where a user is. */
export interface NetUser {
  id: string;
  address: string;
  place?: GeoPlace;
  key: SubscriptionToken;
}

/** How a node last reached another: a few TCP connections, as it measured them. */
export interface LinkReading {
  sent: number;
  /** The node has reported no newer round for three rounds: kept, and shown as old. */
  stale: boolean;
  received: number;
  proxyTCP?: boolean;
  proxyUDP?: boolean;
  /** The median connection's time; absent when none opened. */
  roundTripMs?: number;
}

/** A node's traffic to another in bytes a second, upload toward it, and when the node read it. */
export interface LinkRate {
  at: string;
  upload: number;
  download: number;
}

/** A fleet node's way to a node its routing sends traffic to. */
export interface NetLink {
  to: string;
  key: string;
  from: string;
  /** Offline, without a way there, or the latest current reading opened no connection. */
  broken: boolean;
  /** What the node moved there and back over its latest live interval; absent while it has no reading. */
  rate?: LinkRate;
  /** One end is offline. */
  offline: boolean;
  /** A proposed hop that the network does not report. It has no measurements. */
  preview?: boolean;
  /** Absent while the node has not measured it: a node it reaches over UDP or through another. */
  reading?: LinkReading;
  /** Why the node has no way there; that traffic leaves at the node. */
  problem?: NetworkLink['problem'];
  protocol?: Network['inbounds'][number]['protocol'];
}

export interface NetModel {
  /** Fleet nodes in the fleet's order, then imported nodes. */
  order: string[];
  links: NetLink[];
  users: NetUser[];
  sets: Map<string, RuleSet>;
  nodes: Map<string, NetNode>;
  /** Manual proxy entries share their host's one location and live readings. */
  inbounds: Map<string, SubscriptionNode>;
}

export function syncError(state: Network['pending'][string]) {
  return !['offline', 'stopped', 'dependency', 'paused'].includes(state);
}

export interface NetworkSync {
  kind: 'applying' | 'planFailed' | 'pending' | 'issues';
  nodes: { id: string; name: string; state: Network['pending'][string] }[];
}

/** Pending work can include removing routing from a node that no longer has a proxy inbound. */
export function syncOf(network: Network, fleet: readonly NodeStatus[]): NetworkSync | null {
  const states = { ...network.pending };
  for (const id of network.paused_nodes) states[id] = 'paused';
  const pending = Object.entries(states);
  if (!pending.length && network.syncing) return { kind: 'applying', nodes: [] };
  if (!pending.length && network.sync_failed) return { kind: 'planFailed', nodes: [] };
  if (!pending.length) return null;
  const names = new Map(fleet.map(({ node }) => [node.id, node.name]));
  const nodes = pending.map(([id, state]) => ({ id, name: names.get(id) ?? id, state }));
  return { kind: nodes.some(node => syncError(node.state)) ? 'issues' : 'pending', nodes };
}

export const userID = (keyID: string) => `key:${keyID}`;
export const SITE = 'site';
export const linkKey = (from: string, to: string) => `${from}>${to}`;

/** The nodes a routing names: what a unit or target stands for, a group its members. */
function nodesOf(routing: Plan | undefined, id: string, model?: NetModel): string[] {
  const group = routing?.groups.find(each => each.id === id);
  const members = (group?.members ?? [id]).filter(member => !isEnd(member));
  return model ? members.map(member => model.inbounds.get(member)?.origin.node_id ?? member) : members;
}

/** The nodes traffic from the clients reaches, as the saved routing sends it. */
function reached(routing: Routing | undefined): Set<string> {
  const seen = new Set<string>();
  const stack = [CLIENT];
  while (stack.length > 0) {
    const unit = stack.pop()!;
    const table = routing?.tables.find(each => each.unit === unit);
    const targets = table ? [...table.lines.map(line => line.target), table.rest] : [DIRECT];
    for (const target of targets) {
      if (target === DIRECT || target === REJECT || seen.has(target)) continue;
      seen.add(target);
      for (const id of nodesOf(routing, target)) seen.add(id);
      stack.push(target);
    }
  }
  for (const id of routing?.nodes ?? []) {
    for (const member of nodesOf(routing, id)) seen.add(member);
  }
  return seen;
}

/** Both views fold the same directed member links into a logical routing line. */
export function linksByLine(graph: RoutingGraph, links: readonly NetLink[]) {
  const byLine = new Map<string, NetLink[]>();
  for (const link of links) {
    const key = linkKey(graph.groupOf(link.from)?.id ?? link.from, graph.groupOf(link.to)?.id ?? link.to);
    const row = byLine.get(key);
    if (row) row.push(link);
    else byLine.set(key, [link]);
  }
  return byLine;
}

/** Expand both ends like the panel's network tables. Clients have no measured hop. */
export function projectRouting(graph: RoutingGraph) {
  const targets = new Set(graph.plan.nodes?.flatMap(id => nodesOf(graph.plan, id)));
  const links: { from: string; to: string }[] = [];
  for (const line of graph.allLines()) {
    if (line.target === DIRECT || line.target === REJECT) continue;
    for (const to of graph.group(line.target)?.members ?? [line.target]) {
      if (isEnd(to) || graph.catalog.issues?.has(to)) continue;
      targets.add(to);
      if (line.unit === CLIENT) continue;
      for (const from of graph.group(line.unit)?.members ?? [line.unit]) {
        if (graph.catalog.fleet.has(from) && !graph.catalog.issues?.has(from)) links.push({ from, to });
      }
    }
  }
  return { links, targets };
}

export function buildModel({ fleet, network, places, pool, preview, probes, routing, sets, tokens }: {
  fleet: readonly NodeStatus[];
  network: Network | undefined;
  places: NetworkPlaces | undefined;
  probes: NetworkProbes | undefined;
  pool: readonly SubscriptionNode[] | undefined;
  preview?: ReturnType<typeof projectRouting>;
  routing: Routing | undefined;
  sets: readonly RuleSet[] | undefined;
  tokens: readonly SubscriptionToken[] | undefined;
}): NetModel {
  const placed = new Map((places?.nodes ?? []).map(each => [each.node_id, each]));
  const used = preview?.targets ?? reached(routing);
  if (!preview) {
    for (const link of network?.links ?? []) used.add(link.from).add(link.to);
  }
  const nodes = new Map<string, NetNode>();
  for (const status of fleet) {
    const where = placed.get(status.node.id);
    nodes.set(status.node.id, {
      address: where?.address, id: status.node.id, imported: false, name: status.node.name,
      online: status.node.state === 'online', place: where?.place, status,
    });
  }
  const inbounds = new Map<string, SubscriptionNode>();
  for (const each of pool ?? []) {
    if (each.origin.kind === 'inbound') {
      inbounds.set(each.id, each);
      continue;
    }
    if (!used.has(each.id)) continue;
    const where = placed.get(each.id);
    nodes.set(each.id, {
      address: where?.address, id: each.id, imported: true, name: each.display_name, online: true,
      place: where?.place, pool: each,
    });
  }
  const links = new Map<string, NetLink>();
  const protocols = new Map(network?.inbounds.map(each => [each.node_id, each.protocol]));
  const reported = new Map(network?.links.map(link => [linkKey(link.from, link.to), link]));
  for (const each of preview?.links ?? reported.values()) {
    if (!nodes.has(each.from) || !nodes.has(each.to)) continue;
    const key = linkKey(each.from, each.to);
    const saved = reported.get(key);
    links.set(key, {
      broken: false, from: each.from, key, offline: false, problem: saved?.problem, to: each.to,
      ...(saved ? { protocol: protocols.get(each.to) } : { preview: true }),
    });
  }
  // Probes describe the applied revision. A pending edit may have
  // changed credentials, protocol or destination without changing IDs.
  const pending = new Set([...Object.keys(network?.pending ?? {}), ...(network?.paused_nodes ?? [])]);
  for (const probe of probes?.items ?? []) {
    const link = links.get(linkKey(probe.entry_node_id, probe.exit_id));
    if (!link || link.preview || pending.has(link.from) || pending.has(link.to)) continue;
    link.reading = {
      received: probe.received, roundTripMs: probe.round_trip_ms, sent: probe.sent, stale: probe.stale,
      proxyTCP: probe.proxy_tcp, proxyUDP: probe.proxy_udp,
    };
  }
  for (const link of links.values()) {
    const live = link.preview ? undefined : nodes.get(link.from)?.status?.metrics.live_sample;
    const rate = live?.links?.find(each => each.exit_id === link.to);
    if (live && rate) {
      const { download_bytes_per_second: download, upload_bytes_per_second: upload } = rate;
      link.rate = { at: live.sampled_at, download, upload };
    }
    link.offline = !nodes.get(link.from)?.online || !nodes.get(link.to)?.online;
    link.broken = link.offline || link.problem !== undefined
      || (link.reading !== undefined && !link.reading.stale
        && (link.reading.received === 0 || link.reading.proxyTCP === false || link.reading.proxyUDP === false));
  }
  const keys = new Map((tokens ?? []).map(each => [each.id, each]));
  const users: NetUser[] = [];
  for (const each of places?.users ?? []) {
    const key = keys.get(each.key_id);
    if (key) users.push({ address: each.address, id: userID(key.id), key, place: each.place });
  }
  return {
    inbounds, links: [...links.values()], nodes, order: [...nodes.keys()], users,
    sets: new Map((sets ?? []).map(each => [each.id, each])),
  };
}

/** What is in focus on the map. */
export type Focus
  = | { kind: 'node'; id: string }
    // A selection carried over from the topology lights the map without opening a panel.
    | { kind: 'selection'; pick: TopologyPick }
    | { kind: 'user'; id: string }
    // A link opened from a list is shown whole, whatever the map was zoomed in on.
    | { kind: 'link'; key: string; whole?: boolean }
    | { kind: 'trace'; trace: NetworkTrace };

/** What is open on the topology: a place, or a line, whose panel shows. */
export type TopologyPick = { kind: 'node'; id: string } | { kind: 'line'; key: string };

/** The same path lights the sheet and supplies the panel's hops. */
export type RouteFocus = { walk: Walk } & ({ kind: 'set'; set: RuleSet } | { kind: 'trace'; trace: NetworkTrace });

/** Reuse the server's rule matches and destination, resolving each hop in the editor. */
export function stepsOf(walk: Walk): NetworkTrace['steps'] {
  return (walk.routes[0] ?? []).slice(1).map(stop => ({
    unit: stop.from!, set_id: stop.set, target: stubOf(stop.id)?.end ?? stop.id,
  }));
}

/** The places and links a focus lights up; everything else fades. */
export interface Scene {
  links: Set<string>;
  places: Set<string>;
}

/**
 * The places and links a trace passes on the map: every hop between fleet
 * nodes, a group standing for its members, then out to the destination
 * where it is placed and the last node sends the traffic out directly.
 */
function traceScene(model: NetModel, routing: Plan | undefined, trace: NetworkTrace): Scene {
  const scene: Scene = { links: new Set(), places: new Set() };
  const last = trace.steps.at(-1);
  for (const step of trace.steps) {
    const from = step.unit === CLIENT ? [] : nodesOf(routing, step.unit, model);
    const to = nodesOf(routing, step.target, model);
    for (const id of [...from, ...to]) {
      if (model.nodes.has(id)) scene.places.add(id);
    }
    for (const a of from) {
      for (const b of to) {
        if (model.links.some(link => link.key === linkKey(a, b))) scene.links.add(linkKey(a, b));
      }
    }
  }
  if (trace.place && last && last.target !== REJECT) {
    let exits = nodesOf(routing, last.target, model);
    if (last.target === DIRECT) exits = last.unit === CLIENT ? [] : nodesOf(routing, last.unit, model);
    for (const exit of exits) {
      if (!model.nodes.has(exit)) continue;
      scene.places.add(SITE);
      scene.links.add(linkKey(exit, SITE));
    }
  }
  return scene;
}

function sceneWith(links: readonly NetLink[], places: Iterable<string> = []): Scene {
  return {
    links: new Set(links.map(link => link.key)),
    places: new Set([...places, ...links.flatMap(link => [link.from, link.to])]),
  };
}

/** Some nodes, the links that start or end at them, and what those lead to. */
export function sceneAround(model: NetModel, ids: ReadonlySet<string>): Scene {
  return sceneWith(model.links.filter(link => ids.has(link.from) || ids.has(link.to)), ids);
}

/** Some links and their ends. */
export function sceneAlong(model: NetModel, keys: ReadonlySet<string>): Scene {
  return sceneWith(model.links.filter(link => keys.has(link.key)));
}

/** What a focus lights up, or nothing for a user, who has no line on the map, and a node with no place and no links. */
export function sceneOf(model: NetModel, routing: Plan | undefined, focus: Focus | null): Scene | null {
  if (!focus || focus.kind === 'user') return null;
  if (focus.kind === 'selection') {
    if (focus.pick.kind === 'node') {
      const members = nodesOf(routing, focus.pick.id, model).filter(id => model.nodes.has(id));
      const scene = sceneAround(model, new Set(members));
      return members.some(id => model.nodes.get(id)?.place) || scene.links.size ? scene : null;
    }
    const [unit, target] = focus.pick.key.split('>') as [string, string];
    const from = new Set(nodesOf(routing, unit, model));
    const to = new Set(nodesOf(routing, target, model));
    const places = [...from, ...to].filter(id => model.nodes.has(id));
    if (!places.some(id => model.nodes.get(id)?.place)) return null;
    return sceneWith(model.links.filter(link => from.has(link.from) && to.has(link.to)), places);
  }
  if (focus.kind === 'trace') return traceScene(model, routing, focus.trace);
  if (focus.kind === 'link') return sceneAlong(model, new Set([focus.key]));
  const scene = sceneAround(model, new Set([focus.id]));
  return model.nodes.get(focus.id)?.place || scene.links.size > 0 ? scene : null;
}

/** A place's name in the interface language, falling back to English. */
function placeName(names: GeoNames | undefined, language: string): string {
  if (!names) return '';
  return (language.startsWith('zh') ? names['zh-CN'] : undefined) ?? names.en ?? '';
}

/** The city, or the country where the city is not known. */
export function cityOf(place: GeoPlace | undefined, language: string): string {
  if (!place) return '';
  return placeName(place.city, language) || placeName(place.country, language);
}

/** The city and its country, said once where they share a name, as in Singapore. */
export function placeOf(place: GeoPlace, language: string): string {
  return [...new Set([placeName(place.city, language), placeName(place.country, language)])].filter(Boolean).join(', ');
}

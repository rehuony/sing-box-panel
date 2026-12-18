import type { Network, NetworkRoute, RuleException, RuleTarget } from '@/api/api-client';

import { sameExceptions, sameTarget } from './use-rules-draft';

/** Where one entry sends a target's traffic. */
export interface Way {
  /** The node it leaves at, or the node the entry has no way to. */
  node?: string;
  /** It leaves at the target's backup. */
  backup?: boolean;
  problem?: NetworkRoute['problem'];
  kind: 'block' | 'direct' | 'self' | 'node' | 'unreachable';
}

/** A set's routing as saved and as drafted; the rest of the traffic has no ID and no exceptions. */
export interface Routing {
  id?: string;
  target: RuleTarget;
  exceptions: readonly RuleException[];
}

/** The target an entry follows: its exception, or the set's own. */
export function targetAt(routing: Routing, entry: string): RuleTarget {
  return routing.exceptions.find(each => each.entry_node_id === entry)?.target ?? routing.target;
}

function savedRoute(network: Network | undefined, entry: string, id: string | undefined): NetworkRoute | undefined {
  return network?.entries.find(each => each.node_id === entry)?.routes.find(route => route.set_id === id);
}

/**
 * Where entry sends the routing's traffic: as drafted, with what the panel
 * found once the draft is what it saved, a node the entry has no way to or a
 * backup it turned to.
 */
export function wayAt(
  entry: string,
  draft: Routing,
  saved: Routing | undefined,
  network: Network | undefined,
): Way {
  const target = targetAt(draft, entry);
  if (target.kind === 'block' || target.kind === 'direct') return { kind: target.kind };
  const planned: Way = target.kind === 'auto' || target.node_id === entry
    ? { kind: 'self' }
    : { kind: 'node', node: target.node_id };
  const unchanged = saved !== undefined && sameTarget(saved.target, draft.target)
    && sameExceptions(saved.exceptions, draft.exceptions);
  const route = unchanged ? savedRoute(network, entry, saved.id) : undefined;
  if (route?.kind === 'unreachable') return { kind: 'unreachable', node: route.node_id, problem: route.problem };
  if (route?.kind === 'node' && route.backup) return { kind: 'node', node: route.node_id, backup: true };
  return planned;
}

/** What goes wrong for a saved set at some entry: no way to its node, or its backup in use. */
export function trouble(
  draft: Routing,
  saved: Routing | undefined,
  network: Network | undefined,
): 'unreachable' | 'backup' | null {
  if (!network) return null;
  const ways = network.entries.map(entry => wayAt(entry.node_id, draft, saved, network));
  if (ways.some(way => way.kind === 'unreachable')) return 'unreachable';
  return ways.some(way => way.backup) ? 'backup' : null;
}

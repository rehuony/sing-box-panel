import type { FleetStatus, SubscriptionNode } from '@/api/api-client';

/** A node a rule set's traffic can leave the network at. */
export interface TargetNode {
  id: string;
  name: string;
  /** What tells it apart in a list: an imported node's protocol. */
  detail: string;
}

/** The nodes targets name: the fleet's machines, then the imported nodes. */
export interface TargetNodes {
  own: TargetNode[];
  imported: TargetNode[];
  byID: ReadonlyMap<string, TargetNode>;
}

export function targetNodes(fleet: FleetStatus['items'], pool: readonly SubscriptionNode[]): TargetNodes {
  const own = fleet.map(({ node }) => ({ id: node.id, name: node.name, detail: '' }));
  const imported = pool
    .filter(node => node.origin.kind !== 'inbound')
    .map(node => ({ id: node.id, name: node.display_name, detail: node.protocol }));
  return { own, imported, byID: new Map([...own, ...imported].map(node => [node.id, node])) };
}

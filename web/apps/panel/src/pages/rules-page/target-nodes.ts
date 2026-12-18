import type { SubscriptionNode } from '@/api/api-client';

/** The pool's nodes as targets: the fleet's inbounds, then the imported ones. */
export interface TargetNodes {
  own: SubscriptionNode[];
  imported: SubscriptionNode[];
  byID: ReadonlyMap<string, SubscriptionNode>;
}

export function targetNodes(pool: readonly SubscriptionNode[]): TargetNodes {
  return {
    own: pool.filter(node => node.origin.kind === 'inbound'),
    imported: pool.filter(node => node.origin.kind !== 'inbound'),
    byID: new Map(pool.map(node => [node.id, node])),
  };
}

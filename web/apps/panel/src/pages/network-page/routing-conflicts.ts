import type { SetMatches } from '@/utils/rule-overlaps';
import type { RuleListStatus, RuleSet } from '@/api/api-client';

import { shadowed } from '@/utils/rule-overlaps';

import type { RoutingGraph } from './routing-graph';

/** On one unit, entries of a set that a set on an earlier line, which goes elsewhere, takes first. */
export interface Conflict {
  /** The earlier set. */
  by: string;
  /** Where the earlier set's line goes, as drawn. */
  to: string;
  set: string;
  /** The line the set is on. */
  line: string;
  unit: string;
  count: number;
  /** Nearly all of the set's entries go elsewhere. */
  full: boolean;
}

/** How many entries a set holds: its own lines, and each list it names as last downloaded. */
export function totalOf(set: RuleSet, lists: ReadonlyMap<string, RuleListStatus>): number {
  let total = 0;
  for (const line of set.lines) total += line.kind === 'list' ? lists.get(line.value)?.entry_count ?? 0 : 1;
  return total;
}

/**
 * Where a set on a later line loses entries to a set on an earlier line of
 * the same unit: traffic is tried from the top, so those entries go where
 * the earlier line goes. Each pair of sets is counted once.
 */
export function conflictsOf(
  graph: RoutingGraph,
  matches: ReadonlyMap<string, SetMatches>,
  totals: ReadonlyMap<string, number>,
): Conflict[] {
  const counts = new Map<string, number>();
  const count = (set: string, by: string) => {
    const key = `${set}>${by}`;
    if (!counts.has(key)) {
      const a = matches.get(set);
      const b = matches.get(by);
      counts.set(key, a && b ? shadowed(a, b) : 0);
    }
    return counts.get(key)!;
  };
  const out: Conflict[] = [];
  for (const place of graph.places()) {
    const order = graph.ruled(place.id).flatMap(line => line.sets.map(set => ({ line, set })));
    order.forEach(({ line, set }, j) => {
      for (let i = 0; i < j; i++) {
        const earlier = order[i]!;
        if (earlier.line === line) continue;
        const n = count(set, earlier.set);
        if (n === 0) continue;
        const full = n >= 0.9 * (totals.get(set) ?? n);
        out.push({ by: earlier.set, count: n, full, line: line.key, set, to: earlier.line.to, unit: place.id });
      }
    });
  }
  return out;
}

/** The conflict that loses the most entries, among those that match. */
export function worst(conflicts: readonly Conflict[], match: (conflict: Conflict) => boolean): Conflict | undefined {
  return conflicts.filter(match).sort((a, b) => b.count - a.count)[0];
}

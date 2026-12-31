import type { Routing } from '@/api/api-client';

import type { Line, Plan } from './routing-graph';
import type { Positions } from './topology-layout';

import { CLIENT, REJECT, removedRest, RoutingGraph, stubOf, tidyPlan } from './routing-graph';

/** One history entry, including cards that are not part of a saved route. */
export interface Workspace {
  plan: Plan;
  cleanup: string[];
  kept: Positions | null;
  /** Only the client and loose terminal cards are local to the editor. */
  keep: ReadonlySet<string>;
}

export interface Placement {
  include?: string[];
  positions?: Positions | null;
  remove?: ReadonlySet<string>;
}

export function place(current: Workspace, { include = [], remove, positions = current.kept }: Placement): Workspace {
  const keep = new Set(current.keep);
  const nodes = new Set(current.plan.nodes);
  for (const id of include) {
    if (id === CLIENT || stubOf(id)) keep.add(id);
    else nodes.add(id);
  }
  if (remove?.size) {
    for (const id of remove) {
      keep.delete(id);
      nodes.delete(id);
    }
    if (positions) positions = new Map([...positions].filter(([id]) => !remove.has(id)));
  }
  const previous = current.plan.nodes ?? [];
  const plan = nodes.size === previous.length && previous.every(id => nodes.has(id))
    ? current.plan
    : { ...current.plan, nodes: [...nodes] };
  return { ...current, plan, keep, kept: positions };
}

export function addCard(current: Workspace, id: string): Workspace {
  if (current.keep.has(id)) return current;
  return place(current, { include: [id] });
}

/**
 * Explicit deletion follows the inspector's unlink semantics. Removing a card
 * never deletes a real node or dismantles a reusable group in the library.
 */
export function deleteSelection(
  current: Workspace, nodes: ReadonlySet<string>, edges: ReadonlySet<string>, lines: readonly Line[],
): Workspace {
  const remove = new Set(nodes);
  const cuts = new Map<string, Set<string>>();
  for (const line of lines) {
    if (!nodes.has(line.unit) && !nodes.has(line.to) && !edges.has(line.key)) continue;
    if (stubOf(line.to)) remove.add(line.to);
    const targets = cuts.get(line.unit) ?? new Set<string>();
    targets.add(line.target);
    cuts.set(line.unit, targets);
  }
  const groups = current.plan.groups.filter(group => !nodes.has(group.id) || group.members.length > 0);
  const tables = current.plan.tables.filter(table => !nodes.has(table.unit)).map((table) => {
    const targets = cuts.get(table.unit);
    if (!targets) return table;
    return {
      unit: table.unit,
      lines: table.lines.filter(line => !targets.has(line.target)),
      rest: targets.has(table.rest) ? removedRest(table.rest) : table.rest,
    };
  });
  const plan = tidyPlan({ ...current.plan, groups, tables });
  return place({ ...current, plan }, { include: [...cuts.keys()], remove });
}

export function hasMissingReferences(plan: Plan, refs: Routing['unresolved']) {
  if (!refs) return false;
  const missing = new Set(refs.missing_nodes);
  const missingSets = new Set(refs.missing_sets);
  return plan.nodes?.some(id => missing.has(id))
    || plan.groups.some(group => group.members.some(id => missing.has(id)))
    || plan.tables.some(table => missing.has(table.unit) || missing.has(table.rest)
      || table.lines.some(line => missing.has(line.target) || line.sets.some(id => missingSets.has(id))));
}

/**
 * Missing targets retain the exact fail-closed result used by the runtime.
 * Only the server can distinguish an invalid reference from a temporary outage.
 */
export function cleanWorkspace(
  current: Workspace, graph: RoutingGraph, refs: Routing['unresolved'],
) {
  const missing = new Set(refs?.missing_nodes);
  const missingSets = new Set(refs?.missing_sets);
  const invalid = new Set<string>();
  const removedSets = new Set<string>();
  const groups = current.plan.groups.flatMap((group) => {
    const members = group.members.filter((id) => {
      if (!missing.has(id)) return true;
      invalid.add(id);
      return false;
    });
    if (members.length > 0) return [{ ...group, members }];
    missing.add(group.id);
    invalid.add(group.id);
    return [];
  });
  const target = (id: string) => {
    if (!missing.has(id)) return id;
    invalid.add(id);
    return REJECT;
  };
  const tables = current.plan.tables.flatMap((table) => {
    if (missing.has(table.unit)) {
      invalid.add(table.unit);
      return [];
    }
    const lines = table.lines.map(line => ({
      target: target(line.target),
      sets: line.sets.filter((id) => {
        if (!missingSets.has(id)) return true;
        removedSets.add(id);
        return false;
      }),
    }));
    return [{ unit: table.unit, lines, rest: target(table.rest) }];
  });
  for (const id of current.plan.nodes ?? []) {
    if (missing.has(id)) invalid.add(id);
  }
  const plan = invalid.size || removedSets.size ? tidyPlan({ ...current.plan, groups, tables }) : current.plan;
  const guard = [...refs?.missing_nodes ?? [], ...refs?.missing_sets ?? []]
    .filter(id => invalid.has(id) || removedSets.has(id));
  const next = new RoutingGraph(plan, graph.catalog);
  // Only degree-zero cards are islands. A managed source has its own ingress
  // even when the client does not reach that component.
  const on = next.onSheet(current.keep);
  const lines = next.drawn(on, current.keep);
  const connected = new Set(lines.flatMap(line => [line.unit, line.to]));
  const remove = new Set(invalid);
  let islands = 0;
  for (const id of [...current.keep, ...plan.nodes ?? []]) {
    if (connected.has(id) || invalid.has(id) || graph.catalog.issues?.get(id) === 'unavailable') continue;
    remove.add(id);
    if (on.has(id)) islands++;
  }
  const before = graph.drawn(graph.onSheet(current.keep), current.keep);
  const remaining = new Map(lines.map(line => [line.key, line]));
  const affected = before.filter((line) => {
    const after = remaining.get(line.key);
    if (!after && stubOf(line.to)) remove.add(line.to);
    return !after || line.sets.some(id => removedSets.has(id));
  }).length;
  return {
    affected, islands, invalid: invalid.size, sets: removedSets.size,
    workspace: place({ ...current, plan, cleanup: [...current.cleanup, ...guard] }, { remove }),
  };
}

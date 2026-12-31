import { useTranslation } from 'react-i18next';
import { toast } from '@shared/components/ui/toast-manager';
import { useDeferredValue, useMemo, useRef, useState } from 'react';

import type { Rules } from '@/api/api-client';

import { useRuleSetMatches } from '@/hooks/use-rule-set-matches';

import type { MenuEntry } from './topology-menu';
import type { Placement } from './topology-workspace';
import type { RoutingDraft } from './use-routing-draft';
import type { Line, Place, Plan } from './routing-graph';
import type { Positions, Sheet } from './topology-layout';
import type { NetModel, TopologyPick } from './network-model';

import { place } from './topology-workspace';
import { conflictsOf, totalOf } from './routing-conflicts';
import { usePlaceMeta, usePlaceName } from './topology-names';
import { ArrowIcon, GroupIcon, PlaceMark, RestIcon, SetIcon } from './routing-icons';
import {
  CLIENT,
  DIRECT,
  dropSet,
  groupNodes,
  isEnd,
  leave,
  memberID,
  moveLine,
  newCardID,
  newGroupID,
  REJECT,
  reorderLine,
  routeSet,
  RoutingGraph,
  setRest,
  stubID,
  stubOf,
  ungroup,
  unlink,
} from './routing-graph';

/** A menu open on the sheet, at its anchor, and what picking an option does. */
interface MenuState {
  id: number;
  label?: string;
  value?: string;
  anchor: Element;
  entries: MenuEntry[];
  align?: 'start' | 'end';
  checked?: ReadonlySet<string>;
  onPick: (value: string) => void;
}

const NEW_GROUP = '+group';
const REST = '*';

/** The editing a panel or a menu asks of the sheet. */
export interface TopologyActions {
  model: NetModel;
  graph: RoutingGraph;
  closeRoute: () => void;
  apply: (plan: Plan) => void;
  unlink: (line: Line) => void;
  ungroup: (group: string) => void;
  totals: ReadonlyMap<string, number>;
  conflicts: ReturnType<typeof conflictsOf>;
  pick: (pick: TopologyPick | null) => void;
  dropSet: (unit: string, set: string) => void;
  addSet: (anchor: Element, line: Line) => void;
  leave: (group: string, member: string) => void;
  joinMenu: (anchor: Element, id: string) => void;
  setRest: (unit: string, target: string) => void;
  addMember: (anchor: Element, group: string) => void;
  reorder: (unit: string, from: number, to: number) => void;
  addLine: (anchor: Element, unit: string, value: string) => void;
  /** Sends a line elsewhere; what follows it goes on showing it there. */
  moveLine: (line: Line, target: string, follow?: boolean) => void;
  /** Opens a menu at an element. */
  menu: (anchor: Element, menu: Omit<MenuState, 'id' | 'anchor'>) => void;
}

export function useTopologyActions({ draft, graph, model, onCloseRoute, onPick, positions, rules, sheet }: {
  draft: RoutingDraft;
  graph: RoutingGraph;
  model: NetModel;
  onCloseRoute: () => void;
  onPick: (pick: TopologyPick | null) => void;
  positions: Positions;
  rules: Rules | undefined;
  sheet: Sheet;
}) {
  const { t } = useTranslation();
  const placeName = usePlaceName();
  const metaOf = usePlaceMeta();
  const { catalog } = graph;
  const { kept } = draft.workspace!;
  const { on } = sheet;
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuIDRef = useRef(0);

  // What the rule sets hold, for the conflicts between lines of one place.
  const sets = useMemo(() => rules?.sets ?? [], [rules]);
  const statuses = useMemo(() => new Map((rules?.lists ?? []).map(list => [list.source, list])), [rules]);
  const totals = useMemo(() => new Map(sets.map(set => [set.id, totalOf(set, statuses)])), [sets, statuses]);
  // Only units with two or more nonempty rule lines need the lists themselves.
  const competing = useMemo(() => graph.plan.tables
    .map(({ unit }) => graph.ruled(unit).filter(line => line.sets.some(id => totals.get(id))))
    .filter(lines => lines.length > 1), [graph, totals]);
  const keyed = useMemo(() => {
    const ids = new Set(competing.flatMap(lines => lines.flatMap(line => line.sets)));
    return sets.filter(set => ids.has(set.id)).map(set => ({ key: set.id, lines: set.lines }));
  }, [competing, sets]);
  const { matches } = useRuleSetMatches(keyed, statuses, true);
  const settledMatches = useDeferredValue(matches);
  const conflicts = useMemo(() => conflictsOf(competing, settledMatches, totals), [competing, settledMatches, totals]);
  const nameOf = (id: string) => placeName(graph, id);
  const nextGroupName = () => {
    const names = new Set(graph.plan.groups.map(group => group.name.toLowerCase()));
    let index = graph.plan.groups.length + 1;
    while (names.has(t('network.topology.groupName', { index }).toLowerCase())) index++;
    return t('network.topology.groupName', { index });
  };

  const commit = (next: Plan, changes?: Placement) => {
    if (next === graph.plan && !changes) return true;
    if (next.groups.length > 64 || next.groups.some(group => group.members.length > 64)) {
      toast.add({ title: t('network.canvas.groupLimit'), type: 'warning' });
      return false;
    }
    if (next.groups.some(group => group.mode === 'urltest' && group.members.includes(REJECT))) {
      toast.add({ title: t('network.topology.rejectSelect'), type: 'warning' });
      return false;
    }
    const candidate = new RoutingGraph(next, catalog);
    const previousHosts = graph.clientHosts();
    if ([...candidate.clientHosts()].some(id => !previousHosts.has(id))) {
      toast.add({ title: t('network.topology.why.entry'), type: 'warning' });
      return false;
    }
    const lines = candidate.allLines();
    if (lines.some(line => line.unit !== CLIENT && candidate.clientOnly(line.target))) {
      toast.add({ title: t('network.topology.why.inbound'), type: 'warning' });
      return false;
    }
    if (!candidate.acyclic()) {
      toast.add({ title: t('network.topology.why.loop'), type: 'warning' });
      return false;
    }
    // A change and all of its visual consequences are one undo step.
    const remaining = new Set(next.tables.map(table => table.unit));
    const include = graph.plan.tables.filter(table => !remaining.has(table.unit)).map(table => table.unit);
    // Picking a destination from the panel also places it on the canvas.
    for (const line of lines) {
      if (!isEnd(line.target) && !on.has(line.target)) include.push(line.target);
    }
    draft.edit(current => place({ ...current, plan: next }, {
      ...changes, include: [...include, ...changes?.include ?? []],
    }));
    return true;
  };
  const openLine = (next: Plan, key: string) => {
    const line = new RoutingGraph(next, catalog).line(key);
    onPick(!line ? null : line.quiet ? { id: line.unit, kind: 'node' } : { key, kind: 'line' });
  };

  // A loose terminal gets a stable source-scoped ID when a rule binds it.
  const bindTarget = (unit: string, id: string, next: Plan) => {
    const end = stubOf(id)?.end;
    if (!end || !on.has(id)) return commit(next);
    const bound = stubID(unit, end);
    return commit(next, {
      remove: new Set([id]), include: [unit, bound],
      positions: new Map(positions).set(bound, positions.get(id)!),
    });
  };

  /** Where a set's traffic goes from a unit now: on this line, another, the rest, or nowhere near. */
  const setTrail = (unit: string, set: string, to: string): string => {
    const line = graph.ruled(unit).find(each => each.sets.includes(set));
    if (line && line.to === to) return t('network.topology.onThisLine');
    if (line) return `→ ${nameOf(line.to)}`;
    return unit === CLIENT || graph.pathOf(set).places.has(unit) ? t('network.topology.rest') : t('network.topology.unreachableHere');
  };
  const setEntries = (unit: string, to: string, rest: boolean): MenuEntry[] => {
    const table = graph.lines(unit);
    const restLine = table.find(line => line.rest);
    return [
      ...sets.map((set) => {
        return { icon: <SetIcon icon={set.icon} />, label: set.name, trail: setTrail(unit, set.id, to), value: set.id };
      }),
      ...(sets.length ? [{ separator: true as const }] : []),
      {
        icon: <RestIcon />,
        label: t(graph.ruled(unit).length > 0 ? 'network.topology.restTraffic' : 'network.topology.allTraffic'),
        trail: rest || restLine?.to === to ? t('network.topology.onThisLine') : `→ ${nameOf(restLine?.to ?? DIRECT)}`,
        value: REST,
      },
    ];
  };

  const openMenu = (anchor: Element, spec: Omit<MenuState, 'id' | 'anchor'>) => {
    menuIDRef.current += 1;
    setMenu({ ...spec, anchor, id: menuIDRef.current });
  };

  /** A new line carries one rule set, or the rest, picked as it is drawn. */
  const lineMenu = (anchor: Element, unit: string, id: string) => {
    const target = stubOf(id)?.end ?? id;
    const to = graph.drawnTo(unit, target);
    openMenu(anchor, {
      entries: [{ head: `${nameOf(unit)} → ${nameOf(target)}` }, ...setEntries(unit, to, false)],
      label: t('network.topology.lineSets'),
      onPick: (choice) => {
        const next = choice === REST
          ? setRest(graph.plan, unit, target)
          : routeSet(graph.plan, unit, choice, target);
        if (!bindTarget(unit, id, next)) return;
        onPick(null);
        onCloseRoute();
      },
    });
  };

  const moveLineTo = (line: Line, id: string, stay = false) => {
    const target = stubOf(id)?.end ?? id;
    if (line.target === target) return;
    const next = moveLine(graph.plan, line.unit, line.target, target);
    if (!bindTarget(line.unit, id, next)) return;
    if (!stay) openLine(next, `${line.unit}>${graph.drawnTo(line.unit, target)}`);
  };

  const actions: TopologyActions = {
    addLine: (anchor, unit, value) => lineMenu(anchor, unit, value),
    addMember: (anchor, id) => {
      const group = graph.group(id)!;
      const exits = ([DIRECT, REJECT] as const).filter(end => graph.accepts(group, end));
      const fits = graph.places().filter(place => graph.accepts(group, place));
      if (!exits.length && !fits.length) {
        toast.add({ title: t('network.topology.noJoinable'), type: 'warning' });
        return;
      }
      const section = (head: string, places: Place[]): MenuEntry[] => {
        if (!places.length) return [];
        return [{ head }, ...places.map(place => ({
          icon: <PlaceMark place={place} />, label: place.name, trail: metaOf(model, place), value: place.id,
        }))];
      };
      openMenu(anchor, {
        entries: [
          ...exits.map(end => ({ icon: <ArrowIcon kind={end} />, label: nameOf(end), value: end })),
          ...section(t('network.topology.kind.mine'), fits.filter(place => place.kind === 'fleet')),
          ...section(t('network.topology.kind.inbound'), fits.filter(place => place.host)),
          ...section(t('network.topology.kind.imported'), fits.filter(place => place.kind === 'imported' && !place.host)),
        ],
        label: t('network.panel.addMember'),
        onPick: member => joinInto(member, id),
      });
    },
    addSet: (anchor, line) => openMenu(anchor, {
      checked: new Set([...line.sets, ...(line.rest ? [REST] : [])]),
      entries: setEntries(line.unit, line.to, line.rest),
      label: t('network.panel.addSet'),
      onPick: (value) => {
        if (value === REST) {
          if (line.rest) toast.add({ title: t('network.topology.restNeedsWay'), type: 'warning' });
          else if (commit(setRest(graph.plan, line.unit, line.target))) onPick({ key: line.key, kind: 'line' });
          return;
        }
        const next = line.sets.includes(value)
          ? dropSet(graph.plan, line.unit, value)
          : routeSet(graph.plan, line.unit, value, line.target);
        if (commit(next)) openLine(next, line.key);
      },
    }),
    apply: next => commit(next),
    conflicts,
    dropSet: (unit, set) => {
      const line = graph.ruled(unit).find(each => each.sets.includes(set));
      const next = dropSet(graph.plan, unit, set);
      if (commit(next) && line) openLine(next, line.key);
    },
    graph,
    joinMenu: (anchor, id) => {
      const place = graph.place(id)!;
      const groups = graph.plan.groups.filter(group => graph.accepts(group, place));
      openMenu(anchor, {
        entries: [
          ...groups.map(group => ({ icon: <GroupIcon />, label: group.name, trail: t('network.topology.groupTrail', { count: group.members.length, mode: t(`network.topology.mode.${group.mode}`) }), value: group.id })),
          ...(groups.length > 0 ? [{ separator: true as const }] : []),
          { icon: <GroupIcon />, label: t('network.topology.newGroup'), value: NEW_GROUP },
        ],
        label: t('network.panel.joinGroup'),
        onPick: (value) => {
          if (value !== NEW_GROUP) return joinInto(id, value);
          createGroup([id]);
        },
      });
    },
    leave: (group, member) => {
      const next = leave(graph.plan, group, member);
      const box = positions.get(group);
      const card = newCardID(member);
      if (!commit(next, {
        include: [card],
        positions: kept && box
          ? new Map(kept).set(card, { x: box.x, y: box.y + sheet.cardHeight(group) + 32 })
          : kept,
      })) {
        return;
      }
      toast.add({ title: t('network.topology.left', { group: graph.nameOf(group), node: nameOf(member) }), type: 'success' });
    },
    menu: (anchor, spec) => openMenu(anchor, spec),
    model,
    moveLine: (line, target, follow) => moveLineTo(line, target, !follow),
    pick: onPick,
    reorder: (unit, from, to) => {
      if (from !== to) commit(reorderLine(graph.plan, unit, from, to));
    },
    closeRoute: onCloseRoute,
    setRest: (unit, target) => commit(setRest(graph.plan, unit, target)),
    totals,
    ungroup: (id) => {
      const group = graph.group(id)!;
      const result = ungroup(graph.plan, id);
      if (!commit(result.plan, {
        include: group.members.map(newCardID), remove: new Set([id]),
        positions: kept && result.first && kept.has(id) ? new Map(kept).set(result.first, kept.get(id)!) : kept,
      })) {
        return;
      }
      onPick(result.first ? { id: result.first, kind: 'node' } : null);
      toast.add({ title: t('network.topology.ungrouped', { group: group.name }), type: 'success' });
    },
    unlink: (line) => {
      if (line.sets.length === 0 && line.target === DIRECT) {
        draft.edit(current => place(current, { remove: new Set([line.to]) }));
        onPick(null);
        return;
      }
      const next = unlink(graph.plan, line.unit, line.target);
      if (!commit(next)) return;
      openLine(next, line.key);
      toast.add({
        title: line.sets.length > 0
          ? t('network.topology.unlinked', { count: line.sets.length, from: nameOf(line.unit), to: nameOf(line.to) })
          : t(line.target === REJECT ? 'network.topology.unlinkedRest' : 'network.topology.removedExit', {
              from: nameOf(line.unit), to: nameOf(line.to),
            }),
        type: 'success',
      });
    },
  };

  function joinInto(id: string, into: string) {
    const { name, members } = graph.group(into)!;
    if (members.includes(memberID(id))) {
      toast.add({ title: t('network.topology.alreadyMember', { group: name, node: nameOf(id) }), type: 'info' });
      return;
    }
    const next = groupNodes(graph.plan, catalog, [id], into, name);
    if (!next) {
      toast.add({ title: t('network.canvas.joinRoutes'), type: 'warning' });
      return;
    }
    if (!commit(next, { include: [into], remove: new Set([id]) })) return;
    onPick({ id: into, kind: 'node' });
    toast.add({ title: t('network.topology.joined', { group: name, node: nameOf(id) }), type: 'success' });
  }

  function createGroup(ids: string[] = []) {
    const name = nextGroupName();
    const id = newGroupID();
    const next = groupNodes(graph.plan, catalog, ids, id, name);
    if (!next) {
      toast.add({ title: t('network.canvas.groupRoutes'), type: 'warning' });
      return;
    }
    if (!commit(next, {
      include: [id], remove: new Set(ids),
      positions: kept && ids.length ? new Map(kept).set(id, positions.get(ids[0]!)!) : kept,
    })) {
      return;
    }
    onCloseRoute();
    onPick({ id, kind: 'node' });
    if (ids.length === 1) {
      toast.add({ title: t('network.topology.grouped', { group: name, node: graph.nameOf(ids[0]!) }), type: 'success' });
    }
  }

  return { actions, createGroup, joinInto, lineMenu, menu, moveLineTo, setMenu };
}

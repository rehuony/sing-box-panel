import type { RoutingGroup, RoutingTable } from '@/api/api-client';

export const CLIENT = 'client';
export const DIRECT = 'direct';
export const REJECT = 'reject';
const GROUP_PREFIX = 'group_';

/** Explicitly placed cards, reusable groups and routing tables, without a version. */
export interface Plan {
  nodes?: string[];
  groups: RoutingGroup[];
  tables: RoutingTable[];
}

export type End = typeof DIRECT | typeof REJECT;
export const isEnd = (id: string): id is End => id === DIRECT || id === REJECT;
export type PlaceKind = 'client' | 'fleet' | 'imported' | 'group';

/** What stands on the sheet: the client, a node in no group, or a group. */
export interface Place {
  id: string;
  name: string;
  /** The managed host of a manual inbound. */
  host?: string;
  kind: PlaceKind;
  protocol?: string;
  relayOnly?: boolean;
  /** A group's. */
  group?: RoutingGroup;
  issue?: 'missing' | 'unavailable';
}

/** Fleet hosts and the pool entries that can be chosen independently. */
export interface Catalog {
  missingSets?: ReadonlySet<string>;
  /** References recovered from the saved document, never offered as destinations. */
  issues?: ReadonlyMap<string, 'missing' | 'unavailable'>;
  fleet: ReadonlyMap<string, { name: string; relayOnly?: boolean }>;
  imported: ReadonlyMap<string, {
    name: string;
    protocol: string;
    source: string;
    sourceID?: string;
    host?: string;
    address?: string;
  }>;
}

/** A unit's own direct or reject, drawn as a stub beside it. */
export const stubID = (unit: string, end: End) => `${unit}~${end}`;

export function stubOf(id: string): { unit: string; end: End } | null {
  const match = /^(.+)~(direct|reject)$/.exec(id);
  return match ? { unit: match[1]!, end: match[2] as End } : null;
}

/** One line a unit sends traffic along: the sets that take it, and whether the rest of the traffic goes there too. */
export interface Line {
  /** Where it is drawn to: a place, or the unit's own stub. */
  to: string;
  key: string;
  unit: string;
  count: number;
  /** Its place among the unit's lines, the rest's own line last. */
  index: number;
  rest: boolean;
  /** A node that sends everything out directly: an exit, with no line to draw. */
  quiet: boolean;
  sets: string[];
  /** Where the routing says: direct, reject or a place. */
  target: string;
}

/** One stop of a walk from the client: where it is, and the set or the rest that brought it there. */
export interface Stop {
  id: string;
  set?: string;
  from?: string;
  rest?: boolean;
}

export interface Walk {
  routes: Stop[][];
  lines: Set<string>;
  places: Set<string>;
}

/** Why a unit cannot send traffic to a place; empty when it can. */
export type Refusal = '' | 'self' | 'client' | 'stub' | 'loop' | 'entry' | 'inbound';

function randomID(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export const newGroupID = () => GROUP_PREFIX + randomID();

/** A built-in from the library or a group always gets its own unbound card. */
export const newCardID = (id: string) => isEnd(id) ? stubID(`pending:${randomID()}`, id) : id;

/** Only a loose terminal can become a group member. Bound ones belong to their route. */
export const memberID = (id: string) => id.startsWith('pending:') ? stubOf(id)!.end : id;

export const isGroupID = (id: string) => id.startsWith(GROUP_PREFIX);

/**
 * The routing read as a sheet: the places that stand on it, the lines each
 * one sends traffic along in the order it tries them, and where traffic
 * can go from each.
 */
export class RoutingGraph {
  readonly plan: Plan;
  readonly catalog: Catalog;
  private readonly groups: Map<string, RoutingGroup>;
  private readonly member: Map<string, RoutingGroup>;
  private readonly tables: Map<string, RoutingTable>;
  private readonly lineCache = new Map<string, Line[]>();

  constructor(plan: Plan, catalog: Catalog) {
    this.plan = plan;
    this.catalog = catalog;
    this.groups = new Map(plan.groups.map(group => [group.id, group]));
    this.member = new Map(plan.groups.flatMap(group =>
      group.members.filter(id => !isEnd(id)).map(id => [id, group] as const)));
    this.tables = new Map(plan.tables.map(table => [table.unit, table]));
  }

  groupOf(id: string): RoutingGroup | undefined {
    return this.member.get(id);
  }

  group(id: string): RoutingGroup | undefined {
    return this.groups.get(id);
  }

  /** Everything that stands on its own: the client, every node in no group, every group. */
  places(): Place[] {
    const out: Place[] = [{ id: CLIENT, kind: 'client', name: '' }];
    for (const [id, node] of this.catalog.fleet) {
      if (!this.member.has(id) && !this.catalog.issues?.has(id)) out.push({ id, kind: 'fleet', ...node });
    }
    for (const [id, node] of this.catalog.imported) {
      if (!this.member.has(id) && !this.catalog.issues?.has(id)) out.push({ id, kind: 'imported', ...node });
    }
    for (const group of this.plan.groups) out.push({ id: group.id, kind: 'group', name: group.name, group });
    return out;
  }

  place(id: string): Place | undefined {
    if (id === CLIENT) return { id, kind: 'client', name: '' };
    const group = this.groups.get(id);
    if (group) return { id, kind: 'group', name: group.name, group };
    return this.member.has(id) ? undefined : this.node(id);
  }

  /** A node as a place, in a group or not. */
  node(id: string): Place | undefined {
    const issue = this.catalog.issues?.get(id);
    if (issue) return { id, issue, kind: id.startsWith('sn_') ? 'imported' : 'fleet', name: this.nameOf(id) };
    const fleet = this.catalog.fleet.get(id);
    if (fleet) return { id, kind: 'fleet', ...fleet };
    const imported = this.catalog.imported.get(id);
    return imported ? { id, kind: 'imported', ...imported } : undefined;
  }

  /** A node's name, in a group or not. */
  nameOf(id: string): string {
    return this.groups.get(id)?.name ?? this.catalog.fleet.get(id)?.name ?? this.catalog.imported.get(id)?.name ?? id;
  }

  /** Whether a place routes traffic: the client, a fleet node in no group, a group of fleet nodes. */
  routes(id: string): boolean {
    const place = this.place(id);
    if (place?.kind === 'client' || place?.kind === 'fleet') return true;
    return place?.group?.kind === 'fleet' && (place.group.members.some(member => !isEnd(member)) || this.tables.has(id));
  }

  table(unit: string): RoutingTable {
    return this.tables.get(unit) ?? { unit, lines: [], rest: DIRECT };
  }

  /** Where a target is drawn from a unit: a place, or the unit's own stub. */
  drawnTo(unit: string, target: string): string {
    return target === DIRECT || target === REJECT ? stubID(unit, target) : target;
  }

  /** The lines a unit sends traffic along, in the order it tries them, then the rest's own line when it has one. */
  lines(unit: string): Line[] {
    const cached = this.lineCache.get(unit);
    if (cached) return cached;
    if (!this.routes(unit)) return [];
    const table = this.table(unit);
    const out: Line[] = table.lines.map(line => ({
      count: 0, index: 0, key: `${unit}>${this.drawnTo(unit, line.target)}`, quiet: false, rest: false,
      sets: [...line.sets], target: line.target, to: this.drawnTo(unit, line.target), unit,
    }));
    const rest = out.find(line => line.target === table.rest);
    if (rest) rest.rest = true;
    else out.push({ count: 0, index: 0, key: `${unit}>${this.drawnTo(unit, table.rest)}`, quiet: false, rest: true, sets: [], target: table.rest, to: this.drawnTo(unit, table.rest), unit });
    out.forEach((line, index) => {
      line.index = index;
      line.count = out.length;
      line.quiet = out.length === 1 && line.sets.length === 0 && line.target === DIRECT;
    });
    this.lineCache.set(unit, out);
    return out;
  }

  /** The lines that carry sets, in match order. */
  ruled(unit: string): Line[] {
    return this.lines(unit).filter(line => line.sets.length > 0);
  }

  allLines(): Line[] {
    // Unplaced exits have no outgoing table. A provider can contain
    // thousands of them, independent of the size of the drawing.
    return this.plan.tables.flatMap(table => this.lines(table.unit));
  }

  line(key: string): Line | undefined {
    return this.lines(key.slice(0, key.indexOf('>'))).find(line => line.key === key);
  }

  /**
   * Traffic leaves the network here: an imported node or group, or a node of
   * ours that sends everything out directly.
   */
  isExit(id: string): boolean {
    const place = this.place(id);
    if (!place || place.kind === 'client') return false;
    return !this.routes(id) || this.lines(id)[0]?.quiet === true;
  }

  /** The places a unit sends traffic to. */
  private next(unit: string): string[] {
    return this.lines(unit).flatMap(line => (stubOf(line.to) ? [] : [line.to]));
  }

  reaches(from: string, to: string): boolean {
    const seen = new Set([from]);
    const stack = [from];
    while (stack.length > 0) {
      const at = stack.pop()!;
      if (at === to) return true;
      for (const next of this.next(at)) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    return false;
  }

  acyclic(): boolean {
    const done = new Set<string>();
    const visiting = new Set<string>();
    const visit = (id: string): boolean => {
      if (done.has(id)) return true;
      if (visiting.has(id)) return false;
      visiting.add(id);
      if (!this.next(id).every(visit)) return false;
      visiting.delete(id);
      done.add(id);
      return true;
    };
    return this.plan.tables.every(table => visit(table.unit));
  }

  /** A saved client route to a whole host still publishes all its inbounds. */
  clientHosts(): Set<string> {
    const members = this.next(CLIENT).flatMap(id => this.group(id)?.members ?? [id]);
    return new Set(members.filter(id => this.catalog.fleet.has(id)));
  }

  clientOnly(id: string) {
    return (this.group(id)?.members ?? [id]).some(member => this.catalog.imported.get(member)?.host);
  }

  /** Why a unit cannot send traffic to a place. */
  why(from: string, to: string): Refusal {
    if (from === to) return 'self';
    if (to === CLIENT) return 'client';
    const members = this.groups.get(to)?.members ?? [to];
    if (from === CLIENT) {
      // Keep previously saved whole-host routes editable. New client routes
      // choose an individual inbound, never all credentials on the host.
      if (members.some(id => this.catalog.fleet.has(id)) && !this.next(CLIENT).includes(to)) return 'entry';
      if (members.some(id => this.catalog.fleet.get(id)?.relayOnly)) return 'entry';
    } else if (this.clientOnly(to)) {
      return 'inbound';
    }
    const stub = stubOf(to);
    if (stub) return stub.unit === from ? '' : 'stub';
    return this.reaches(to, from) ? 'loop' : '';
  }

  /** Saved routes and explicitly placed cards, including standalone rules to built-in exits. */
  onSheet(keep: ReadonlySet<string>): Set<string> {
    const visible = new Set([...this.plan.nodes ?? [], ...keep]);
    for (const line of this.allLines()) {
      if (line.quiet) continue;
      visible.add(line.unit);
      if (!stubOf(line.to)) visible.add(line.to);
    }
    return new Set([...visible].filter(id => id.startsWith('pending:') || this.place(id)));
  }

  /** A table that only goes direct is implicit unless the user draws it. */
  drawn(on: ReadonlySet<string>, explicit?: ReadonlySet<string>): Line[] {
    const lines = [...on].flatMap(id => this.lines(id));
    return lines.filter(line => (!line.quiet || explicit?.has(line.to)) && (stubOf(line.to) || on.has(line.to)));
  }

  /** Reusable built-ins do not decide which kind of node may join a group. */
  accepts(group: RoutingGroup, node: Place | End): boolean {
    if (typeof node === 'string') return !group.members.includes(node) && (node !== REJECT || group.mode === 'select');
    if (node.kind === 'fleet' && this.next(CLIENT).includes(group.id)) return false;
    if (node.host && this.allLines().some(line => line.unit !== CLIENT && line.target === group.id)) return false;
    return !node.issue && (node.kind === 'fleet' || node.kind === 'imported')
      && (group.kind === node.kind || (group.members.every(isEnd) && !this.tables.has(group.id)));
  }

  /** Where one set's traffic goes; a set a place does not name follows its rest. */
  pathOf(set: string): Walk {
    return this.walkBy(sets => (sets.includes(set) ? set : null));
  }

  /** Where traffic that the given sets hold goes: at each place, the first line naming one of them. */
  traceOf(matches: readonly string[]): Walk {
    return this.walkBy(sets => sets.find(each => matches.includes(each)) ?? null);
  }

  /** Where traffic goes from the client to where it leaves: at each place one line decides. */
  private walkBy(pick: (sets: readonly string[]) => string | null): Walk {
    const lines = new Set<string>();
    const places = new Set([CLIENT]);
    const routes: Stop[][] = [];
    const go = (id: string, trail: Stop[], depth: number) => {
      const host = this.catalog.imported.get(id)?.host;
      if (host) {
        id = this.groupOf(host)?.id ?? host;
        places.add(id);
      }
      if (depth > 16 || !this.routes(id)) {
        routes.push(trail);
        return;
      }
      const all = this.lines(id);
      let set: string | null = null;
      let line = all.find((each) => {
        set = each.sets.length > 0 ? pick(each.sets) : null;
        return set !== null;
      });
      if (!line) {
        set = null;
        line = all.find(each => each.rest);
      }
      if (!line) return;
      lines.add(line.key);
      places.add(line.to);
      go(line.to, [...trail, set ? { id: line.to, from: id, set } : { id: line.to, from: id, rest: true }], depth + 1);
    };
    go(CLIENT, [{ id: CLIENT }], 0);
    return { lines, places, routes };
  }
}

/** A plan's own copy, to change. */
function copy(plan: Plan): Plan {
  return structuredClone(plan);
}

function tableIn(plan: Plan, unit: string): RoutingTable {
  let table = plan.tables.find(each => each.unit === unit);
  if (!table) {
    table = { unit, lines: [], rest: DIRECT };
    plan.tables.push(table);
  }
  return table;
}

/**
 * A plan as it saves: each target once in a table, the sets of lines that
 * meet merged; no empty line; no table that sends everything direct; the
 * client's table first.
 */
export function tidyPlan(plan: Plan): Plan {
  const tables: RoutingTable[] = [];
  for (const table of plan.tables) {
    const lines: RoutingTable['lines'] = [];
    for (const line of table.lines) {
      const sets = [...new Set(line.sets)];
      const same = lines.find(each => each.target === line.target);
      if (same) same.sets.push(...sets.filter(set => !same.sets.includes(set)));
      else if (sets.length > 0) lines.push({ target: line.target, sets });
    }
    if (lines.length === 0 && table.rest === DIRECT) continue;
    tables.push({ unit: table.unit, lines, rest: table.rest });
  }
  tables.sort((a, b) => Number(b.unit === CLIENT) - Number(a.unit === CLIENT));
  return { groups: plan.groups, tables, ...(plan.nodes?.length && { nodes: plan.nodes }) };
}

/** Redirect matching destinations in one pass, preserving rule order. */
function swap(plan: Plan, from: ReadonlySet<string>, to: string) {
  for (const table of plan.tables) {
    for (const line of table.lines) {
      if (from.has(line.target)) line.target = to;
    }
    if (from.has(table.rest)) table.rest = to;
  }
}

/** Sends where the rest of a unit's traffic goes. */
export function setRest(plan: Plan, unit: string, target: string): Plan {
  const next = copy(plan);
  const table = tableIn(next, unit);
  if (table.rest === target) return plan;
  table.rest = target;
  return tidyPlan(next);
}

/** A set, taken off any other line of the unit, goes along the line to a target, added at the end when new. */
export function routeSet(plan: Plan, unit: string, set: string, target: string): Plan {
  const next = copy(plan);
  const table = tableIn(next, unit);
  const line = table.lines.find(each => each.target === target);
  if (line?.sets.includes(set)) return plan;
  for (const each of table.lines) each.sets = each.sets.filter(value => value !== set);
  if (line) line.sets.push(set);
  else table.lines.push({ target, sets: [set] });
  return tidyPlan(next);
}

/** A set leaves a unit's line, and follows its rest. */
export function dropSet(plan: Plan, unit: string, set: string): Plan {
  const next = copy(plan);
  for (const line of tableIn(next, unit).lines) line.sets = line.sets.filter(each => each !== set);
  return tidyPlan(next);
}

/** Everything a line carries goes to another target, joining a line already there. */
export function moveLine(plan: Plan, unit: string, from: string, to: string): Plan {
  if (from === to) return plan;
  const next = copy(plan);
  const table = tableIn(next, unit);
  for (const line of table.lines) {
    if (line.target === from) line.target = to;
  }
  if (table.rest === from) table.rest = to;
  return tidyPlan(next);
}

/** With active rules the remaining traffic always needs a destination. */
export function requiredRest(line: Line | undefined) {
  return line !== undefined && !line.quiet && !line.sets.length && line.target === DIRECT;
}

/** Removing a default exit must not silently turn it into a direct route. */
export const removedRest = (target: string) => target === REJECT || target === DIRECT ? DIRECT : REJECT;

export function unlink(plan: Plan, unit: string, target: string): Plan {
  const next = copy(plan);
  const table = tableIn(next, unit);
  table.lines = table.lines.filter(line => line.target !== target);
  if (table.rest === target) table.rest = removedRest(target);
  return tidyPlan(next);
}

/** A unit's line moves to another place in its order. */
export function reorderLine(plan: Plan, unit: string, from: number, to: number): Plan {
  const next = copy(plan);
  const lines = tableIn(next, unit).lines;
  lines.splice(to, 0, lines.splice(from, 1)[0]!);
  return tidyPlan(next);
}

/**
 * Make a group or add to an existing one. A new or empty group can inherit
 * one routing table. Never silently discard a table, or apply one to an
 * existing group's other members, just because a card was dropped on it.
 */
export function groupNodes(
  plan: Plan, catalog: Catalog, cards: readonly string[], id: string, name: string,
): Plan | null {
  const members = cards.map(memberID);
  // A built-in can belong to several groups. Never redirect a unit's own direct or reject.
  const selected = new Set(members.filter(member => !isEnd(member)));
  const next = copy(plan);
  let group = next.groups.find(each => each.id === id);
  if (!group) {
    const mode = !members.length || members.some(isEnd) ? 'select' : 'urltest';
    group = { id, name, kind: 'imported', mode, members: [] };
    next.groups.push(group);
  }
  const empty = group.members.every(isEnd) && !next.tables.some(table => table.unit === id);
  const incoming = next.tables.filter(table => selected.has(table.unit));
  if (incoming.length) {
    if (incoming.length > 1 || !empty) return null;
    incoming[0]!.unit = id;
  }
  if (empty) group.kind = members.some(member => catalog.fleet.has(member)) ? 'fleet' : 'imported';
  group.members.push(...members);
  swap(next, selected, id);
  return tidyPlan(next);
}

/** A member leaves its group and stands on its own, with no table of its own. */
export function leave(plan: Plan, group: string, member: string): Plan {
  const next = copy(plan);
  const found = next.groups.find(each => each.id === group);
  if (found) found.members = found.members.filter(each => each !== member);
  return next;
}

/** Only a real node can inherit a group's routes. Without one, fail closed. */
export function ungroup(plan: Plan, group: string): { plan: Plan; first: string | null } {
  const next = copy(plan);
  const found = next.groups.find(each => each.id === group);
  if (!found) return { plan, first: null };
  next.groups = next.groups.filter(each => each !== found);
  const first = found.members.find(member => !isEnd(member));
  const own = next.tables.find(each => each.unit === group);
  if (first) {
    swap(next, new Set([group]), first);
    if (own && found.kind === 'fleet') own.unit = first;
    else next.tables = next.tables.filter(each => each !== own);
  } else {
    next.tables = next.tables.filter(each => each !== own);
    swap(next, new Set([group]), REJECT);
  }
  return { plan: tidyPlan(next), first: first ?? null };
}

/** Changes a group by its id. */
export function changeGroup(plan: Plan, group: string, change: Partial<Pick<RoutingGroup, 'mode' | 'name' | 'members'>>): Plan {
  return { ...plan, groups: plan.groups.map(each => (each.id === group ? { ...each, ...change } : each)) };
}

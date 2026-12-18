import type { NetModel } from './network-model';

export const CARD_WIDTH = 184;
export const CARD_HEIGHT = 56;
const GAP = 18;
const COLUMN_GAP = 110;
/** The card that stands for the nodes no traffic uses until it is opened. */
export const IDLE = 'idle';

export interface TopologyItem {
  id: string;
  /** The folded nodes a group card stands for. */
  members?: string[];
}

export interface TopologyEdge {
  to: string;
  key: string;
  from: string;
}

export interface TopologyGraph {
  edges: TopologyEdge[];
  items: TopologyItem[];
}

export type Positions = Map<string, { x: number; y: number }>;

/** The cards and links: every node traffic uses, and the rest folded into one card until it is opened. */
export function topologyGraph(model: NetModel, unfolded: boolean): TopologyGraph {
  const linked = new Set(model.links.flatMap(link => [link.from, link.to]));
  const items: TopologyItem[] = [];
  const idle: string[] = [];
  for (const id of model.order) {
    const node = model.nodes.get(id)!;
    if (node.entry || node.exitSets.length > 0 || linked.has(id)) items.push({ id });
    else idle.push(id);
  }
  if (idle.length > 1 && !unfolded) items.push({ id: IDLE, members: idle });
  else items.push(...idle.map(id => ({ id })));
  const edges = model.links.map(link => ({ from: link.from, key: link.key, to: link.to }));
  return { edges, items };
}

/**
 * Columns from the entries outwards, few crossings: each node one column
 * after the furthest node that sends traffic to it, a column's cards ordered
 * by where their neighbours stand, and cards nothing links below the last.
 */
export function layoutTopology(graph: TopologyGraph): Positions {
  const layer = new Map(graph.items.map(item => [item.id, 0]));
  for (let round = 0; round < graph.items.length; round++) {
    let moved = false;
    for (const edge of graph.edges) {
      const from = layer.get(edge.from);
      const to = layer.get(edge.to);
      if (from === undefined || to === undefined || to >= from + 1 || from > 6) continue;
      layer.set(edge.to, from + 1);
      moved = true;
    }
    if (!moved) break;
  }
  const tied = new Set(graph.edges.flatMap(edge => [edge.from, edge.to]));
  const lone = graph.items.filter(item => !tied.has(item.id) && item.id !== IDLE).map(item => item.id);
  const idle = graph.items.find(item => item.id === IDLE);
  const columns: string[][] = [];
  for (const item of graph.items) {
    if (!tied.has(item.id)) continue;
    const index = layer.get(item.id)!;
    (columns[index] ??= []).push(item.id);
  }
  const neighbours = new Map<string, string[]>();
  for (const edge of graph.edges) {
    neighbours.set(edge.from, [...(neighbours.get(edge.from) ?? []), edge.to]);
    neighbours.set(edge.to, [...(neighbours.get(edge.to) ?? []), edge.from]);
  }
  const rank = new Map<string, number>();
  for (const column of columns) column?.forEach((id, index) => rank.set(id, index));
  for (let round = 0; round < 8; round++) {
    for (const column of round % 2 ? [...columns].reverse() : columns) {
      if (!column) continue;
      const mean = new Map(column.map((id) => {
        const around = neighbours.get(id) ?? [];
        const sum = around.reduce((total, other) => total + rank.get(other)!, 0);
        return [id, around.length ? sum / around.length : rank.get(id)!];
      }));
      column.sort((a, b) => mean.get(a)! - mean.get(b)!);
      column.forEach((id, index) => rank.set(id, index));
    }
  }
  const positions: Positions = new Map();
  let bottom = 0;
  columns.forEach((column, index) => {
    if (!column) return;
    const height = column.length * (CARD_HEIGHT + GAP) - GAP;
    column.forEach((id, row) => {
      const y = row * (CARD_HEIGHT + GAP) - height / 2;
      positions.set(id, { x: index * (CARD_WIDTH + COLUMN_GAP), y });
      bottom = Math.max(bottom, y + CARD_HEIGHT);
    });
  });
  const rest = [...lone, ...(idle ? [IDLE] : [])];
  const across = rest.length > 24 ? 3 : rest.length > 5 ? 2 : 1;
  const last = Math.max(0, columns.length - 1) * (CARD_WIDTH + COLUMN_GAP);
  const top = positions.size ? bottom + GAP * 2 : 0;
  rest.forEach((id, index) => {
    const x = last + (index % across) * (CARD_WIDTH + GAP);
    positions.set(id, { x, y: top + Math.floor(index / across) * (CARD_HEIGHT + GAP) });
  });
  return positions;
}

type Side = 'bottom' | 'left' | 'right' | 'top';

/**
 * The path of each link, leaving from the side that faces the other card,
 * links sharing a side spread along it rather than leaving from one point.
 */
export function edgePaths(graph: TopologyGraph, positions: Positions): Map<string, { d: string }> {
  const sides = new Map<string, [Side, Side]>();
  const ports = new Map<string, { key: string; along: number }[]>();
  const need = (id: string, side: Side, key: string, along: number) => {
    const list = ports.get(id + side) ?? [];
    list.push({ along, key });
    ports.set(id + side, list);
  };
  for (const edge of graph.edges) {
    const a = positions.get(edge.from);
    const b = positions.get(edge.to);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    let pair: [Side, Side];
    if (Math.abs(dx) < CARD_WIDTH * 0.9) pair = dy > 0 ? ['bottom', 'top'] : ['top', 'bottom'];
    else pair = dx > 0 ? ['right', 'left'] : ['left', 'right'];
    sides.set(edge.key, pair);
    const across = (side: Side, other: { x: number; y: number }) => (side === 'left' || side === 'right' ? other.y : other.x);
    need(edge.from, pair[0], edge.key, across(pair[0], b));
    need(edge.to, pair[1], edge.key, across(pair[1], a));
  }
  for (const list of ports.values()) list.sort((a, b) => a.along - b.along);
  const port = (id: string, side: Side, key: string): [number, number, boolean] => {
    const list = ports.get(id + side)!;
    const index = list.findIndex(each => each.key === key);
    const sideways = side === 'left' || side === 'right';
    const offset = (index - (list.length - 1) / 2) * Math.min(9, (sideways ? 36 : 120) / list.length);
    const p = positions.get(id)!;
    return sideways
      ? [p.x + (side === 'right' ? CARD_WIDTH : 0), p.y + CARD_HEIGHT / 2 + offset, false]
      : [p.x + CARD_WIDTH / 2 + offset, p.y + (side === 'bottom' ? CARD_HEIGHT : 0), true];
  };
  const paths = new Map<string, { d: string }>();
  const f = (value: number) => value.toFixed(1);
  for (const edge of graph.edges) {
    const pair = sides.get(edge.key);
    if (!pair) continue;
    const [ax, ay, vertical] = port(edge.from, pair[0], edge.key);
    const [bx, by] = port(edge.to, pair[1], edge.key);
    let d: string;
    if (vertical) {
      const c = Math.max(26, Math.abs(by - ay) * 0.45) * Math.sign(by - ay || 1);
      d = `M${f(ax)} ${f(ay)}C${f(ax)} ${f(ay + c)} ${f(bx)} ${f(by - c)} ${f(bx)} ${f(by)}`;
    } else {
      const c = Math.max(30, Math.abs(bx - ax) * 0.42) * Math.sign(bx - ax || 1);
      d = `M${f(ax)} ${f(ay)}C${f(ax + c)} ${f(ay)} ${f(bx - c)} ${f(by)} ${f(bx)} ${f(by)}`;
    }
    paths.set(edge.key, { d });
  }
  return paths;
}

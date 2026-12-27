import type { Line } from './routing-graph';

import { CLIENT, stubOf } from './routing-graph';

/**
 * A card's width, a stub's size, a label's size, a card's head and a group
 * member's row, and the room after a label's column.
 */
export const CW = 196;
export const SW = 108;
export const SH = 44;
export const LW = 140;
export const LH = 28;
export const HD = 60;
export const MR = 26;
const TAIL = 32;
const FAN = 64;

export const labelID = (key: string) => `l:${key}`;
export const isLabel = (id: string) => id.startsWith('l:');
export const isLane = (id: string) => id.startsWith('d:');

/** Where something stands on the sheet; a lane also has its width, a label the lanes its line keeps. */
export interface Box {
  x: number;
  y: number;
  w?: number;
  via?: string[];
}

export type Positions = Map<string, Box>;

/** What the sheet holds: the places on it, the lines drawn, and each card's height. */
export interface Sheet {
  lines: readonly Line[];
  on: ReadonlySet<string>;
  cardHeight: (id: string) => number;
}

export function heightOf(sheet: Sheet, id: string): number {
  if (isLabel(id)) return LH;
  if (isLane(id)) return 0;
  return stubOf(id) ? SH : sheet.cardHeight(id);
}

export function widthOf(id: string): number {
  if (isLabel(id)) return LW;
  return stubOf(id) ? SW : CW;
}

/** Lines meet a card's edge around its middle, each at its own height. */
function spread(index: number, count: number, height: number, step: number) {
  return height / 2 + (count > 1 ? (index - (count - 1) / 2) * Math.min(step, (height - 20) / (count - 1)) : 0);
}

interface Segment {
  a: string;
  b: string;
  line: Line;
  first: boolean;
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

function median(values: number[]) {
  values.sort((p, q) => p - q);
  const middle = values.length >> 1;
  return values.length % 2 ? values[middle]! : (values[middle - 1]! + values[middle]!) / 2;
}

/**
 * Lays the sheet out: a column of cards for each hop from the client, and
 * between two columns the labels of the lines that cross them, a line that
 * skips a column keeping a free lane through it. Columns are ordered to
 * cross as few lines as they can and then to keep them level, and each
 * item stands as near where its lines come from and go to as the others
 * allow.
 */
export function layoutSheet(sheet: Sheet): Positions {
  const { lines, on } = sheet;
  const incoming = groupBy(lines, line => line.to);
  const outgoing = groupBy(lines, line => line.unit);
  const hop = new Map<string, number>();
  const lay = (id: string): number => {
    if (hop.has(id)) return hop.get(id)!;
    hop.set(id, 1);
    const feeding = incoming.get(id) ?? [];
    hop.set(id, id === CLIENT ? 0 : feeding.length > 0 ? Math.max(...feeding.map(line => lay(line.unit) + 1)) : 1);
    return hop.get(id)!;
  };
  for (const id of [...on, ...lines.map(line => line.to)]) lay(id);
  const columns: string[][] = Array.from({ length: 2 * Math.max(1, ...hop.values()) + 1 }, () => []);
  const segments: Segment[] = [];
  const seen = new Set<string>();
  const height = new Map<string, number>();
  const y = new Map<string, number>();
  const via = new Map<string, string[]>();
  const put = (column: number, id: string) => {
    columns[column]!.push(id);
    height.set(id, heightOf(sheet, id));
  };
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const at = 2 * hop.get(id)!;
    put(at, id);
    for (const line of outgoing.get(id) ?? []) {
      const chain = [id, labelID(line.key)];
      put(at + 1, labelID(line.key));
      for (let column = at + 2; column < 2 * hop.get(line.to)!; column++) {
        chain.push(`d:${line.key}:${column}`);
        put(column, chain.at(-1)!);
      }
      via.set(line.key, chain.slice(2));
      chain.push(line.to);
      for (let index = 0; index < chain.length - 1; index++) {
        segments.push({ a: chain[index]!, b: chain[index + 1]!, line, first: index === 0 });
      }
      visit(line.to);
    }
  };
  if (on.has(CLIENT)) visit(CLIENT);
  for (const id of on) visit(id);

  const ins = groupBy(segments, segment => segment.b);
  const outs = groupBy(segments, segment => segment.a);
  const h = (id: string) => height.get(id)!;
  const outY = (segment: Segment) => segment.first
    ? spread(segment.line.index, segment.line.count, h(segment.a), 12)
    : h(segment.a) / 2;
  const portsBySegment = new Map<Segment, number>();
  const inY = (segment: Segment) => portsBySegment.get(segment) ?? h(segment.b) / 2;
  const room = (id: string) => (isLane(id) ? 14 : isLabel(id) ? 12 : stubOf(id) ? 32 : 28);
  const gap = (p: string, q: string) => {
    if (isLabel(p) && isLabel(q) && p.split('>')[0] !== q.split('>')[0]) return 24;
    if (isLane(p) && isLane(q)) return LH + 12;
    if ((isLane(p) && h(q) === SH && stubOf(q)) || (isLane(q) && h(p) === SH && stubOf(p))) return 24;
    return Math.min(room(p), room(q));
  };
  // A column keeps its order and puts every item as near its wish as the others allow.
  const pack = (column: string[], want: (id: string) => [number, number]) => {
    const offsets: number[] = [];
    const blocks: { v: number; w: number; n: number }[] = [];
    let offset = 0;
    column.forEach((id, index) => {
      if (index > 0) offset += h(column[index - 1]!) + gap(column[index - 1]!, id);
      offsets.push(offset);
      const [value, weight] = want(id);
      let block = { v: value - offset, w: weight, n: 1 };
      while (blocks.length > 0 && blocks.at(-1)!.v > block.v) {
        const previous = blocks.pop()!;
        const w = previous.w + block.w;
        block = { v: (previous.v * previous.w + block.v * block.w) / w, w, n: previous.n + block.n };
      }
      blocks.push(block);
    });
    let index = 0;
    for (const block of blocks) {
      for (let k = 0; k < block.n; k++, index++) y.set(column[index]!, block.v + offsets[index]!);
    }
  };
  // Forward, each item level with what feeds it; backward, level with where
  // it goes, so a label and its target end up on one straight line.
  const forward = (id: string): [number, number] => {
    const feeding = ins.get(id);
    if (!feeding) return [y.get(id)!, 0.2];
    return [median(feeding.map(segment => y.get(segment.a)! + outY(segment))) - h(id) / 2, 1];
  };
  const backward = (id: string): [number, number] => {
    const leaving = outs.get(id);
    if (!leaving) return [y.get(id)!, 0.2];
    return [median(leaving.map(segment => y.get(segment.b)! + inY(segment) - outY(segment))), 1];
  };
  // The labels in each gap follow the cards to their left, in rule order.
  const ranks = (column: string[]) => new Map(column.map((id, position) => [id, position]));
  const labelsBefore = (index: number) => {
    const labels = columns[index - 2]!.flatMap(id => (outs.get(id) ?? []).map(segment => segment.b));
    columns[index - 1] = labels;
    return ranks(labels);
  };
  const arrivals = (id: string, at: Map<string, number>) =>
    (ins.get(id) ?? []).map(segment => at.get(segment.a)!);
  for (let i = 2; i < columns.length; i += 2) {
    const at = labelsBefore(i);
    const weights = new Map(columns[i]!.map(id => [id, ins.has(id) ? median(arrivals(id, at)) : at.size]));
    columns[i]!.sort((a, b) => weights.get(a)! - weights.get(b)!);
  }

  // Exchanging neighbours can only change crossings between their own
  // lines. Compare those endpoint ranks on both sides, then pack just once.
  const improvement = (first: number[], second: number[]) => {
    let saved = 0;
    for (const a of first) {
      for (const b of second) saved += Math.sign(a - b);
    }
    return saved;
  };
  // Break ties by the mean relative position in each neighbouring column.
  const mean = (ends: number[], total: number) =>
    ends.length ? ends.reduce((sum, rank) => sum + rank, 0) / (ends.length * total) : 0;
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (let i = 2; i < columns.length; i += 2) {
      const column = columns[i]!;
      if (column.length < 2) continue;
      const before = labelsBefore(i);
      const after = ranks(columns[i + 2] ?? []);
      const ends = new Map(column.map((id) => {
        const from = arrivals(id, before);
        // Every intermediate label or lane continues to exactly one place.
        const to = (outs.get(id) ?? []).map(({ b }) => after.get(outs.get(b)![0]!.b)!);
        const center = from.length ? mean(from, before.size) + mean(to, after.size) : Infinity;
        return [id, { from, to, center }];
      }));
      for (let j = 1; j < column.length; j++) {
        const index = pass % 2 ? column.length - j : j;
        const a = column[index - 1]!;
        const b = column[index]!;
        const p = ends.get(a)!;
        const q = ends.get(b)!;
        const gain = improvement(p.from, q.from) + improvement(p.to, q.to);
        if (gain < 0 || (gain === 0 && p.center <= q.center)) continue;
        column[index - 1] = b;
        column[index] = a;
        changed = true;
      }
    }
    if (!changed) break;
  }
  for (let i = 2; i < columns.length; i += 2) labelsBefore(i);
  for (const column of columns) {
    let top = 0;
    for (const id of column) {
      y.set(id, top);
      top += h(id) + 28;
    }
  }
  // Packing changes coordinates but keeps each column's order. Sort a
  // shared input port only once, after ordering.
  for (const [id, feeding] of ins) {
    if (feeding.length < 2) continue;
    feeding.sort((p, q) => y.get(p.a)! - y.get(q.a)!);
    feeding.forEach((segment, index) => portsBySegment.set(segment, spread(index, feeding.length, h(id), 18)));
  }
  for (let round = 0; round < 4; round++) {
    for (let index = 1; index < columns.length; index++) pack(columns[index]!, forward);
    for (let index = columns.length - 2; index >= 0; index--) pack(columns[index]!, backward);
  }
  const positions: Positions = new Map();
  let x = 0;
  columns.forEach((column, index) => {
    const odd = index % 2 === 1;
    const width = odd ? LW : column.some(id => !isLane(id) && !stubOf(id)) ? CW : SW;
    for (const id of column) {
      if (isLane(id)) positions.set(id, { x, y: y.get(id)!, w: width });
      else if (isLabel(id)) positions.set(id, { x, y: y.get(id)!, via: via.get(id.slice(2)) });
      else positions.set(id, { x, y: y.get(id)! });
    }
    x += width + (odd ? TAIL : FAN);
  });
  return positions;
}

/** The nearest free spot at or below a place, away from what stands there. */
function clearSpot(positions: Positions, sheet: Sheet, at: Box, id: string): Box {
  const h = heightOf(sheet, id);
  const w = widthOf(id);
  const hit = (spot: Box) => [...positions].some(([other, box]) => other !== id && !isLane(other)
    && box.x < spot.x + w + 20 && spot.x < box.x + widthOf(other) + 20
    && spot.y < box.y + heightOf(sheet, other) + 20 && box.y < spot.y + h + 20);
  for (let step = 0; step < 40; step++) {
    const spot = { x: at.x, y: at.y + step * 40 };
    if (!hit(spot)) return spot;
  }
  return at;
}

/**
 * Keeps where the user put things: what is gone leaves, what is new comes in
 * where the layout would put it or the nearest free spot below, and each
 * card's labels keep their places beside it in its order. Every terminal
 * moves independently, including when the source's priority changes.
 */
export function keepPlaces(kept: Positions, laid: Positions, sheet: Sheet): Positions {
  const positions: Positions = new Map([...kept].filter(([id]) => laid.has(id) && !isLabel(id)));
  for (const [id, box] of laid) {
    if (positions.has(id) || isLabel(id) || isLane(id) || !sheet.on.has(id)) continue;
    positions.set(id, clearSpot(positions, sheet, box, id));
  }
  const units = groupBy(sheet.lines, line => line.unit);
  for (const [unit, lines] of units) {
    const card = positions.get(unit);
    if (!card) continue;
    const had = lines.map(line => kept.get(labelID(line.key))).filter(each => each !== undefined);
    const x = had[0]?.x ?? card.x + CW + FAN;
    const ys = had.map(each => each.y).sort((a, b) => a - b);
    while (ys.length < lines.length) {
      ys.push(ys.length > 0 ? ys.at(-1)! + LH + 16 : card.y + (sheet.cardHeight(unit) - LH) / 2);
    }
    lines.forEach((line, index) => {
      const label = labelID(line.key);
      positions.set(label, { ...kept.get(label) ?? laid.get(label), x, y: ys[index]! });
      if (!stubOf(line.to)) return;
      const stub = kept.get(line.to);
      if (!stub) {
        const spot = { x: x + LW + TAIL, y: ys[index]! + (LH - SH) / 2 };
        positions.set(line.to, clearSpot(positions, sheet, spot, line.to));
      }
    });
  }
  return positions;
}

export function curveTo([start, from]: [number, number], [x, y]: [number, number], offset = 0) {
  const dx = x - start;
  const rise = Math.abs(y - from);
  // Leave a level run beneath the rule. The bend and arrow never depend on the length of its name.
  if (dx >= FAN + TAIL) {
    const left = Math.max(x - LW - TAIL / 2, start + (dx - TAIL) / 3);
    const middle = (start + left) / 2;
    const level = y + offset;
    const join = x - TAIL;
    const tail = offset ? `H${join}C${join + TAIL / 2} ${level} ${join + TAIL / 2} ${y} ${x} ${y}` : `H${x}`;
    return {
      d: `C${middle} ${from} ${middle} ${level} ${left} ${level}${tail}`,
      label: { x: left, y: level - LH, w: Math.min(LW, (offset ? join : x - 8) - left) },
    };
  }
  if (dx <= 0 && rise < HD + LH) {
    const below = Math.max(from, y) + 56;
    return {
      d: `C${start + 56} ${from} ${start + 56} ${below} ${start} ${below}H${x}C${x - 56} ${below} ${x - 56} ${y} ${x} ${y}`,
      label: { x: (start + x - LW) / 2, y: below + 4 },
    };
  }
  // A card dragged close to its source can leave only a vertical bend for the label.
  const reach = Math.max(dx / 2, Math.min(88, rise * 0.45));
  const middle = (start + x) / 2;
  return {
    d: `C${start + reach} ${from} ${x - reach} ${y} ${x} ${y}`,
    label: rise < HD + LH
      ? { x: middle - LW / 2, y: y > from ? y + HD / 2 : y - LH - HD / 2 }
      : { x: middle + 8, y: (from + y - LH) / 2 },
  };
}

export interface Inlet {
  y: number;
  id: string;
  offset: number;
}

export interface Course {
  lanes: Box[];
  inlet?: Inlet;
}

/** Static layout metadata. React Flow supplies live endpoints as a card moves. */
export function lineCourses(sheet: Sheet, at: (id: string) => Box | undefined) {
  const incoming = new Map<string, { key: string; y: number; lanes: Box[] }[]>();
  for (const line of sheet.lines) {
    const label = at(labelID(line.key))!;
    const lanes = (label.via ?? []).flatMap(id => at(id) ?? []);
    const into = incoming.get(line.to) ?? [];
    into.push({ key: line.key, y: lanes.at(-1)?.y ?? label.y + LH / 2, lanes });
    incoming.set(line.to, into);
  }
  const courses = new Map<string, Course>();
  const inlets = new Map<string, Inlet[]>();
  for (const [id, into] of incoming) {
    const height = heightOf(sheet, id);
    into.sort((p, q) => p.y - q.y);
    // Give React Flow the same endpoint used to draw each arrow. Otherwise
    // every reconnect gesture on a shared destination grabs the last edge.
    // Multiple arrows fit closer together than their labels. Spread the runs before they meet the card.
    const ports = into.length > 1
      ? into.map(({ key }, index) => {
          const y = spread(index, into.length, height, 18);
          const level = height / 2 + (index - (into.length - 1) / 2) * (LH + 12);
          return { id: key, offset: level - y, y };
        })
      : [];
    if (ports.length) inlets.set(id, ports);
    into.forEach(({ key, lanes }, index) => courses.set(key, { inlet: ports[index], lanes }));
  }
  return { courses, inlets };
}

/**
 * Only the first segment carries the label. Long automatic routes may have waypoints.
 */
export function drawCourse(course: Course, sourceX: number, sourceY: number, targetX: number, targetY: number) {
  const end: Box = { x: targetX, y: targetY };
  let d = `M${sourceX} ${sourceY}`;
  let label: Box | undefined;
  let from: [number, number] = [sourceX, sourceY];
  for (const stop of [...course.lanes, end]) {
    const width = stop.w ?? 0;
    if (stop !== end && (stop.x <= from[0] || stop.x + width >= end.x)) continue;
    const curve = curveTo(from, [stop.x, stop.y], stop === end && !label ? course.inlet?.offset : 0);
    d += curve.d;
    label ??= curve.label;
    if (width > 0) d += `H${stop.x + width}`;
    from = [stop.x + width, stop.y];
  }
  return { d, end, label: label! };
}

export type Arrangement = 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom' | 'spaceX' | 'spaceY';

/** Align the actual outlines, including shorter terminals and expanded groups. */
export function arrange(positions: Positions, sheet: Sheet, ids: ReadonlySet<string>, action: Arrangement): Positions {
  const axis = ['left', 'centerX', 'right', 'spaceX'].includes(action) ? 'x' : 'y';
  const items = [...ids].map(id => ({
    id, box: positions.get(id)!, size: axis === 'x' ? widthOf(id) : heightOf(sheet, id),
  })).sort((a, b) => a.box[axis] - b.box[axis]);
  const start = items[0]!.box[axis];
  const end = Math.max(...items.map(item => item.box[axis] + item.size));
  const gap = (end - start - items.reduce((total, item) => total + item.size, 0)) / (items.length - 1);
  const next = new Map(positions);
  let cursor = start;
  for (const { id, box, size } of items) {
    let value = start;
    if (action === 'right' || action === 'bottom') value = end - size;
    if (action === 'centerX' || action === 'centerY') value = (start + end - size) / 2;
    if (action === 'spaceX' || action === 'spaceY') {
      value = cursor;
      cursor += size + Math.max(0, gap);
    }
    next.set(id, { ...box, [axis]: value });
  }
  return next;
}

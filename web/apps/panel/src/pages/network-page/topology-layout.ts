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

const clamp = (low: number, value: number, high: number) => Math.max(low, Math.min(high, value));

/** Lines meet a card's edge around its middle, each at its own height. */
function spread(index: number, count: number, height: number, step: number) {
  return height / 2 + (count > 1 ? (index - (count - 1) / 2) * Math.min(step, (height - 20) / (count - 1)) : 0);
}

/**
 * Where lines touch an edge: level with where they come from or go to when
 * the edge reaches that far, in order and apart.
 */
export function ports(want: readonly number[], top: number, height: number): number[] {
  const count = want.length;
  const step = Math.min(12, (height - 24) / Math.max(1, count - 1));
  const low = top + 12;
  const high = top + height - 12;
  const blocks: { v: number; n: number }[] = [];
  want.forEach((value, index) => {
    let block = { v: clamp(low, value, high) - index * step, n: 1 };
    while (blocks.length > 0 && blocks.at(-1)!.v > block.v) {
      const previous = blocks.pop()!;
      block = { v: (previous.v * previous.n + block.v * block.n) / (previous.n + block.n), n: previous.n + block.n };
    }
    blocks.push(block);
  });
  return blocks.flatMap(block => Array.from<number>({ length: block.n }).fill(block.v))
    .map((value, index) => clamp(low, value, Math.max(low, high - (count - 1) * step)) + index * step);
}

interface Segment {
  a: string;
  b: string;
  line: Line;
  last: boolean;
  first: boolean;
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
  const hop = new Map<string, number>();
  const lay = (id: string): number => {
    if (hop.has(id)) return hop.get(id)!;
    hop.set(id, 1);
    const feeding = lines.filter(line => line.to === id);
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
    for (const line of lines.filter(each => each.unit === id)) {
      const chain = [id, labelID(line.key)];
      put(at + 1, labelID(line.key));
      for (let column = at + 2; column < 2 * hop.get(line.to)!; column++) {
        chain.push(`d:${line.key}:${column}`);
        put(column, chain.at(-1)!);
      }
      via.set(line.key, chain.slice(2));
      chain.push(line.to);
      for (let index = 0; index < chain.length - 1; index++) {
        const last = index === chain.length - 2;
        segments.push({ a: chain[index]!, b: chain[index + 1]!, line, first: index === 0, last });
      }
      visit(line.to);
    }
  };
  if (on.has(CLIENT)) visit(CLIENT);
  for (const id of on) visit(id);

  const ins = new Map<string, Segment[]>();
  const outs = new Map<string, Segment[]>();
  for (const segment of segments) {
    ins.set(segment.b, [...ins.get(segment.b) ?? [], segment]);
    outs.set(segment.a, [...outs.get(segment.a) ?? [], segment]);
  }
  const h = (id: string) => height.get(id)!;
  const outY = (segment: Segment) => segment.first
    ? spread(segment.line.index, segment.line.count, h(segment.a), 12)
    : h(segment.a) / 2;
  const inY = (segment: Segment) => {
    if (!segment.last) return h(segment.b) / 2;
    const feeding = ins.get(segment.b)!;
    if (feeding.length < 2) return h(segment.b) / 2;
    const order = [...feeding].sort((p, q) => y.get(p.a)! - y.get(q.a)!);
    return spread(order.indexOf(segment), feeding.length, h(segment.b), 16);
  };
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
  // Labels follow the order of the cards they leave, and within a card the order it tries its lines.
  const labels = () => {
    for (let index = 1; index < columns.length; index += 2) {
      columns[index] = columns[index - 1]!.flatMap(id => (outs.get(id) ?? []).map(segment => segment.b));
    }
  };
  const place = () => {
    labels();
    for (const column of columns) {
      let top = 0;
      for (const id of column) {
        y.set(id, top);
        top += h(id) + 28;
      }
    }
    for (let round = 0; round < 4; round++) {
      for (let index = 1; index < columns.length; index++) pack(columns[index]!, forward);
      for (let index = columns.length - 2; index >= 0; index--) pack(columns[index]!, backward);
    }
  };
  // How tangled it reads: first the lines that cross, then how far they climb.
  const cost = () => {
    let crossings = 0;
    let climb = 0;
    for (let index = 1; index < columns.length; index += 2) {
      const at = new Map(columns[index + 1]?.map((id, position) => [id, position]));
      const order = columns[index]!.flatMap(id => (outs.get(id) ?? []).map(segment => at.get(segment.b) ?? 0));
      order.forEach((position, j) => {
        for (let k = 0; k < j; k++) {
          if (order[k]! > position) crossings++;
        }
      });
    }
    for (const segment of segments) {
      climb += Math.abs(y.get(segment.a)! + outY(segment) - y.get(segment.b)! - inY(segment));
    }
    return crossings * 1e5 + climb;
  };
  for (let index = 2; index < columns.length; index += 2) {
    labels();
    const at = new Map(columns[index - 1]!.map((id, position) => [id, position]));
    const weightOf = (id: string, position: number) => ins.has(id)
      ? median(ins.get(id)!.map(segment => at.get(segment.a) ?? 0))
      : 1e3 + position;
    const weight = new Map(columns[index]!.map((id, position) => [id, weightOf(id, position)]));
    columns[index]!.sort((p, q) => weight.get(p)! - weight.get(q)!);
  }
  place();
  let best = cost();
  let left = 240;
  for (let better = true; better && left > 0;) {
    better = false;
    for (let index = 2; index < columns.length; index += 2) {
      const column = columns[index]!;
      for (let j = 0; j < column.length - 1 && left-- > 0; j++) {
        [column[j], column[j + 1]] = [column[j + 1]!, column[j]!];
        place();
        const value = cost();
        if (value < best - 0.5) {
          best = value;
          better = true;
        } else {
          [column[j], column[j + 1]] = [column[j + 1]!, column[j]!];
        }
      }
    }
  }
  place();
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
 * card's labels keep their places beside it in its order, preserving the offset
 * of a direct or reject card from its label.
 */
export function keepPlaces(kept: Positions, laid: Positions, sheet: Sheet): Positions {
  const positions: Positions = new Map([...kept].filter(([id]) => laid.has(id) && !isLabel(id)));
  for (const [id, box] of laid) {
    if (positions.has(id) || isLabel(id) || isLane(id) || !sheet.on.has(id)) continue;
    positions.set(id, clearSpot(positions, sheet, box, id));
  }
  const units = new Map<string, Line[]>();
  for (const line of sheet.lines) units.set(line.unit, [...units.get(line.unit) ?? [], line]);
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
      const previous = kept.get(label);
      if (stub) {
        positions.set(line.to, { x: stub.x, y: stub.y + (previous ? ys[index]! - previous.y : 0) });
      } else {
        const spot = { x: x + LW + TAIL, y: ys[index]! + (LH - SH) / 2 };
        positions.set(line.to, clearSpot(positions, sheet, spot, line.to));
      }
    });
  }
  return positions;
}

export function curveTo([start, from]: [number, number], [x, y]: [number, number]) {
  const dx = x - start;
  const rise = Math.abs(y - from);
  if (dx <= 0 && rise < 72) {
    const below = Math.max(from, y) + 56;
    return {
      d: `C${start + 56} ${from} ${start + 56} ${below} ${start} ${below}H${x}C${x - 56} ${below} ${x - 56} ${y} ${x} ${y}`,
      x: (start + x) / 2,
      y: below,
    };
  }
  // Sample the same cubic as the stroke. Bias labels toward the destination
  // to separate siblings, easing back to the middle for short spans.
  const reach = Math.min(88, rise * 0.45);
  const a = start + Math.max(dx * 0.28, reach);
  const b = x - Math.max(dx * 0.45, reach);
  const t = 0.5 + Math.min(1, Math.max(0, dx / 240)) / 6;
  const u = 1 - t;
  return {
    d: `C${a} ${from} ${b} ${y} ${x} ${y}`,
    x: u ** 3 * start + 3 * u * u * t * a + 3 * u * t * t * b + t ** 3 * x,
    y: from + (y - from) * t * t * (3 - 2 * t),
  };
}

export interface Drawn {
  d: string;
  label: Box;
  /** Where the line meets its target. */
  end: { x: number; y: number };
}

/** A rule follows its curve unless the user is dragging the rule itself. */
export function drawLines(sheet: Sheet, at: (id: string) => Box | undefined, sorting?: string): Map<string, Drawn> {
  interface Course { line: Line; y?: number; target: Box; stops: [number, number, number][] }
  const courses: Course[] = [];
  for (const line of sheet.lines) {
    const a = at(line.unit);
    const label = at(labelID(line.key));
    const target = at(line.to);
    if (!a || !label || !target) continue;
    const stops: [number, number, number][] = [
      [a.x + CW, a.x + CW, a.y + sheet.cardHeight(line.unit) / 2],
      [label.x, label.x + LW, label.y + LH / 2],
    ];
    for (const lane of label.via ?? []) {
      const box = at(lane);
      if (box?.w === undefined || box.x < stops.at(-1)![1] || box.x + box.w >= target.x) continue;
      stops.push([box.x, box.x + box.w, box.y]);
    }
    courses.push({ line, stops, target });
  }
  const group = (key: (course: Course) => string) => {
    const out = new Map<string, Course[]>();
    for (const course of courses) out.set(key(course), [...out.get(key(course)) ?? [], course]);
    return out;
  };
  for (const [id, into] of group(course => course.line.to)) {
    into.sort((p, q) => p.stops.at(-1)![2] - q.stops.at(-1)![2]);
    const ends = ports(into.map(course => course.stops.at(-1)![2]), into[0]!.target.y, heightOf(sheet, id));
    ends.forEach((value, index) => {
      into[index]!.y = value;
    });
  }
  const out = new Map<string, Drawn>();
  for (const course of courses) {
    const { stops, target } = course;
    const slot = stops[1]!;
    let label = { x: slot[0], y: slot[2] - LH / 2 };
    const follow = sorting !== labelID(course.line.key);
    if (follow) stops.splice(1, 1);
    stops.push([target.x, target.x, course.y!]);
    let d = `M${stops[0]![0]} ${stops[0]![2]}`;
    for (let index = 1; index < stops.length; index++) {
      const from = stops[index - 1]!;
      const [left, right, y] = stops[index]!;
      const curve = curveTo([from[1], from[2]], [left, y]);
      d += curve.d;
      if (follow && index === 1) label = { x: curve.x - LW / 2, y: curve.y - LH / 2 };
      if (right > left) d += `H${right}`;
    }
    out.set(course.line.key, { d, end: { x: target.x, y: course.y! }, label });
  }
  return out;
}

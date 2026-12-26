import type { Mark } from './map-marks';
import type { NetLink, Scene } from './network-model';

import { SITE } from './network-model';
import { clamp } from './map-projection';

/** A point on the window. */
export type Point = readonly [number, number];

/** The links between two marks, whichever way each goes. */
export interface Pair {
  id: string;
  links: NetLink[];
  /** The marks' ids in a fixed order, so both ways are one line. */
  ends: readonly [string, string];
}

/** A line between two marks, or a loop for links within one mark. */
export interface Line {
  id: string;
  to: string;
  /** Some of its links are broken. */
  bad: boolean;
  /** All of its links are broken. */
  cut: boolean;
  /** It fades for having nothing to do with what is in focus. */
  dim: boolean;
  from: string;
  /** What is in focus passes it. */
  lit: boolean;
  /** The width its traffic adds. */
  load: number;
  /** Every visible hop is new in the draft. */
  preview?: boolean;
  /** A trace runs along it, from its start to its end or both ways. */
  path?: 'both' | 'forth';
  links: readonly NetLink[];
  /** Directions with measured traffic, relative to the order of the marks. */
  arrows?: { direction: 'upload' | 'download'; reverse: boolean }[];
}

/** The links that show, by the marks they join. */
export function pairLinks(links: readonly NetLink[], markOf: ReadonlyMap<string, Mark>): Pair[] {
  const pairs = new Map<string, Pair>();
  for (const link of links) {
    const from = markOf.get(link.from)?.id;
    const to = markOf.get(link.to)?.id;
    if (from === undefined || to === undefined) continue;
    const ends = from < to ? [from, to] as const : [to, from] as const;
    const id = ends.join('|');
    const pair = pairs.get(id);
    if (pair) pair.links.push(link);
    else pairs.set(id, { ends, id, links: [link] });
  }
  return [...pairs.values()];
}

/** The width traffic adds to a line, by its root: a pixel at 70 megabits a second, and no more. */
function widthOf(links: readonly NetLink[]): number {
  const bytes = links.reduce((sum, { rate }) => sum + (rate ? rate.download + rate.upload : 0), 0);
  return Math.min(1, Math.sqrt((bytes * 8) / 1e6) * 0.12);
}

/** A shared stroke needs only one arrow per direction and colour. */
function trafficOf(links: readonly NetLink[], markOf: ReadonlyMap<string, Mark>, start: string) {
  const arrows: NonNullable<Line['arrows']> = [];
  for (const { broken, from, rate } of links) {
    if (!rate || broken) continue;
    const forward = markOf.get(from)?.id === start;
    for (const direction of ['upload', 'download'] as const) {
      if (rate[direction] <= 0) continue;
      const reverse = direction === 'upload' ? !forward : forward;
      if (!arrows.some(arrow => arrow.direction === direction && arrow.reverse === reverse)) {
        arrows.push({ direction, reverse });
      }
    }
  }
  return arrows.length ? arrows : undefined;
}

/**
 * The map's lines as what is in focus leaves them. One it lights shows the
 * state and the traffic of the links it is about; a trace's run the way its
 * traffic goes and on from its last nodes to where the traced address is.
 */
export function linesOf(
  pairs: readonly Pair[], markOf: ReadonlyMap<string, Mark>, scene: Scene | null, tracing: boolean,
): Line[] {
  const lines = pairs.map(({ ends: [a, b], id, links }): Line => {
    const chosen = scene ? links.filter(link => scene.links.has(link.key)) : [];
    const lit = chosen.length > 0;
    const shown = lit ? chosen : links;
    const broken = shown.filter(link => link.broken).length;
    const line: Line = {
      bad: broken > 0, cut: broken === shown.length, dim: scene !== null && !lit,
      from: a, id, links, lit, load: widthOf(shown), to: b,
      ...(shown.every(link => link.preview) && { preview: true }),
    };
    if (!tracing || !lit) return { ...line, arrows: trafficOf(shown, markOf, a) };
    const forth = chosen.filter(link => markOf.get(link.from)?.id === a).length;
    if (forth === 0) return { ...line, from: b, path: 'forth', to: a };
    return { ...line, path: forth === chosen.length ? 'forth' : 'both' };
  });
  const exits = new Set<string>();
  for (const key of scene?.links ?? []) {
    const [from, to] = key.split('>');
    const exit = to === SITE && from ? markOf.get(from)?.id : undefined;
    if (exit !== undefined) exits.add(exit);
  }
  for (const from of exits) {
    const id = `${from}|${SITE}`;
    lines.push({ bad: false, cut: false, dim: false, from, id, links: [], lit: true, load: 0, path: 'forth', to: SITE });
  }
  return lines;
}

/** How far off the nearest place of something is that comes round again after so many pixels. */
export const nearer = (far: number, round: number) => far - Math.round(far / round) * round;

/** A line's ends on the shorter way between them round the world, where the middle of that is nearest to a point. */
export function wayOf(from: Point, to: Point, round: number, point: number): readonly [Point, Point] {
  const far = nearer(to[0] - from[0], round);
  const start = point + nearer(from[0] + far / 2 - point, round) - far / 2;
  return [[start, from[1]], [start + far, to[1]]];
}

/**
 * A curve that stands off its chord by a share of its length, the same from
 * whichever end it starts, so a line keeps its shape as the map zooms.
 */
export function curve(from: Point, to: Point, bend: number): Point[] {
  const steep = Math.abs(to[0] - from[0]) < Math.abs(to[1] - from[1]) * 0.25;
  const turned = steep ? to[1] < from[1] : to[0] < from[0];
  const [[x0, y0], [x1, y1]] = turned ? [to, from] : [from, to];
  const [dx, dy] = [x1 - x0, y1 - y0];
  const side = steep ? -bend : bend;
  const [mx, my] = [(x0 + x1) / 2 + dy * side, (y0 + y1) / 2 - dx * side];
  const count = clamp(12, Math.round(Math.hypot(dx, dy) / 9), 90);
  const points = Array.from({ length: count + 1 }, (_, index): Point => {
    const t = index / count;
    const u = 1 - t;
    return [u * u * x0 + 2 * u * t * mx + t * t * x1, u * u * y0 + 2 * u * t * my + t * t * y1];
  });
  return turned ? points.reverse() : points;
}

/** The loop reaches 54px from the centre, with 12px clear of the legend or a sheet. */
export const LOOP_ROOM = 66;

/** A cubic loop leaves the mark and returns on its other side. */
export function loopAt([x, y]: Point, bottom: number): Point[] {
  const height = y + LOOP_ROOM < bottom ? 72 : -72;
  return Array.from({ length: 33 }, (_, index): Point => {
    const t = index / 32;
    const u = 1 - t;
    return [x + 3 * t * u * (t - u) * 68, y + 3 * t * u * height];
  });
}

/** How far along a curve each of its points lies. */
export function lengthsOf(points: readonly Point[]): number[] {
  const along = [0];
  for (let index = 1; index < points.length; index++) {
    const [[x0, y0], [x1, y1]] = [points[index - 1]!, points[index]!];
    along.push(along[index - 1]! + Math.hypot(x1 - x0, y1 - y0));
  }
  return along;
}

/** How far a point is from a curve, and where on it, from 0 to 1, the nearest point lies. */
export function nearest([x, y]: Point, points: readonly Point[]): { distance: number; t: number } {
  let best = { distance: Number.POSITIVE_INFINITY, t: 0 };
  for (let index = 1; index < points.length; index++) {
    const [x0, y0] = points[index - 1]!;
    const [dx, dy] = [points[index]![0] - x0, points[index]![1] - y0];
    const t = clamp(0, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy || 1), 1);
    const distance = Math.hypot(x - x0 - dx * t, y - y0 - dy * t);
    if (distance < best.distance) best = { distance, t: (index - 1 + t) / (points.length - 1) };
  }
  return best;
}

/** The bends a line may take, in the order it tries them, and the longest line that takes them whole. */
export const BENDS = [0.2, 0.26, 0.14, 0.32, 0.08, -0.08, -0.14, -0.2, -0.26, -0.32, 0.42, -0.42] as const;
const FULL = 600;
/** How close, in pixels, a line may pass a mark it does not serve. */
const CLEAR = 4;

/** How much of its bend a line of this length takes, so that a long one does not arch over half the map. */
export const shareOf = (length: number) => Math.min(FULL, length) / Math.max(1, length);

/**
 * The first bend that keeps a line clear of what it has nothing to do with,
 * each a point and the room it takes, or the one that keeps furthest from
 * it. The bend it has goes first, so it stays while it does.
 */
export function bendFor(
  [from, to]: readonly [Point, Point], share: number, others: readonly (readonly [Point, number])[], kept?: number,
): number {
  let best: { bend: number; room: number } = { bend: BENDS[0], room: Number.NEGATIVE_INFINITY };
  for (const bend of kept === undefined ? BENDS : [kept, ...BENDS]) {
    const points = curve(from, to, bend * share);
    let [left, top, right, bottom] = [...from, ...from];
    for (const [x, y] of points) {
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
    let room = Number.POSITIVE_INFINITY;
    for (const [[x, y], radius] of others) {
      // What stands clear of all of the curve, or further off than the nearest so far, is not measured.
      if (Math.max(left - x, x - right, top - y, y - bottom) - radius >= Math.min(room, CLEAR)) continue;
      room = Math.min(room, nearest([x, y], points).distance - radius);
    }
    if (room >= CLEAR) return bend;
    if (room > best.room) best = { bend, room };
  }
  return best.bend;
}

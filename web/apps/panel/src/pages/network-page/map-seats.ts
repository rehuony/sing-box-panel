import type { Point } from './map-lines';

import { clamp } from './map-projection';

/** A rectangle on the window: its left, top, right and bottom. */
export type Box = readonly [number, number, number, number];

export interface Size {
  width: number;
  height: number;
}

export const meets = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
export function grow([left, top, right, bottom]: Box, by: number): Box {
  return [left - by, top - by, right + by, bottom + by];
}
const around = ([x, y]: Point, across: number, down = across): Box => [x - across, y - down, x + across, y + down];
/** The area two boxes have in common. */
function shared(a: Box, b: Box) {
  const across = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const down = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return Math.max(0, across) * Math.max(0, down);
}

/** A side a name took, and how many points of lines crossed it there, unless the map has changed its scale since. */
export interface Stay {
  side: number;
  crossed?: number;
}

/** A mark whose name looks for a side to stand on. */
export interface Named {
  at: Point;
  /** The name shows now. */
  on: boolean;
  /** It fades for having nothing to do with what is chosen. */
  dim: boolean;
  /** The higher takes its side first. */
  rank: number;
  /** The name's height. */
  tall: number;
  /** The name's width. */
  wide: number;
  /** The name shows wherever it hides least. */
  must: boolean;
  /** The side the name is on, or was on last. */
  side?: number;
  /** The name shows where there is room for it. */
  want: boolean;
  radius: number;
  /** Where those sides are covered, the name hides until that is over, and takes no other. */
  waits: boolean;
  /** The sides it goes back to, or stays on, while they are clear, the first before the next. */
  stays: readonly Stay[];
}

/** Where a name stands: its side, how far from its mark, and the room it takes. */
export interface NameSeat {
  box: Box;
  side: number;
  offset: Point;
  /** How many points of lines cross it there; not counted while the hand has the map. */
  crossed?: number;
}

/** The sides on which a name stands about the middle of its mark. */
export const CENTRED: readonly number[] = [2, 3, 8, 9];
/** Where such a name starts from its mark: with their middles in line, or as far aside as keeps it in the window. */
export function centredAt(x: number, wide: number, width: number) {
  return clamp(-wide - 6, clamp(6 - x, -wide / 2, width - 6 - wide - x), 6);
}

/**
 * Where a name may stand from its mark: beside, under and over it, then under
 * and over it starting or ending at it. The last two stand off, for a name
 * that has to show.
 */
function sidesOf({ at: [x], radius, tall, wide }: Named, width: number): Point[] {
  // The edge of a mark that is chosen fits in there, so choosing it moves no name.
  const gap = radius + 5;
  const inside = centredAt(x, wide, width);
  return [
    [gap, -tall / 2], [-gap - wide, -tall / 2],
    [inside, gap - 1], [inside, 1 - gap - tall],
    [-radius, gap - 1], [-radius, 1 - gap - tall], [radius - wide, gap - 1], [radius - wide, 1 - gap - tall],
    [inside, -gap - 8 - tall], [inside, gap + 8],
  ];
}

/** The sides that touch their mark, in the order a name tries them. */
const BESIDE = [0, 1, 2, 3, 4, 5, 6, 7];

/**
 * A side for each name on which it covers no mark, no other name and no
 * line, or none where there is no such side; a name that has to show takes
 * the one that hides least. A name keeps its side while that is clear, at one
 * scale while it is as clear as it was when the name took it, and while the
 * hand moves the map whatever it meets.
 */
export function seatNames<T extends Named>(marks: readonly T[], { early, moving, strokes, taken, window: view }: {
  /** The view comes from another scale, and the lines are not yet as they will be at this one. */
  early: boolean;
  /** The hand has the map. */
  moving: boolean;
  /** Points of the lines names stay off. */
  strokes: readonly Point[];
  /** What else lies over the map. */
  taken: readonly Box[];
  window: Size;
}): Map<T, NameSeat> {
  const seats = new Map<T, NameSeat>();
  const covered = [...taken];
  for (const mark of [...marks].sort((a, b) => b.rank - a.rank)) {
    if (!mark.want) continue;
    const { at: [x, y], radius, tall, wide } = mark;
    const offsets = sidesOf(mark, view.width);
    const boxOf = (side: number): Box => {
      const [dx, dy] = offsets[side]!;
      return [x + dx, y + dy, x + dx + wide, y + dy + tall];
    };
    const kept = mark.on ? mark.side : undefined;
    let side: number | undefined;
    let crossed: number | undefined;
    if (moving && kept !== undefined) {
      side = kept;
    } else {
      const over = (box: Box) => Math.max(0, 4 - box[0], box[2] - view.width + 4, 4 - box[1], box[3] - view.height + 4);
      // No line that stays this far off the mark meets its name on any side.
      const reach = wide + tall + radius + 20;
      const passing = strokes.filter(([sx, sy]) => Math.abs(sx - x) < reach && Math.abs(sy - y) < reach);
      const crossings = (box: Box) =>
        passing.filter(([sx, sy]) => sx > box[0] - 1 && sx < box[2] + 1 && sy > box[1] + 1 && sy < box[3] - 1).length;
      const clear = (index: number, across: number, down: number) => {
        const box = boxOf(index);
        return !marks.some(each =>
          each !== mark && meets(box, around(each.at, each.radius + across, each.radius + down)));
      };
      const uncrossed = (sides: readonly number[]) => sides.find(index => crossings(boxOf(index)) === 0);
      const order = mark.side !== undefined && mark.side < BESIDE.length
        ? [mark.side, ...BESIDE.filter(index => index !== mark.side)]
        : BESIDE;
      const free = order.filter(index => over(boxOf(index)) === 0 && !covered.some(box => meets(box, boxOf(index))));
      // Closer beside another mark a name reads as that one's.
      const tight = free.filter(index => clear(index, 14, 6));
      const near = tight.length > 0 ? tight : free.filter(index => clear(index, 4, 3));
      const good = mark.stays.filter(({ crossed: before, side: index }) => {
        if (over(boxOf(index)) > 0) return false;
        if (before === undefined) return clear(index, 14, 6) && crossings(boxOf(index)) === 0;
        return clear(index, 4, 3) && (early || crossings(boxOf(index)) <= before);
      });
      const stay = good.find(each => free.includes(each.side));
      if (!stay && good.length > 0 && mark.waits) continue;
      side = stay?.side ?? uncrossed(tight.filter(index => clear(index, 14, 8))) ?? uncrossed(near);
      if (side === undefined) {
        // Lines cross every side: the one they cross least. A name that has to show weighs all it would hide, being
        // cut off by the window first, and does not leave its side for a line or two.
        const cost = (index: number) => {
          const box = boxOf(index);
          if (!mark.must) return crossings(box);
          let sum = (index === kept ? 0 : 12) + over(box) * 20 + crossings(box) * 3;
          // What lies over the map hides all of a name, which no mark under it is worth.
          if (taken.some(each => meets(box, each))) sum += 400;
          else if (covered.some(each => meets(box, each))) sum += 60;
          for (const each of marks) {
            if (each !== mark && meets(box, around(each.at, each.radius + 2))) sum += each.dim ? 12 : 90;
          }
          return sum;
        };
        const choices = mark.must ? [...(kept === undefined ? [] : [kept]), ...order, 8, 9] : near;
        let least = Number.POSITIVE_INFINITY;
        for (const index of choices) {
          const each = cost(index);
          if (each >= least) continue;
          least = each;
          side = index;
        }
      }
      if (side !== undefined) crossed = stay?.crossed ?? crossings(boxOf(side));
    }
    if (side === undefined) continue;
    const box = boxOf(side);
    covered.push(box);
    seats.set(mark, { box, crossed, offset: offsets[side]!, side });
  }
  return seats;
}

/** Which side of its mark a name is on, by its seat. */
export const NAME_SIDES = ['right', 'left', 'below', 'above', 'below', 'above', 'below', 'above', 'above', 'below'] as const;

type ListSide
  = | 'above' | 'aboveFar' | 'below' | 'belowFar' | 'left' | 'leftAbove' | 'leftBelow' | 'leftUp'
    | 'right' | 'rightAbove' | 'rightBelow' | 'rightUp';

/** What a list opens beside: a mark, with its name as it stood when the list opened, or a line. */
export type Anchor
  = | { kind: 'line'; points: readonly Point[] }
    | { kind: 'mark'; radius: number; name?: { box: Box; side: typeof NAME_SIDES[number]; tall: number } };

/** Where a list stands, and the side it keeps while it is open. */
export interface ListSeat {
  box: Box;
  side: ListSide;
}

function listSides(anchor: Anchor, { height: tall, width: wide }: Size): Partial<Record<ListSide, Point>> {
  if (anchor.kind === 'line') {
    return {
      leftAbove: [-10 - wide, -10 - tall], leftBelow: [-10 - wide, 10],
      rightAbove: [10, -10 - tall], rightBelow: [10, 10],
    };
  }
  const gap = anchor.radius + 6;
  // As far from the name, where that stands in between.
  const past = (side: 'above' | 'below') => gap + (anchor.name?.side === side ? anchor.name.tall + 4 : 0);
  return {
    above: [-wide / 2, -past('above') - tall],
    aboveFar: [-wide / 2, -past('above') - tall - 10],
    below: [-wide / 2, past('below')],
    belowFar: [-wide / 2, past('below') + 10],
    left: [-gap - wide, -19],
    leftUp: [-gap - wide, 19 - tall],
    right: [gap, -19],
    rightUp: [gap, 19 - tall],
  };
}

/**
 * Where a list stands: on the side that hides the fewest marks, those its own
 * links lead to first, whole in the window and beside the panel where a side
 * has the room, and rather not on its mark's name. It keeps the side it opened
 * on, and moves with what it is about.
 */
export function seatList(anchor: Anchor, where: { at: Point; there: Point }, list: Size, surroundings: {
  bars: readonly Box[];
  panel: Box | null;
  window: Size;
  /** The other marks, where they will stand, each with what hiding it costs. */
  marks: readonly { at: Point; cost: number; radius: number }[];
}, kept?: ListSide): ListSeat {
  const { at, there } = where;
  const { bars, marks, panel, window: view } = surroundings;
  const { height: tall, width: wide } = list;
  const offsets = listSides(anchor, list);
  const down = (top: number) => clamp(8, top, Math.max(8, view.height - tall - 8));
  // Beside the panel it ends where that begins.
  const across = (left: number, top: number) => {
    const end = panel && top < panel[3] + 6 && top + tall > panel[1] - 6 ? panel[0] - 6 : view.width - 8;
    return clamp(8, left, Math.max(8, end - wide));
  };
  const boxAt = (side: ListSide, [x, y]: Point): Box => {
    const [dx, dy] = offsets[side]!;
    let [left, top] = [x + dx, y + dy];
    if (anchor.kind === 'line') {
      top = down(top);
      left = across(left, top);
    } else if (side.startsWith('above') || side.startsWith('below')) {
      left = across(left, top);
    } else {
      top = down(top);
      // A name over or under the mark reaches out on this side too.
      const name = anchor.name?.box ?? [0, 0, 0, 0];
      if (top < y + name[3] + 4 && top + tall > y + name[1] - 4) {
        left = side.startsWith('right') ? Math.max(left, x + name[2] + 6) : Math.min(left, x + name[0] - 6 - wide);
      }
    }
    return [left, top, left + wide, top + tall];
  };
  /** The share of the list that the window would cut off or the panel hide. */
  const lost = (box: Box) => {
    const seen = shared(box, [7, 7, view.width - 7, view.height - 7]) - (panel ? shared(box, grow(panel, 5)) : 0);
    return 1 - seen / (wide * tall);
  };
  const costOf = (side: ListSide) => {
    const box = boxAt(side, there);
    let cost = lost(box) * 1000 + bars.filter(bar => meets(box, bar)).length * 4;
    for (const mark of marks) {
      if (meets(box, around(mark.at, mark.radius + 4))) cost += mark.cost;
    }
    if (anchor.kind === 'line') return cost + anchor.points.filter(([x, y]) => x > box[0] && x < box[2] && y > box[1] && y < box[3]).length / 10;
    if (anchor.name && side.startsWith(anchor.name.side)) cost += 0.5;
    return cost + (side === 'right' || side === 'left' ? 0 : side.endsWith('Far') ? 1 : 0.6);
  };
  let side = kept;
  if (side === undefined || offsets[side] === undefined || lost(boxAt(side, there)) > 0.001) {
    const order: ListSide[] = anchor.kind === 'line'
      ? ['rightBelow', 'rightAbove', 'leftBelow', 'leftAbove']
      : ['right', 'left', 'below', 'above', 'rightUp', 'leftUp', 'belowFar', 'aboveFar'];
    let least = Number.POSITIVE_INFINITY;
    for (const each of order) {
      const cost = costOf(each);
      if (cost >= least) continue;
      least = cost;
      side = each;
    }
  }
  return { box: boxAt(side!, at), side: side! };
}

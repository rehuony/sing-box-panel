import { describe, expect, it } from 'vitest';

import type { Point } from '@/pages/network-page/map-lines';
import type { Box, Named, NameSeat } from '@/pages/network-page/map-seats';

import { seatNames } from '@/pages/network-page/map-seats';

function named(at: Point): Named {
  return {
    at, dim: false, must: false, on: false, radius: 7, rank: 1, stays: [], tall: 20, waits: false, want: true, wide: 60,
  };
}
const around = {
  early: false, moving: false, strokes: [] as Point[], taken: [] as Box[], window: { height: 600, width: 900 },
};

/** The mark once its name stands there. */
function settled(mark: Named, { crossed, side }: NameSeat): Named {
  return { ...mark, on: true, side, stays: [{ crossed, side }] };
}

describe('names of the map', () => {
  it('moves no name for what is chosen: one its panel covers hides, and comes back where it was', () => {
    const [mark, other] = [named([200, 300]), named([600, 300])];
    const before = seatNames([mark, other], around);
    const [seat, otherSeat] = [before.get(mark)!, before.get(other)!];
    const picked = { ...settled(mark, seat), must: true, rank: 401 };
    const covered = { ...settled(other, otherSeat), waits: true };

    const open = seatNames([picked, covered], { ...around, taken: [[610, 200, 890, 500]] });
    expect(open.get(picked)).toEqual(seat);
    expect(open.has(covered)).toBe(false);

    // The view comes back from another scale, and a line that is not yet where it will be lies over the name.
    const back = { ...settled(other, otherSeat), on: false };
    expect(seatNames([back], { ...around, early: true, strokes: [[630, 300]] }).get(back)).toEqual(otherSeat);
  });
});

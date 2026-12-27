import { describe, expect, it } from 'vitest';

import { throwOf } from '@/pages/network-page/map-motion';

/** Where a hand was every ten milliseconds, each time this many pixels on. */
const moving = (step: number) => Array.from({ length: 10 }, (_, index) => ({ at: index * 10, x: index * step, y: 0 }));

describe('motion of the map', () => {
  it('goes on at the speed of the hand that let go of it, unless that was slow or had come to rest', () => {
    expect(throwOf(moving(10), 95)).toEqual([1, 0]);
    expect(throwOf(moving(2), 95)).toBeNull();
    expect(throwOf(moving(10), 170)).toBeNull();
  });
});

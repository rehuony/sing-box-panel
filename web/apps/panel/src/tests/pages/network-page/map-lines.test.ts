import { describe, expect, it } from 'vitest';

import type { Mark } from '@/pages/network-page/map-marks';
import type { NetLink } from '@/pages/network-page/network-model';

import { linesOf, pairLinks, wayOf } from '@/pages/network-page/map-lines';

function link(from: string, to: string, broken = false): NetLink {
  return { broken, from, key: `${from}>${to}`, offline: false, to };
}
const mark = (id: string) => ({ id }) as Mark;

// a1 and a2 share a mark.
const markOf = new Map([['a1', mark('A')], ['a2', mark('A')], ['b', mark('B')], ['c', mark('C')]]);
const pairs = pairLinks([link('a1', 'a2'), link('a1', 'b', true), link('b', 'a2'), link('c', 'b', true)], markOf);

describe('lines of the map', () => {
  it('draws one line between two marks and none within one, cut once all its links are broken', () => {
    expect(linesOf(pairs, markOf, null, false)).toMatchObject([
      { bad: true, cut: false, dim: false, from: 'A', to: 'B' },
      { bad: true, cut: true, dim: false, from: 'B', to: 'C' },
    ]);
  });

  it('runs a trace the way its traffic goes, on to where it leaves for, and fades the rest', () => {
    const scene = { links: new Set(['b>a2', 'a2>site']), places: new Set(['b', 'a2', 'site']) };
    expect(linesOf(pairs, markOf, scene, true)).toMatchObject([
      { bad: false, dim: false, from: 'B', path: 'forth', to: 'A' },
      { dim: true },
      { dim: false, from: 'A', path: 'forth', to: 'site' },
    ]);
  });

  it('joins two marks the shorter way round the world, where that is nearest to the middle of the window', () => {
    expect(wayOf([100, 0], [1500, 0], 1600, 500)).toEqual([[100, 0], [-100, 0]]);
    expect(wayOf([100, 0], [1500, 0], 1600, 1100)).toEqual([[1700, 0], [1500, 0]]);
  });
});

import { describe, expect, it } from 'vitest';

import type { Mark } from '@/pages/network-page/map-marks';
import type { NetLink } from '@/pages/network-page/network-model';

import { linesOf, loopAt, nearest, pairLinks, wayOf } from '@/pages/network-page/map-lines';

function link(from: string, to: string, broken = false): NetLink {
  return { broken, from, key: `${from}>${to}`, offline: false, to };
}
const mark = (id: string) => ({ id }) as Mark;

// a1 and a2 share a mark.
const markOf = new Map([['a1', mark('A')], ['a2', mark('A')], ['b', mark('B')], ['c', mark('C')]]);
const pairs = pairLinks([link('a1', 'a2'), link('a1', 'b', true), link('b', 'a2'), link('c', 'b', true)], markOf);

describe('lines of the map', () => {
  it('keeps a clickable loop when marks merge and cuts a line only once all its links are broken', () => {
    expect(linesOf(pairs, markOf, null, false)).toMatchObject([
      { bad: false, from: 'A', links: [{ key: 'a1>a2' }], to: 'A' },
      { bad: true, cut: false, dim: false, from: 'A', to: 'B' },
      { bad: true, cut: true, dim: false, from: 'B', to: 'C' },
    ]);
    expect(nearest([100, 152], loopAt([100, 100], 300)).distance).toBeLessThan(9);
    expect(nearest([100, 48], loopAt([100, 100], 130)).distance).toBeLessThan(9);
  });

  it('points measured upload toward the exit and download back, regardless of mark order', () => {
    const rate = { at: 'now', download: 60, upload: 20 };
    const measured = pairLinks([
      { ...link('b', 'a2'), rate }, { ...link('a1', 'b', true), rate },
      { ...link('a1', 'a2'), rate: { ...rate, download: 0 } },
    ], markOf);
    const [cross, local] = linesOf(measured, markOf, null, false);
    expect(cross?.arrows).toEqual([{ direction: 'upload', reverse: true }, { direction: 'download', reverse: false }]);
    expect(local?.arrows).toEqual([{ direction: 'upload', reverse: false }]);
  });

  it('runs a trace the way its traffic goes, on to where it leaves for, and fades the rest', () => {
    const scene = { links: new Set(['b>a2', 'a2>site']), places: new Set(['b', 'a2', 'site']) };
    expect(linesOf(pairs, markOf, scene, true)).toMatchObject([
      { dim: true },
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

import { describe, expect, it } from 'vitest';

import type { Catalog, Plan } from '@/pages/network-page/routing-graph';

import { join, RoutingGraph, setRest, tidyPlan, ungroup, unlink } from '@/pages/network-page/routing-graph';
import { drawLines, heightOf, keepPlaces, labelID, layoutSheet } from '@/pages/network-page/topology-layout';

const catalog: Catalog = {
  fleet: new Map(['hk', 'jp', 'de', 'us'].map(id => [id, { name: id.toUpperCase() }])),
  imported: new Map([['sn_ai', { name: 'AI', protocol: 'vless', source: 'Provider' }]]),
};

// The client sends video to hk and the rest to jp; hk sends ai out of the
// imported node and the rest direct; jp rejects ads.
const plan: Plan = {
  groups: [],
  tables: [
    { lines: [{ sets: ['video'], target: 'hk' }], rest: 'jp', unit: 'client' },
    { lines: [{ sets: ['ai'], target: 'sn_ai' }], rest: 'direct', unit: 'hk' },
    { lines: [{ sets: ['ads'], target: 'reject' }], rest: 'direct', unit: 'jp' },
  ],
};

describe('routing graph', () => {
  it('keeps default direct traffic off the canvas until connected and preserves the dropped exit position', () => {
    const graph = new RoutingGraph({ groups: [], tables: [] }, catalog);
    const keep = new Set<string>();
    const sheet = () => {
      const on = graph.onSheet(keep);
      return { cardHeight: () => 60, lines: graph.drawn(on, keep), on };
    };
    expect(layoutSheet(sheet()).size).toBe(0);
    keep.add('client');
    const positions = layoutSheet(sheet());
    expect([...positions.keys()]).toEqual(['client']);

    // The newly bound exit has a drop position but no previous rule label.
    const dropped = { x: 625, y: 180 };
    keep.add('client~direct');
    positions.set('client~direct', dropped);
    const connected = sheet();
    const placed = keepPlaces(positions, layoutSheet(connected), connected);
    expect(placed.get('client~direct')).toEqual(dropped);
  });

  it('restores a standalone fleet node whose only destination is reject', () => {
    const graph = new RoutingGraph({ groups: [], tables: [{ unit: 'hk', lines: [], rest: 'reject' }] }, catalog);
    const on = graph.onSheet(new Set());
    expect([...on]).toEqual(['hk']);
    expect(graph.drawn(on).map(line => line.to)).toEqual(['hk~reject']);
  });

  it('reads one line for each place a unit sends traffic, follows sets along them and refuses loops', () => {
    const graph = new RoutingGraph(plan, catalog);
    expect(graph.lines('client').map(line => [line.to, line.sets, line.rest])).toEqual([['hk', ['video'], false], ['jp', [], true]]);
    expect(graph.lines('jp').map(line => line.to)).toEqual(['jp~reject', 'jp~direct']);
    // de has no table: it is an exit, with nothing to draw.
    expect(graph.isExit('de')).toBe(true);
    expect(graph.lines('de')[0]?.quiet).toBe(true);

    expect(graph.pathOf('ai').routes).toEqual([[{ id: 'client' }, { from: 'client', id: 'jp', rest: true }, { from: 'jp', id: 'jp~direct', rest: true }]]);
    expect(graph.traceOf(['video', 'ai']).routes).toEqual([[{ id: 'client' }, { from: 'client', id: 'hk', set: 'video' }, { from: 'hk', id: 'sn_ai', set: 'ai' }]]);
    expect(graph.why('hk', 'client')).toBe('client');
    expect(graph.why('jp', 'hk')).toBe('');
    expect(new RoutingGraph(setRest(plan, 'hk', 'client'), catalog).why('hk', 'hk')).toBe('self');
    expect(new RoutingGraph(setRest(plan, 'jp', 'hk'), catalog).why('hk', 'jp')).toBe('loop');
  });

  it('moves lines and tables to a group a node joins, and back to its first member when ungrouped', () => {
    const { group, plan: grouped } = join(plan, catalog, 'de', 'jp', 'Far', 'group_far');
    expect(group).toBe('group_far');
    expect(grouped.groups).toEqual([{ id: 'group_far', kind: 'fleet', members: ['jp', 'de'], mode: 'urltest', name: 'Far' }]);
    expect(grouped.tables).toEqual([
      { lines: [{ sets: ['video'], target: 'hk' }], rest: 'group_far', unit: 'client' },
      { lines: [{ sets: ['ai'], target: 'sn_ai' }], rest: 'direct', unit: 'hk' },
      { lines: [{ sets: ['ads'], target: 'reject' }], rest: 'direct', unit: 'group_far' },
    ]);
    const graph = new RoutingGraph(grouped, catalog);
    expect(graph.place('jp')).toBeUndefined();
    expect(graph.places().map(place => place.id)).toEqual(['client', 'hk', 'us', 'sn_ai', 'group_far']);

    const { first, plan: back } = ungroup(grouped, 'group_far');
    expect(first).toBe('jp');
    expect(back).toEqual(plan);
  });

  it('sends a removed line\'s sets the rest\'s way, and drops tables that send everything direct', () => {
    expect(unlink(plan, 'hk', 'sn_ai').tables.map(table => table.unit)).toEqual(['client', 'jp']);
    expect(unlink(plan, 'client', 'jp').tables[0]).toEqual({ lines: [{ sets: ['video'], target: 'hk' }], rest: 'reject', unit: 'client' });
    expect(tidyPlan({ groups: [], tables: [{ lines: [{ sets: ['a'], target: 'hk' }, { sets: ['b', 'a'], target: 'hk' }], rest: 'direct', unit: 'us' }] }).tables)
      .toEqual([{ lines: [{ sets: ['a', 'b'], target: 'hk' }], rest: 'direct', unit: 'us' }]);
  });

  it('keeps a moved direct card independent of its rule and the other direct card', () => {
    const graph = new RoutingGraph(plan, catalog);
    const on = graph.onSheet(new Set());
    const sheet = { cardHeight: () => 60, lines: graph.drawn(on), on };
    const laid = layoutSheet(sheet);
    const target = { x: 900, y: 420 };
    const kept = keepPlaces(new Map(laid).set('jp~direct', target), laid, sheet);
    expect(kept.get('jp~direct')).toEqual(target);
    expect(kept.get('hk~direct')).toEqual(laid.get('hk~direct'));
    expect(kept.get(labelID('jp>jp~direct'))).toEqual(laid.get(labelID('jp>jp~direct')));
  });

  it('moves the rule along the whole curve when a terminal is dragged', () => {
    const graph = new RoutingGraph(plan, catalog);
    const on = graph.onSheet(new Set());
    const sheet = { cardHeight: () => 52, lines: graph.drawn(on), on };
    const positions = layoutSheet(sheet);
    const draw = () => drawLines(sheet, id => positions.get(id)).get('hk>hk~direct')!;
    const before = draw();
    const target = positions.get('hk~direct')!;
    positions.set('hk~direct', { x: target.x - 32, y: target.y - 144 });
    const after = draw();
    expect(after.label.x).toBeLessThan(before.label.x);
    expect(after.label.y).toBeLessThan(before.label.y);
    expect(after.label.y - before.label.y).toBeGreaterThan(after.end.y - before.end.y);
    expect(after.d).toMatch(/^M[^A-Z]+C[^A-Z]+$/);
  });

  it('lays each hop in its own column with the labels between, and draws every line into its target', () => {
    const graph = new RoutingGraph(plan, catalog);
    const on = graph.onSheet(new Set());
    const sheet = { cardHeight: () => 52, lines: graph.drawn(on), on };
    const positions = layoutSheet(sheet);
    const x = (id: string) => positions.get(id)!.x;
    expect(x('client')).toBe(0);
    expect(x(labelID('client>hk'))).toBeGreaterThan(x('client'));
    expect(x('hk')).toBeGreaterThan(x(labelID('client>hk')));
    expect(x('hk')).toBe(x('jp'));
    expect(x('sn_ai')).toBeGreaterThan(x('hk'));
    // Cards in one column do not overlap.
    const column = ['hk', 'jp'].map(id => positions.get(id)!).sort((a, b) => a.y - b.y);
    expect(column[1]!.y).toBeGreaterThanOrEqual(column[0]!.y + heightOf(sheet, 'hk'));
    const paths = drawLines(sheet, id => positions.get(id));
    expect([...paths.keys()].sort()).toEqual(sheet.lines.map(line => line.key).sort());
    for (const line of sheet.lines) expect(paths.get(line.key)!.end.x).toBe(positions.get(line.to)!.x);
  });
});

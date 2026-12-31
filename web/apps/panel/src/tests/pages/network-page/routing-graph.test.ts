import { describe, expect, it } from 'vitest';

import type { Box, Sheet } from '@/pages/network-page/topology-layout';
import type { Catalog, Plan } from '@/pages/network-page/routing-graph';

import { cleanWorkspace, deleteSelection } from '@/pages/network-page/topology-workspace';
import { groupNodes, RoutingGraph, setRest, tidyPlan, ungroup, unlink } from '@/pages/network-page/routing-graph';
import { arrange, CW, drawCourse, heightOf, keepPlaces, labelID, layoutSheet, LH, lineCourses } from '@/pages/network-page/topology-layout';

function drawLines(sheet: Sheet, at: (id: string) => Box | undefined) {
  const { courses } = lineCourses(sheet, at);
  return new Map(sheet.lines.map(({ key, unit, to }) => {
    const source = at(unit)!;
    const target = at(to)!;
    const course = courses.get(key)!;
    return [key, drawCourse(
      course, source.x + CW, source.y + heightOf(sheet, unit) / 2,
      target.x, target.y + (course.inlet?.y ?? heightOf(sheet, to) / 2),
    )] as const;
  }));
}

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
  it('routes a selected client inbound through the host table but only relays to the host itself', () => {
    const imported = new Map(catalog.imported).set('sn_entry', { name: 'Entry', host: 'hk', protocol: 'vless', source: 'HK' });
    const graph = new RoutingGraph({
      groups: [], tables: [
        { unit: 'client', lines: [], rest: 'sn_entry' },
        { unit: 'hk', lines: [], rest: 'sn_ai' },
      ],
    }, { ...catalog, imported });
    expect(graph.why('client', 'hk')).toBe('entry');
    expect(graph.why('jp', 'sn_entry')).toBe('inbound');
    expect(graph.why('jp', 'hk')).toBe('');
    expect(graph.traceOf([]).routes).toEqual([[
      { id: 'client' }, { from: 'client', id: 'sn_entry', rest: true }, { from: 'hk', id: 'sn_ai', rest: true },
    ]]);
  });

  it('only offers relay nodes and relay groups to other nodes', () => {
    const fleet = new Map(catalog.fleet).set('us', { name: 'US', relayOnly: true });
    const entry = { id: 'group_a', kind: 'fleet' as const, members: ['jp'], name: 'Entry', mode: 'select' as const };
    const mixed = { ...entry, id: 'group_b', members: ['de', 'us'] };
    const graph = new RoutingGraph({
      tables: [{ unit: 'client', lines: [], rest: entry.id }], groups: [entry, mixed],
    }, { ...catalog, fleet });
    expect(graph.why('client', 'us')).toBe('entry');
    expect(graph.why('client', mixed.id)).toBe('entry');
    expect(graph.why('client', entry.id)).toBe('');
    expect(graph.why('hk', mixed.id)).toBe('');
    expect(graph.accepts(entry, graph.node('us')!)).toBe(false);
  });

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
    const grouped = groupNodes(plan, catalog, ['jp', 'de'], 'group_far', 'Far')!;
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

  it('never drops a routing table when grouping several nodes or joining an occupied group', () => {
    expect(groupNodes(plan, catalog, ['jp', 'hk'], 'group_far', 'Far')).toBeNull();
    const occupied = groupNodes(plan, catalog, ['de', 'us'], 'group_far', 'Far')!;
    expect(groupNodes(occupied, catalog, ['hk'], 'group_far', 'Far')).toBeNull();
    expect(occupied.tables).toEqual(plan.tables);
  });

  it('groups loose terminals without taking over any direct or reject routes', () => {
    const builtins = groupNodes(plan, catalog, ['pending:1~direct', 'pending:2~reject'], 'group_far', 'Far')!;
    expect(builtins.groups[0]).toMatchObject({ kind: 'imported', mode: 'select', members: ['direct', 'reject'] });
    expect(builtins.tables).toEqual(plan.tables);
    const joined = groupNodes(builtins, catalog, ['jp'], 'group_far', 'Far')!;
    const graph = new RoutingGraph(joined, catalog);
    expect(graph.groupOf('direct')).toBeUndefined();
    expect(graph.groupOf('jp')?.kind).toBe('fleet');
    expect(graph.accepts(joined.groups[0]!, 'direct')).toBe(false);
    expect(ungroup(joined, 'group_far')).toEqual({ first: 'jp', plan });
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

  it('keeps the rule above the level approach to a terminal when it is dragged', () => {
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
    for (const { label, end, d } of [before, after]) {
      expect(label.y + LH).toBe(end.y);
      expect(label.x + label.w!).toBeLessThan(end.x);
      expect(d).toContain(`${label.x} ${end.y}H${end.x}`);
    }
  });

  it('keeps distinct arrow targets when two sources share a destination', () => {
    const graph = new RoutingGraph(setRest(plan, 'jp', 'sn_ai'), catalog);
    const on = graph.onSheet(new Set());
    const sheet = { cardHeight: () => 60, lines: graph.drawn(on), on };
    const positions = layoutSheet(sheet);
    const paths = drawLines(sheet, id => positions.get(id));
    const a = paths.get('hk>sn_ai')!;
    const b = paths.get('jp>sn_ai')!;
    expect(a.end.x).toBe(b.end.x);
    expect(Math.abs(a.end.y - b.end.y)).toBeGreaterThan(16);
    expect(Math.abs(a.label.y - b.label.y)).toBeGreaterThan(LH);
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

describe('topology workspace', () => {
  it('cleans only orphan cards and confirmed failures, retaining independent routes and explicit rejects', () => {
    const raw: Plan = {
      groups: [
        { id: 'group_lost', name: 'Remote', members: ['sn_lost'], kind: 'imported', mode: 'urltest' },
        { id: 'group_valid', name: 'West', members: ['de', 'gone'], kind: 'fleet', mode: 'select' },
      ],
      tables: [
        { unit: 'client', lines: [
          { sets: ['ads'], target: 'reject' },
          { sets: ['video', 'removed'], target: 'group_lost' },
        ], rest: 'sn_lost' },
        { unit: 'hk', lines: [], rest: 'jp' },
        { unit: 'waiting', lines: [], rest: 'reject' },
      ],
    };
    const graph = new RoutingGraph(raw, { ...catalog, issues: new Map([['sn_lost', 'missing'], ['waiting', 'unavailable'], ['gone', 'missing']]) });
    const keep = new Set(['us', 'pending:1~direct', 'group_valid', 'hk', 'waiting']);
    const result = cleanWorkspace({ plan: raw, keep, kept: null, cleanup: [] }, graph, {
      ...raw, unavailable: ['waiting'], missing_nodes: ['sn_lost', 'gone'], missing_sets: ['removed'],
    });
    expect(result.workspace.keep).toEqual(new Set(['hk', 'waiting']));
    expect(result.workspace.plan).toEqual({
      groups: [{ ...raw.groups[1], members: ['de'] }],
      tables: [
        { unit: 'client', lines: [{ sets: ['ads', 'video'], target: 'reject' }], rest: 'reject' },
        ...raw.tables.slice(1),
      ],
    });
    expect(result.workspace.cleanup).toEqual(['sn_lost', 'gone', 'removed']);
    expect(result.islands).toBe(3);
    expect(keep.has('us')).toBe(true);
  });

  it('deletes a mixed selection once and leaves unrelated tables intact', () => {
    const graph = new RoutingGraph(plan, catalog);
    const keep = new Set(['jp', 'de', 'hk']);
    const workspace = { plan, keep, kept: null, cleanup: [] };
    const next = deleteSelection(workspace, new Set(['de', 'jp']), new Set(['client>jp', 'client>hk']), graph.allLines());
    expect(next.plan.tables).toEqual([{ unit: 'client', lines: [], rest: 'reject' }, plan.tables[1]]);
    expect(next.keep).toEqual(new Set(['hk', 'client']));
    expect(workspace.plan.tables).toHaveLength(3);
  });

  it('aligns differing card sizes without touching the other positions', () => {
    const ids = new Set(['hk', 'hk~reject', 'jp']);
    const sheet = { cardHeight: () => 60, lines: [], on: ids };
    const positions = new Map([
      ['hk', { x: 0, y: 0 }], ['hk~reject', { x: 120, y: 100 }], ['jp', { x: 600, y: 200 }], ['de', { x: 600, y: 300 }],
    ]);
    const aligned = arrange(positions, sheet, ids, 'centerY');
    expect(aligned.get('hk')!.y).toBe(100);
    expect(aligned.get('hk~reject')!.y).toBe(108);
    expect(aligned.get('de')).toBe(positions.get('de'));
    expect(arrange(positions, sheet, ids, 'spaceX').get('hk~reject')!.x).toBe(344);
  });
});

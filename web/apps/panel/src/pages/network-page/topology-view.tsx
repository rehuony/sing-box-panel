import type { KeyboardEvent, PointerEvent as ReactPointerEvent, Ref } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Layers } from 'lucide-react';
import { toast } from '@shared/components/ui/toast-manager';
import { useDeferredValue, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { Rules } from '@/api/api-client';

import { useRuleSetMatches } from '@/hooks/use-rule-set-matches';
import { useCommandSession } from '@/stores/command-session.store';

import type { MenuEntry } from './topology-menu';
import type { RoutingDraft } from './use-routing-draft';
import type { Box, Positions, Sheet } from './topology-layout';
import type { Catalog, Line, Place, Plan, Refusal, Walk } from './routing-graph';
import type { NetLink, NetModel, RouteFocus, TopologyPick } from './network-model';

import { PickMenu } from './topology-menu';
import { TopologyPanel } from './topology-panels';
import { conflictsOf, totalOf } from './routing-conflicts';
import { usePlaceMeta, usePlaceName } from './topology-names';
import { fly, loadWidth, mayLight, newLights } from './link-lights';
import { ArrowIcon, Card, GroupIcon, LineEnd, LineLabel, RestIcon, SetIcon, Stub } from './topology-sheet';
import { CW, drawLines, HD, heightOf, isLane, keepPlaces, labelID, layoutSheet, LH, LW, MR, widthOf } from './topology-layout';
import {
  addGroup,
  CLIENT,
  DIRECT,
  dropSet,
  groupFrom,
  join,
  leave,
  moveLine,
  newGroupID,
  REJECT,
  reorderLine,
  routeSet,
  RoutingGraph,
  setRest,
  stubOf,
  ungroup,
  unlink,
} from './routing-graph';

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (low: number, value: number, high: number) => Math.max(low, Math.min(high, value));
const ease = (k: number) => 1 - (1 - k) ** 3;

/** The handle on the topology: the view's tools. */
export interface TopologyControls {
  home: () => void;
  tidy: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
}

/** A menu open on the sheet, at its anchor, and what picking an option does. */
interface MenuState {
  id: number;
  label?: string;
  value?: string;
  entries: MenuEntry[];
  onClose?: () => void;
  align?: 'start' | 'end';
  checked?: ReadonlySet<string>;
  onPick: (value: string) => void;
  anchor: Element | { getBoundingClientRect: () => DOMRect };
}

/** What a press on the sheet is doing while the pointer is down. */
interface Wire {
  from: string;
  line?: string;
  ok: Set<string>;
  over: string | null;
}

const NEW_GROUP = '+group';
const REST = '*';

/** The editing a panel or a menu asks of the sheet. */
export interface TopologyActions {
  model: NetModel;
  graph: RoutingGraph;
  apply: (plan: Plan) => void;
  unlink: (line: Line) => void;
  ungroup: (group: string) => void;
  totals: ReadonlyMap<string, number>;
  conflicts: ReturnType<typeof conflictsOf>;
  pick: (pick: TopologyPick | null) => void;
  route: (route: RouteFocus | null) => void;
  dropSet: (unit: string, set: string) => void;
  addSet: (anchor: Element, line: Line) => void;
  leave: (group: string, member: string) => void;
  joinMenu: (anchor: Element, id: string) => void;
  setRest: (unit: string, target: string) => void;
  addLine: (anchor: Element, unit: string) => void;
  addMember: (anchor: Element, group: string) => void;
  targets: (unit: string, current?: string) => MenuEntry[];
  reorder: (unit: string, from: number, to: number) => void;
  /** Sends a line elsewhere; what follows it goes on showing it there. */
  moveLine: (line: Line, target: string, follow?: boolean) => void;
  /** Opens a menu at an element. */
  menu: (anchor: Element, menu: Omit<MenuState, 'id' | 'anchor'>) => void;
}

/**
 * The network's routing as cards on a sheet: a column of places for each
 * hop from the client, and on the lines between them the rule sets that
 * take each one. Dragging a card's port to another card draws a line,
 * dragging a line's end sends it elsewhere, dragging a label up or down
 * changes when its line is tried and dropping a card on another groups
 * them. The sheet lays itself out until a card is moved by hand; tidying
 * hands it back.
 */
export function TopologyView({ catalog, controls, draft, graph, model, onPick, onRoute, pick, route, rules }: {
  catalog: Catalog;
  controls: Ref<TopologyControls>;
  draft: RoutingDraft;
  graph: RoutingGraph;
  model: NetModel;
  onPick: (pick: TopologyPick | null) => void;
  onRoute: (route: RouteFocus | null) => void;
  pick: TopologyPick | null;
  route: RouteFocus | null;
  rules: Rules | undefined;
}) {
  const { t } = useTranslation();
  const placeName = usePlaceName();
  const metaOf = usePlaceMeta();
  const boxRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const lightsRef = useRef<HTMLDivElement>(null);
  const wireRef = useRef<SVGPathElement>(null);
  const seenRef = useRef(new Map<string, string>());
  const eatClickRef = useRef(false);
  const [keep, setKeep] = useState<ReadonlySet<string>>(() => new Set());
  const [kept, setKept] = useState<Positions | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [wire, setWire] = useState<Wire | null>(null);
  const [wireShown, setWireShown] = useState(false);
  const [moves, setMoves] = useState<{ id: string; at: Positions; join: string | null } | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuIDRef = useRef(0);

  // What the rule sets hold, for the conflicts between lines of one place.
  const sets = useMemo(() => rules?.sets ?? [], [rules]);
  const statuses = useMemo(() => new Map((rules?.lists ?? []).map(list => [list.source, list])), [rules]);
  const keyed = useMemo(() => sets.map(set => ({ key: set.id, lines: set.lines })), [sets]);
  const { matches } = useRuleSetMatches(keyed, statuses, true);
  const settledMatches = useDeferredValue(matches);
  const totals = useMemo(() => new Map(sets.map(set => [set.id, totalOf(set, statuses)])), [sets, statuses]);
  const conflicts = useMemo(() => conflictsOf(graph, settledMatches, totals), [graph, settledMatches, totals]);
  const dead = useMemo(() => new Set(conflicts.filter(each => each.full).map(each => each.line)), [conflicts]);

  // The sheet: what stands on it, the lines drawn, where each thing goes.
  const on = useMemo(() => graph.onSheet(keep), [graph, keep]);
  const lines = useMemo(() => graph.drawn(on), [graph, on]);
  const sheet = useMemo<Sheet>(() => ({
    cardHeight: id => HD + (graph.group(id) ? Math.max(1, graph.group(id)!.members.length) * MR + 8 : 0),
    lines,
    on,
  }), [graph, lines, on]);
  const laid = useMemo(() => layoutSheet(sheet), [sheet]);
  const positions = useMemo(() => (kept ? keepPlaces(kept, laid, sheet) : laid), [kept, laid, sheet]);

  // A new layout glides from where things stood, except a drop, which is already where it lands.
  const [tween, setTween] = useState<Positions | null>(null);
  const shownRef = useRef<Positions | null>(null);
  const instantRef = useRef(false);
  const tweenRef = useRef(0);
  // The glide's frames are state, the first set before paint so nothing jumps.
  /* eslint-disable react/set-state-in-effect */
  useLayoutEffect(() => {
    cancelAnimationFrame(tweenRef.current);
    const from = shownRef.current;
    if (!from || instantRef.current || reducedMotion()) {
      instantRef.current = false;

      setTween(null);
      return;
    }
    const start = performance.now();
    const frame = (now: number) => {
      const k = ease(clamp(0, (now - start) / 360, 1));
      if (k >= 1) {
        setTween(null);
        return;
      }
      setTween(new Map([...positions].map(([id, box]) => {
        const old = from.get(id);
        return [id, old ? { ...box, x: old.x + (box.x - old.x) * k, y: old.y + (box.y - old.y) * k } : box];
      })));
      tweenRef.current = requestAnimationFrame(frame);
    };
    // The first frame stands before paint, so nothing jumps to the new layout first.

    frame(start);
    return () => cancelAnimationFrame(tweenRef.current);
  }, [positions]);
  /* eslint-enable react/set-state-in-effect */
  const display = useMemo(() => {
    const base = tween ?? positions;
    return moves ? new Map([...base, ...moves.at]) : base;
  }, [moves, positions, tween]);
  useEffect(() => {
    shownRef.current = display;
  });
  const at = (id: string): Box | undefined => display.get(id);
  const drawn = useMemo(() => drawLines(sheet, id => display.get(id)), [display, sheet]);

  // Model links stand on the lines they belong to: a group's line carries its members' links.
  const lineLinks = useMemo(() => {
    const out = new Map<string, NetLink[]>();
    for (const link of model.links) {
      const key = `${graph.groupOf(link.from)?.id ?? link.from}>${graph.groupOf(link.to)?.id ?? link.to}`;
      out.set(key, [...out.get(key) ?? [], link]);
    }
    return out;
  }, [graph, model]);

  // What a pick or a route lights; the rest fades. A line under the pointer lights softly.
  const lit = useMemo<Pick<Walk, 'lines' | 'places'> | null>(() => {
    if (pick?.kind === 'line') {
      const line = graph.line(pick.key);
      return line ? { lines: new Set([line.key]), places: new Set([line.unit, line.to]) } : null;
    }
    if (pick?.kind === 'node') {
      const touching = graph.allLines().filter(line => line.unit === pick.id || line.to === pick.id);
      const places = new Set([pick.id, ...touching.flatMap(line => [line.unit, line.to])]);
      return { lines: new Set(touching.map(line => line.key)), places };
    }
    if (route?.kind === 'trace') return graph.traceOf(route.trace.matches.map(match => match.set_id));
    if (route?.kind === 'set') return graph.pathOf(route.set);
    return null;
  }, [graph, pick, route]);

  // ---------- the camera ----------
  const cameraRef = useRef({ fitted: false, k: 1, x: 0, y: 0 });
  const goalRef = useRef<{ k: number; x: number; y: number } | null>(null);
  const backRef = useRef<{ k: number; x: number; y: number } | null>(null);
  const glideRef = useRef(0);
  const apply = () => {
    const { k, x, y } = cameraRef.current;
    if (sheetRef.current) sheetRef.current.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) scale(${k})`;
    boxRef.current?.style.setProperty('--grid-x', `${x}px`);
    boxRef.current?.style.setProperty('--grid-y', `${y}px`);
    boxRef.current?.style.setProperty('--grid-size', `${24 * k}px`);
  };
  const moveTo = (to: { k: number; x: number; y: number }, soft: boolean) => {
    cancelAnimationFrame(glideRef.current);
    goalRef.current = to;
    if (!soft || reducedMotion()) {
      Object.assign(cameraRef.current, to);
      goalRef.current = null;
      apply();
      return;
    }
    const from = { ...cameraRef.current };
    const start = performance.now();
    const step = (now: number) => {
      const k = ease(clamp(0, (now - start) / 380, 1));
      cameraRef.current.k = from.k + (to.k - from.k) * k;
      cameraRef.current.x = from.x + (to.x - from.x) * k;
      cameraRef.current.y = from.y + (to.y - from.y) * k;
      apply();
      if (k < 1) glideRef.current = requestAnimationFrame(step);
      else goalRef.current = null;
    };
    glideRef.current = requestAnimationFrame(step);
  };
  const panelOpen = pick !== null || route !== null;
  // Timers and observers read the sheet as it stands when they run.
  const latestRef = useRef({ panelOpen, positions, sheet });
  latestRef.current = { panelOpen, positions, sheet };
  // The whole sheet in view, clear of the panel; on a phone at a size that still reads, from the client.
  const fit = (soft: boolean) => {
    const { panelOpen, positions, sheet } = latestRef.current;
    const element = boxRef.current;
    const placed = [...positions].filter(([id]) => !isLane(id));
    const all = placed.map(([id, box]) => ({ ...box, h: heightOf(sheet, id), w: widthOf(id) }));
    if (!element || all.length === 0) return;
    const width = element.clientWidth;
    const height = element.clientHeight;
    const wide = width >= 640;
    const right = wide && panelOpen ? 344 : 0;
    const top = wide ? 72 : 60;
    const bottom = wide ? 72 : panelOpen ? height * 0.54 : 64;
    const roomWidth = width - right - (wide ? 64 : 24);
    const roomHeight = height - top - bottom;
    const x0 = Math.min(...all.map(box => box.x));
    const x1 = Math.max(...all.map(box => box.x + box.w));
    const y0 = Math.min(...all.map(box => box.y));
    const y1 = Math.max(...all.map(box => box.y + box.h));
    const k = clamp(wide ? 0.35 : 0.7, Math.min(roomWidth / (x1 - x0), roomHeight / (y1 - y0)), 1.1);
    let y = top + roomHeight / 2 - ((y0 + y1) / 2) * k;
    if (!wide && (x1 - x0) * k > roomWidth) {
      const client = positions.get(CLIENT);
      if (client && (y1 - y0) * k > roomHeight) y = top + roomHeight / 2 - (client.y + HD / 2) * k;
      moveTo({ k, x: 12 - x0 * k, y }, soft);
      return;
    }
    moveTo({ k, x: (width - right) / 2 - ((x0 + x1) / 2) * k, y }, soft);
  };
  const zoom = (factor: number, x?: number, y?: number) => {
    const element = boxRef.current;
    if (!element) return;
    const from = goalRef.current ?? cameraRef.current;
    const k = clamp(0.25, from.k * factor, 2);
    const px = x ?? element.clientWidth / 2;
    const py = y ?? element.clientHeight / 2;
    moveTo({ k, x: px - ((px - from.x) * k) / from.k, y: py - ((py - from.y) * k) / from.k }, x === undefined);
  };
  const tidy = () => {
    setKept(null);
    window.setTimeout(fit, 0, true);
  };

  useImperativeHandle(controls, () => ({
    home: () => fit(true),
    tidy,
    zoomIn: () => zoom(1.25),
    zoomOut: () => zoom(0.8),
  }));

  useLayoutEffect(() => {
    if (!cameraRef.current.fitted && positions.size > 0 && (boxRef.current?.clientWidth ?? 0) > 0) {
      cameraRef.current.fitted = true;
      fit(false);
    }
  });

  // The view keeps the sheet in view as the window changes.
  const fitRef = useRef(fit);
  fitRef.current = fit;
  useEffect(() => {
    const element = boxRef.current;
    if (!element) return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (Math.abs(element.clientWidth - width) < 2) return;
      width = element.clientWidth;
      fitRef.current(false);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The wheel zooms around the pointer.
  useEffect(() => {
    const element = boxRef.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if ((event.target as Element).closest('[data-overlay]')) return;
      event.preventDefault();
      cancelAnimationFrame(glideRef.current);
      goalRef.current = null;
      backRef.current = null;
      const bounds = element.getBoundingClientRect();
      const { k: from, x, y } = cameraRef.current;
      const k = clamp(0.25, from * Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015)), 2);
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;
      Object.assign(cameraRef.current, { k, x: px - ((px - x) * k) / from, y: py - ((py - y) * k) / from });
      apply();
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, []);

  // What opens moves out from under the panel and into view, no further than it takes,
  // and goes back when the panel closes.
  const revealRef = useRef('');
  // A place just brought from the tray stays in view after the panel closes.
  const broughtRef = useRef<string | null>(null);
  useEffect(() => {
    const key = JSON.stringify([pick, route?.kind === 'set' ? route.set : route?.trace.target ?? null]);
    if (revealRef.current === key) return;
    revealRef.current = key;
    const element = boxRef.current;
    if (!element) return;
    if (!lit || !panelOpen) {
      if (backRef.current) moveTo(backRef.current, true);
      backRef.current = null;
      return;
    }
    const view = goalRef.current ?? { ...cameraRef.current };
    const width = element.clientWidth;
    if (width < 640) {
      const id = pick?.kind === 'line' ? labelID(pick.key) : pick?.id;
      const box = id ? positions.get(id) : undefined;
      if (!id || !box) return;
      backRef.current ??= { ...view };
      const x = width / 2 - (box.x + widthOf(id) / 2) * view.k;
      const y = element.clientHeight * 0.27 - (box.y + heightOf(sheet, id) / 2) * view.k;
      moveTo({ k: view.k, x, y }, true);
      return;
    }
    const shown = [...lit.places].filter(id => positions.has(id));
    const boxes = shown.map(id => ({ ...positions.get(id)!, h: heightOf(sheet, id), w: widthOf(id) }));
    if (boxes.length === 0) return;
    const { k } = view;
    const x0 = Math.min(...boxes.map(box => box.x)) * k + view.x;
    const x1 = Math.max(...boxes.map(box => box.x + box.w)) * k + view.x;
    const limit = width - 344 - 16;
    let next = { ...view };
    if (x1 - x0 > limit - 32) {
      const scale = ((limit - 32) / (x1 - x0)) * k;
      const middle = element.clientHeight / 2;
      next = { k: scale, x: 16 - ((x0 - view.x) / k) * scale, y: middle - ((middle - view.y) / k) * scale };
    } else if (x1 > limit || x0 < 16) {
      next.x += x1 > limit ? limit - x1 : 16 - x0;
    }
    // Clear of the tray above and the legend below, when it fits between them.
    const top = 64;
    const bottom = element.clientHeight - 72;
    const y0 = Math.min(...boxes.map(box => box.y)) * next.k + next.y;
    const y1 = Math.max(...boxes.map(box => box.y + box.h)) * next.k + next.y;
    if (y1 - y0 <= bottom - top) next.y += y0 < top ? top - y0 : Math.min(0, bottom - y1);
    const brought = pick?.kind === 'node' && pick.id === broughtRef.current;
    broughtRef.current = null;
    if (next.k === view.k && next.x === view.x && next.y === view.y) return;
    if (brought) backRef.current = null;
    else backRef.current ??= { ...view };
    moveTo(next, true);
  });

  // Each reading with traffic sends its light along its line, in the sheet's own coordinates.
  useEffect(() => {
    const shown = (key: string) => (lit ? lit.lines.has(key) : graph.line(key));
    const lined = [...lineLinks].flatMap(([key, each]) => (shown(key) ? each.map(link => link.key) : []));
    const lights = newLights(model, seenRef.current, new Set(lined), lit !== null);
    const layer = lightsRef.current;
    if (lights.length === 0 || moves || wire || !mayLight(layer)) return;
    for (const light of lights) {
      const line = [...lineLinks].find(([, each]) => each.some(link => link.key === light.key))?.[0];
      const path = line ? sheetRef.current?.querySelector<SVGPathElement>(`[data-line-path="${CSS.escape(line)}"]`) : null;
      if (!path || typeof path.getTotalLength !== 'function') continue;
      const length = path.getTotalLength();
      const count = Math.min(40, Math.max(6, Math.round(length / 14)));
      const points = Array.from({ length: count + 1 }, (_, index): [number, number] => {
        const point = path.getPointAtLength((length * index) / count);
        return [point.x, point.y];
      });
      fly(layer, points, light, lit !== null);
    }
    // eslint-disable-next-line react/exhaustive-deps -- lights follow readings, not the view
  }, [model]);

  // ---------- editing ----------
  const nameOf = (id: string) => placeName(graph, id);
  const nextGroupName = () => {
    const names = new Set(graph.plan.groups.map(group => group.name.toLowerCase()));
    let index = graph.plan.groups.length + 1;
    while (names.has(t('network.topology.groupName', { index }).toLowerCase())) index++;
    return t('network.topology.groupName', { index });
  };
  const commit = (next: Plan) => {
    if (!new RoutingGraph(next, catalog).acyclic()) {
      toast.add({ title: t('network.topology.why.loop'), type: 'warning' });
      return false;
    }
    draft.edit(() => next);
    return true;
  };
  const openLine = (next: Plan, key: string) => {
    const line = new RoutingGraph(next, catalog).line(key);
    onPick(!line ? null : line.quiet ? { id: line.unit, kind: 'node' } : { key, kind: 'line' });
  };
  const keepAlso = (id: string, box?: Box) => {
    setKeep(value => new Set(value).add(id));
    if (box && kept) setKept(new Map(kept).set(id, box));
  };
  /** A target picked off the sheet: a new group, or a place from the tray, comes in where the line was dropped. */
  const bring = (plan: Plan, value: string, box?: Box): { plan: Plan; target: string } => {
    if (value === NEW_GROUP) {
      const id = newGroupID();
      if (box && kept) setKept(new Map(kept).set(id, box));
      return { plan: addGroup(plan, nextGroupName(), id), target: id };
    }
    if (value !== DIRECT && value !== REJECT && !on.has(value)) keepAlso(value, box);
    return { plan, target: value };
  };
  const refusal = (why: Refusal) => t(`network.topology.why.${why || 'self'}`);

  const targets = (unit: string, current?: string): MenuEntry[] => {
    const out: MenuEntry[] = [
      { icon: <ArrowIcon kind='direct' />, label: t('network.topology.kind.direct'), trail: t(unit === CLIENT ? 'network.topology.directFromClient' : 'network.topology.directFromHere'), value: DIRECT },
      { icon: <ArrowIcon kind='reject' />, label: t('network.topology.kind.reject'), value: REJECT },
    ];
    const ok = graph.places().filter(place => place.kind !== 'client' && place.id !== unit && (place.id === current || graph.why(unit, place.id) === ''));
    const section = (kind: Place['kind'], head: string, trail: (place: Place) => string) => {
      const found = ok.filter(place => place.kind === kind);
      if (found.length === 0) return;
      out.push({ head }, ...found.map(place => ({ label: place.name, trail: trail(place), value: place.id })));
    };
    section('group', t('network.topology.kind.group'), place => t('network.topology.groupTrail', { count: place.group!.members.length, mode: t(`network.topology.mode.${place.group!.mode}`) }));
    section('fleet', t('network.topology.kind.mine'), place => metaOf(model, place));
    section('imported', t('network.topology.kind.imported'), place => metaOf(model, place));
    return out;
  };

  /** Where a set's traffic goes from a unit now: on this line, another, the rest, or nowhere near. */
  const setTrail = (unit: string, set: string, to: string | null): string => {
    const line = graph.ruled(unit).find(each => each.sets.includes(set));
    if (line && line.to === to) return t('network.topology.onThisLine');
    if (line) return `→ ${nameOf(line.to)}`;
    return unit === CLIENT || graph.pathOf(set).places.has(unit) ? t('network.topology.rest') : t('network.topology.unreachableHere');
  };
  const setEntries = (unit: string, to: string | null, rest: boolean): MenuEntry[] => {
    const table = graph.lines(unit);
    const restLine = table.find(line => line.rest);
    return [
      ...sets.map((set) => {
        return { icon: <SetIcon icon={set.icon} />, label: set.name, trail: setTrail(unit, set.id, to), value: set.id };
      }),
      { separator: true as const },
      {
        icon: <RestIcon />,
        label: t(graph.ruled(unit).length > 0 ? 'network.topology.restTraffic' : 'network.topology.allTraffic'),
        trail: rest || restLine?.to === to ? t('network.topology.onThisLine') : `→ ${nameOf(restLine?.to ?? DIRECT)}`,
        value: REST,
      },
    ];
  };

  const openMenu = (anchor: MenuState['anchor'], spec: Omit<MenuState, 'id' | 'anchor'>) => {
    menuIDRef.current += 1;
    setMenu({ ...spec, anchor, id: menuIDRef.current });
  };

  /** A new line carries one rule set, or the rest, picked as it is drawn. */
  const lineMenu = (anchor: MenuState['anchor'], unit: string, value: string, box?: Box, done?: () => void) => {
    const to = value === NEW_GROUP ? null : graph.drawnTo(unit, value);
    let picked = false;
    openMenu(anchor, {
      entries: setEntries(unit, to, false),
      label: t('network.topology.lineSets'),
      onClose: () => {
        if (!picked) done?.();
      },
      onPick: (choice) => {
        picked = true;
        const brought = bring(graph.plan, value, box);
        const next = choice === REST
          ? setRest(brought.plan, unit, brought.target)
          : routeSet(brought.plan, unit, choice, brought.target);
        if (commit(next)) {
          if (value === NEW_GROUP) onPick({ id: brought.target, kind: 'node' });
          else openLine(next, `${unit}>${graph.drawnTo(unit, brought.target)}`);
        }
        done?.();
      },
    });
  };

  const moveLineTo = (line: Line, value: string, box?: Box, stay = false) => {
    if (value !== NEW_GROUP && graph.drawnTo(line.unit, value) === line.to) return;
    const brought = bring(graph.plan, value, box);
    const next = moveLine(brought.plan, line.unit, line.target, brought.target);
    if (!commit(next)) return;
    if (value === NEW_GROUP) onPick({ id: brought.target, kind: 'node' });
    else if (!stay) openLine(next, `${line.unit}>${graph.drawnTo(line.unit, brought.target)}`);
  };

  /** A line dropped on the floor: the unit's own direct or reject, a new group, or a place waiting in the tray. */
  const floorMenu = (x: number, y: number, unit: string, line: Line | undefined, box: Box, done: () => void) => {
    const anchor = { getBoundingClientRect: () => DOMRect.fromRect({ height: 0, width: 0, x, y }) };
    const waiting = graph.places().filter(place => !on.has(place.id) && graph.why(unit, place.id) === '');
    let picked = false;
    openMenu(anchor, {
      entries: [
        { icon: <ArrowIcon kind='direct' />, label: t('network.topology.kind.direct'), value: DIRECT },
        { icon: <ArrowIcon kind='reject' />, label: t('network.topology.kind.reject'), value: REJECT },
        { icon: <GroupIcon />, label: t('network.topology.newGroup'), value: NEW_GROUP },
        ...(waiting.length > 0 ? [{ head: t('network.topology.waiting') }, ...waiting.map(place => ({ label: place.name, trail: metaOf(model, place), value: place.id }))] : []),
      ],
      label: t('network.topology.lineTarget'),
      onClose: () => {
        if (!picked) done();
      },
      onPick: (value) => {
        picked = true;
        if (line) {
          moveLineTo(line, value, box);
          done();
        } else {
          window.setTimeout(lineMenu, 0, anchor, unit, value, box, done);
        }
      },
    });
  };

  const actions: TopologyActions = {
    addLine: (anchor, unit) => openMenu(anchor, {
      entries: targets(unit),
      label: t('network.topology.lineTarget'),
      onPick: value => window.setTimeout(lineMenu, 0, anchor, unit, value),
    }),
    addMember: (anchor, id) => {
      const group = graph.group(id)!;
      const fits = graph.places().filter(place => (place.kind === 'fleet' || place.kind === 'imported')
        && (group.members.length === 0 || place.kind === group.kind));
      if (fits.length === 0) {
        toast.add({ title: t('network.topology.noJoinable'), type: 'warning' });
        return;
      }
      const section = (kind: Place['kind'], head: string): MenuEntry[] => {
        const found = fits.filter(place => place.kind === kind);
        if (found.length === 0) return [];
        return [{ head }, ...found.map(place => ({ label: place.name, trail: metaOf(model, place), value: place.id }))];
      };
      openMenu(anchor, {
        entries: [...section('fleet', t('network.topology.kind.mine')), ...section('imported', t('network.topology.kind.imported'))],
        label: t('network.panel.addMember'),
        onPick: member => joinInto(member, id),
      });
    },
    addSet: (anchor, line) => openMenu(anchor, {
      checked: new Set([...line.sets, ...(line.rest ? [REST] : [])]),
      entries: setEntries(line.unit, line.to, line.rest),
      label: t('network.panel.addSet'),
      onPick: (value) => {
        if (value === REST) {
          if (line.rest) toast.add({ title: t('network.topology.restNeedsWay'), type: 'warning' });
          else if (commit(setRest(graph.plan, line.unit, line.target))) onPick({ key: line.key, kind: 'line' });
          return;
        }
        const next = line.sets.includes(value)
          ? dropSet(graph.plan, line.unit, value)
          : routeSet(graph.plan, line.unit, value, line.target);
        if (commit(next)) openLine(next, line.key);
      },
    }),
    apply: next => commit(next),
    conflicts,
    dropSet: (unit, set) => {
      const line = graph.ruled(unit).find(each => each.sets.includes(set));
      const next = dropSet(graph.plan, unit, set);
      if (commit(next) && line) openLine(next, line.key);
    },
    graph,
    joinMenu: (anchor, id) => {
      const place = graph.place(id)!;
      const groups = graph.plan.groups.filter(group => group.members.length === 0 || group.kind === place.kind);
      openMenu(anchor, {
        entries: [
          ...groups.map(group => ({ icon: <GroupIcon />, label: group.name, trail: t('network.topology.groupTrail', { count: group.members.length, mode: t(`network.topology.mode.${group.mode}`) }), value: group.id })),
          ...(groups.length > 0 ? [{ separator: true as const }] : []),
          { icon: <GroupIcon />, label: t('network.topology.newGroup'), value: NEW_GROUP },
        ],
        label: t('network.panel.joinGroup'),
        onPick: (value) => {
          if (value !== NEW_GROUP) return joinInto(id, value);
          const name = nextGroupName();
          const group = newGroupID();
          if (!commit(groupFrom(graph.plan, catalog, id, name, group))) return;
          if (kept?.has(id)) setKept(new Map(kept).set(group, kept.get(id)!));
          onPick({ id: group, kind: 'node' });
          toast.add({ title: t('network.topology.grouped', { group: name, node: place.name }), type: 'success' });
        },
      });
    },
    leave: (group, member) => {
      const next = leave(graph.plan, group, member);
      if (!commit(next)) return;
      const box = positions.get(group);
      keepAlso(member, box ? { x: box.x, y: box.y + sheet.cardHeight(group) + 32 } : undefined);
      toast.add({ title: t('network.topology.left', { group: graph.nameOf(group), node: graph.nameOf(member) }), type: 'success' });
    },
    menu: (anchor, spec) => openMenu(anchor, spec),
    model,
    moveLine: (line, target, follow) => moveLineTo(line, target, undefined, !follow),
    pick: onPick,
    reorder: (unit, from, to) => {
      if (from !== to) commit(reorderLine(graph.plan, unit, from, to));
    },
    route: onRoute,
    setRest: (unit, target) => commit(setRest(graph.plan, unit, target)),
    targets,
    totals,
    ungroup: (id) => {
      const group = graph.group(id)!;
      const result = ungroup(graph.plan, id);
      if (!commit(result.plan)) return;
      setKeep(value => new Set([...value, ...group.members]));
      if (kept && result.first && kept.has(id)) setKept(new Map(kept).set(result.first, kept.get(id)!));
      onPick(result.first ? { id: result.first, kind: 'node' } : null);
      toast.add({ title: t('network.topology.ungrouped', { group: group.name }), type: 'success' });
    },
    unlink: (line) => {
      if (line.sets.length === 0 && line.target === DIRECT) return;
      const next = unlink(graph.plan, line.unit, line.target);
      if (!commit(next)) return;
      openLine(next, line.key);
      toast.add({
        title: line.sets.length > 0
          ? t('network.topology.unlinked', { count: line.sets.length, from: nameOf(line.unit), to: nameOf(line.to) })
          : t('network.topology.unlinkedRest', { from: nameOf(line.unit), to: nameOf(line.to) }),
        type: 'success',
      });
    },
  };

  function joinInto(id: string, into: string) {
    const name = graph.group(into) ? graph.nameOf(into) : nextGroupName();
    const group = newGroupID();
    const result = join(graph.plan, catalog, id, into, name, group);
    if (!new RoutingGraph(result.plan, catalog).acyclic()) {
      toast.add({ title: t('network.topology.joinLoop'), type: 'warning' });
      return;
    }
    draft.edit(() => result.plan);
    if (!graph.group(into) && kept?.has(into)) setKept(new Map(kept).set(group, kept.get(into)!));
    setKeep((value) => {
      const next = new Set(value);
      next.delete(id);
      return next;
    });
    onPick({ id: result.group, kind: 'node' });
    toast.add({ title: t('network.topology.joined', { group: name, node: graph.nameOf(id) }), type: 'success' });
  }

  /** Whether a card may be dropped on another to group them: nodes of one kind, or a group that takes it. */
  const joinable = (id: string, other: string | null): other is string => {
    if (!other || other === id) return false;
    const place = graph.place(id);
    const target = graph.place(other);
    if (!place || !target || (place.kind !== 'fleet' && place.kind !== 'imported')) return false;
    return target.kind === 'group' ? target.group!.members.length === 0 || target.group!.kind === place.kind : target.kind === place.kind;
  };

  // ---------- presses on the sheet ----------
  const local = (event: { clientX: number; clientY: number }): [number, number] => {
    const bounds = boxRef.current!.getBoundingClientRect();
    const { k, x, y } = cameraRef.current;
    return [(event.clientX - bounds.left - x) / k, (event.clientY - bounds.top - y) / k];
  };
  const track = (move: (event: PointerEvent) => void, end: (event: PointerEvent) => void) => {
    const up = (event: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      end(event);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  /** The click that ends a drag is not a click on what was dragged. */
  const eatClick = () => {
    eatClickRef.current = true;
    window.setTimeout(() => {
      eatClickRef.current = false;
    }, 0);
  };
  const cardUnder = (event: PointerEvent) => document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-card]')?.dataset.card ?? null;
  const overOverlay = (event: PointerEvent) => document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-overlay]') !== null;

  const pointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    // A menu's press bubbles here through its portal; only the sheet's own count.
    if (event.button !== 0 || !event.currentTarget.contains(target)) return;
    if (target.closest('[data-overlay],[data-hit],[data-stub]')) return;
    // What is taken is where it will stay.
    if (tween) {
      cancelAnimationFrame(tweenRef.current);
      setTween(null);
    }
    const label = target.closest<HTMLElement>('[data-label]');
    const port = target.closest<HTMLElement>('[data-port]');
    const card = target.closest<HTMLElement>('[data-card]');
    const [x0, y0] = [event.clientX, event.clientY];

    if (label) {
      // A label dragged up or down changes when its line is tried; a click opens the line.
      const line = graph.line(label.dataset.label!);
      const ruled = line ? graph.ruled(line.unit) : [];
      const from = ruled.findIndex(each => each.key === line?.key);
      if (!line || from < 0 || ruled.length < 2) return;
      const box = display.get(labelID(line.key))!;
      const stub = stubOf(line.to) ? display.get(line.to) : undefined;
      let moved = false;
      track((move) => {
        const dy = (move.clientY - y0) / cameraRef.current.k;
        if (!moved && Math.abs(move.clientY - y0) < 4) return;
        moved = true;
        setHover(line.key);
        const at = new Map<string, Box>([[labelID(line.key), { ...box, y: box.y + dy }]]);
        if (stub) at.set(line.to, { ...stub, y: stub.y + dy });
        setMoves({ at, id: labelID(line.key), join: null });
      }, (end) => {
        if (!moved) return;
        eatClick();
        const y = box.y + (end.clientY - y0) / cameraRef.current.k;
        const to = ruled.filter(each => each.key !== line.key && (display.get(labelID(each.key))?.y ?? 0) < y).length;
        setMoves(null);
        setHover(null);
        if (to !== from) commit(reorderLine(graph.plan, line.unit, from, to));
      });
      return;
    }

    if (port) {
      // A new line from a card, or the end of a line taken to another place.
      event.preventDefault();
      const unit = port.dataset.port!;
      const line = port.dataset.line ? graph.line(port.dataset.line) : undefined;
      const start = line ? display.get(labelID(line.key)) : display.get(unit);
      if (!start) return;
      const a: [number, number] = line
        ? [start.x + LW, start.y + LH / 2]
        : [start.x + CW, start.y + sheet.cardHeight(unit) / 2];
      const ok = new Set([...on].filter(id => graph.why(unit, id) === '' && id !== line?.to));
      const current: Wire = { from: unit, line: line?.key, ok, over: null };
      setWire(current);
      setWireShown(true);
      setHover(line?.key ?? null);
      let last: PointerEvent | null = null;
      track((move) => {
        last = move;
        const [x, y] = local(move);
        const c = Math.max(30, Math.abs(x - a[0]) * 0.45);
        wireRef.current?.setAttribute('d', `M${a[0]} ${a[1]}C${a[0] + c} ${a[1]} ${x - c} ${y} ${x} ${y}`);
        const over = cardUnder(move);
        if (over !== current.over) {
          current.over = over;
          setWire({ ...current });
        }
      }, () => {
        setWire(null);
        setHover(null);
        const hide = () => setWireShown(false);
        const { over } = current;
        if (over && ok.has(over)) {
          if (line) {
            hide();
            moveLineTo(line, over);
          } else {
            const head = sheetRef.current?.querySelector(`[data-card-head="${CSS.escape(over)}"]`);
            lineMenu(head ?? boxRef.current!, unit, over, undefined, hide);
          }
        } else if (over && over !== unit) {
          hide();
          if (over !== line?.to) toast.add({ title: refusal(graph.why(unit, over)), type: 'warning' });
        } else if (!over && last && Math.hypot(last.clientX - x0, last.clientY - y0) > 24 && !overOverlay(last)) {
          const [x, y] = local(last);
          floorMenu(last.clientX, last.clientY, unit, line, { x, y: y - HD / 2 }, hide);
        } else {
          hide();
        }
      });
      return;
    }

    if (card) {
      // A card moves with its labels and its own direct and reject; dropped on another it groups with it.
      const id = card.dataset.card!;
      const carried = lines.filter(line => line.unit === id)
        .flatMap(line => [labelID(line.key), ...(stubOf(line.to) ? [line.to] : [])]);
      const own = [id, ...carried]
        .flatMap((key) => {
          const box = display.get(key);
          return box ? [[key, box] as const] : [];
        });
      let moved = false;
      let aim: string | null = null;
      let shift: [number, number] = [0, 0];
      track((move) => {
        const { k } = cameraRef.current;
        const dx = (move.clientX - x0) / k;
        const dy = (move.clientY - y0) / k;
        if (!moved && Math.hypot(dx, dy) * k < 4) return;
        moved = true;
        shift = [dx, dy];
        const over = cardUnder(move);
        aim = joinable(id, over) ? over : null;
        setHover(null);
        const at = new Map(own.map(([key, box]) => [key, { ...box, x: box.x + dx, y: box.y + dy }]));
        setMoves({ at, id, join: aim });
      }, () => {
        if (!moved) return;
        eatClick();
        setMoves(null);
        if (aim) {
          joinInto(id, aim);
          return;
        }
        instantRef.current = true;
        const dropped = own.map(([key, box]) => [key, { ...box, x: box.x + shift[0], y: box.y + shift[1] }] as const);
        setKept(new Map([...positions, ...dropped]));
      });
      return;
    }

    // The floor moves the view; a click on it closes what is open, except a trace.
    const from = { ...cameraRef.current };
    let moved = false;
    const box = boxRef.current!;
    track((move) => {
      const dx = move.clientX - x0;
      const dy = move.clientY - y0;
      if (!moved && Math.hypot(dx, dy) <= 3) return;
      if (!moved) {
        cancelAnimationFrame(glideRef.current);
        goalRef.current = null;
        backRef.current = null;
        box.style.cursor = 'grabbing';
      }
      moved = true;
      cameraRef.current.x = from.x + dx;
      cameraRef.current.y = from.y + dy;
      apply();
    }, () => {
      box.style.cursor = '';
      if (moved) return;
      if (pick) onPick(null);
      if (route?.kind === 'set') onRoute(null);
    });
  };

  const pointerOver = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (wire || moves || !event.currentTarget.contains(event.target as Node)) return;
    const key = (event.target as Element).closest<HTMLElement>('[data-line]')?.dataset.line ?? null;
    if (key !== hover) setHover(key);
  };

  // ---------- keys ----------
  useEffect(() => {
    const down = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || useCommandSession.getState().open) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.altKey && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) draft.redo();
        else draft.undo();
      } else if (mod || event.altKey) {
        // Other shortcuts belong to the browser and the shell.
      } else if (event.key === 'Escape' && (pick || route)) {
        onPick(null);
        onRoute(null);
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && pick?.kind === 'line') {
        const line = graph.line(pick.key);
        if (line) actions.unlink(line);
      } else if (event.key === '0') {
        fit(true);
      } else if (event.key === '+' || event.key === '=') {
        zoom(1.25);
      } else if (event.key === '-') {
        zoom(0.8);
      } else if (event.key === 't') {
        tidy();
      } else {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  });

  // The cards are one stop: the arrow keys move between them by where they stand.
  const cardKeys = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const heads = [...sheetRef.current!.querySelectorAll<HTMLButtonElement>('[data-card-head]')];
    const index = heads.indexOf(event.currentTarget);
    event.preventDefault();
    const where = (head: HTMLElement) => display.get(head.dataset.cardHead!) ?? { x: 0, y: 0 };
    const here = where(heads[index]!);
    let next: HTMLButtonElement | undefined;
    if (event.key === 'Home' || event.key === 'End') {
      const sorted = [...heads].sort((a, b) => where(a).x - where(b).x || where(a).y - where(b).y);
      next = event.key === 'Home' ? sorted[0] : sorted.at(-1);
    } else {
      const steps: Record<string, [number, number]> = {
        ArrowDown: [0, 1],
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
      };
      const [dx, dy] = steps[event.key]!;
      let best = Number.POSITIVE_INFINITY;
      for (const head of heads) {
        const p = where(head);
        const ahead = (p.x - here.x) * dx + (p.y - here.y) * dy;
        if (head === heads[index] || ahead <= 0) continue;
        const aside = Math.abs((p.x - here.x) * dy) + Math.abs((p.y - here.y) * dx);
        if (ahead + aside * 2 < best) {
          best = ahead + aside * 2;
          next = head;
        }
      }
    }
    if (!next) return;
    // Left to the browser, the floor would scroll away with all that stands on it: the view moves instead.
    next.focus({ preventScroll: true });
    const id = next.dataset.cardHead!;
    const box = positions.get(id);
    const floor = boxRef.current;
    if (!box || !floor) return;
    const { k, x, y } = goalRef.current ?? cameraRef.current;
    const wide = floor.clientWidth >= 640;
    const right = floor.clientWidth - (wide && panelOpen ? 344 : 0) - 16;
    const bottom = floor.clientHeight * (wide || !panelOpen ? 1 : 0.54) - 72;
    const into = (at: number, size: number, from: number, to: number) =>
      Math.max(from - at, Math.min(0, to - at - size));
    const dx = into(box.x * k + x, widthOf(id) * k, 16, right);
    const dy = into(box.y * k + y, heightOf(sheet, id) * k, 64, bottom);
    if (!dx && !dy) return;
    backRef.current = null;
    moveTo({ k, x: x + dx, y: y + dy }, true);
  };

  // ---------- drawing ----------
  const hard = lit !== null;
  const tray = graph.places().filter(place => !on.has(place.id));
  const roving = pick?.kind === 'node' && on.has(pick.id) ? pick.id : CLIENT;
  const handle = !wire && !moves ? (hover ?? (pick?.kind === 'line' ? pick.key : null)) : null;
  const handleAt = handle ? drawn.get(handle)?.end : undefined;
  const handleLine = handle ? lines.find(line => line.key === handle) : undefined;
  const lineText = (line: Line) => {
    const carried = [...line.sets.map(set => model.sets.get(set)?.name ?? set), ...(line.rest ? [t(line.count === 1 && line.sets.length === 0 ? 'network.topology.allTraffic' : 'network.topology.restTraffic')] : [])]
      .join(t('common.listSeparator'));
    const text = t('network.topology.lineText', { sets: carried, target: nameOf(line.to) });
    return line.sets.length > 0 && line.count > 1 ? t('network.topology.lineNth', { index: line.index + 1, text }) : text;
  };
  const translate = (box: Box | undefined) => ({ transform: `translate(${(box?.x ?? 0).toFixed(1)}px,${(box?.y ?? 0).toFixed(1)}px)` });

  return (
    <div
      className={cn(
        'absolute inset-0 cursor-grab touch-none overflow-clip select-none',
        'bg-[var(--color-map-floor)] [background-image:radial-gradient(circle_at_1px_1px,color-mix(in_oklab,var(--color-map-line)_13%,transparent)_1px,transparent_1.5px)]',
        '[background-position:var(--grid-x,0)_var(--grid-y,0)] [background-size:var(--grid-size,24px)_var(--grid-size,24px)]',
        wire && '[&_[data-label]]:pointer-events-none [&_[data-port]]:pointer-events-none [&_[data-stub]]:pointer-events-none',
      )}
      onClickCapture={(event) => {
        if (!eatClickRef.current) return;
        event.stopPropagation();
        event.preventDefault();
      }}
      onPointerDown={pointerDown}
      onPointerOver={pointerOver}
      ref={boxRef}
    >
      <div aria-label={t('network.topology.cards')} className='absolute top-0 left-0 h-0 w-0 origin-top-left' ref={sheetRef} role='group'>
        {/* Uncapped inline: the base styles cap an image at its zero-width parent's width, which stops it drawing. */}
        <svg aria-hidden='true' className='pointer-events-none absolute top-0 left-0 overflow-visible' height='1' style={{ maxWidth: 'none' }} width='1'>
          <defs>
            {(['line', 'on', 'warning', 'accent'] as const).map(kind => (
              <marker id={`topology-arrow-${kind}`} key={kind} markerHeight='7' markerUnits='userSpaceOnUse' markerWidth='7' orient='auto-start-reverse' refX='7' refY='4' viewBox='0 0 8 8'>
                <path d='M0 0.5L8 4L0 7.5z' style={{ fill: { accent: 'var(--color-primary)', line: 'var(--color-map-line)', on: 'var(--foreground)', warning: 'var(--color-warning)' }[kind] }} />
              </marker>
            ))}
          </defs>
          {lines.map((line) => {
            const path = drawn.get(line.key);
            if (!path) return null;
            const links = lineLinks.get(line.key) ?? [];
            const broken = links.some(link => link.broken);
            const lighted = lit?.lines.has(line.key) ?? false;
            const soft = !hard && hover === line.key;
            const rate = links.reduce((sum, link) => ({
              download: sum.download + (link.rate?.download ?? 0),
              upload: sum.upload + (link.rate?.upload ?? 0),
            }), { download: 0, upload: 0 });
            let marker = 'line';
            if (broken) marker = 'warning';
            else if (lighted || soft) marker = 'on';
            return (
              <g key={line.key}>
                <path
                  className={cn(
                    'fill-none [stroke-linecap:round] [stroke-linejoin:round] transition-opacity duration-150 ease-out',
                    broken ? '[stroke:var(--color-warning)] [stroke-dasharray:3_5]' : '[stroke:var(--color-map-line)]',
                    lighted || soft ? 'opacity-95' : 'opacity-60',
                    (lighted || soft) && !broken && '[stroke:var(--foreground)]',
                    hard && !lighted && 'opacity-10',
                  )}
                  d={path.d}
                  data-line-path={line.key}
                  markerEnd={`url(#topology-arrow-${marker})`}
                  strokeWidth={(lighted || soft ? 2 : 1.5) + loadWidth(rate)}
                />
                <path
                  className='pointer-events-auto cursor-pointer fill-none [stroke-width:12] [stroke:transparent]'
                  d={path.d}
                  data-hit
                  data-line={line.key}
                  onClick={() => onPick({ key: line.key, kind: 'line' })}
                />
              </g>
            );
          })}
          <path
            className={cn('fill-none [stroke-dasharray:5_4] [stroke:var(--color-primary)]', !wireShown && 'hidden')}
            markerEnd='url(#topology-arrow-accent)'
            ref={wireRef}
            strokeWidth={1.75}
          />
        </svg>
        <div aria-hidden='true' className='pointer-events-none absolute top-0 left-0' ref={lightsRef} />
        {lines.map((line) => {
          const lighted = lit?.lines.has(line.key) ?? false;
          const label = `${nameOf(line.unit)}, ${lineText(line)}`;
          const open = () => onPick({ key: line.key, kind: 'line' });
          return (
            <LineLabelGroup
              conflict={dead.has(line.key)}
              dim={hard && !lighted}
              key={line.key}
              label={label}
              line={line}
              model={model}
              moving={moves?.id === labelID(line.key)}
              on={hard && lighted && pick?.kind !== 'node'}
              onOpen={open}
              stub={stubOf(line.to) ? translate(at(line.to)) : null}
              stubDim={hard && !lighted}
              style={translate(at(labelID(line.key)))}
            />
          );
        })}
        {[...on].map((id) => {
          const place = graph.place(id);
          if (!place) return null;
          const join = moves?.join === id;
          let joinHint: string | null = null;
          if (join) joinHint = graph.group(id) ? t('network.topology.joinGroup', { group: place.name }) : t('network.topology.joinNew', { node: graph.nameOf(moves!.id) });
          return (
            <Card
              aim={join || (wire?.over === id && wire.ok.has(id))}
              dim={lit !== null && !lit.places.has(id)}
              dragging={moves?.id === id}
              exit={graph.isExit(id)}
              joinHint={joinHint}
              key={id}
              model={model}
              nameOf={member => graph.nameOf(member)}
              onKeyDown={cardKeys}
              onOpen={() => onPick(pick?.kind === 'node' && pick.id === id ? null : { id, kind: 'node' })}
              place={place}
              pressed={pick?.kind === 'node' && pick.id === id}
              refused={wire !== null && !wire.ok.has(id) && id !== wire.from}
              routes={graph.routes(id)}
              style={translate(at(id))}
              tabIndex={id === roving ? 0 : -1}
            />
          );
        })}
        {handleAt && handleLine ? <LineEnd line={handleLine} x={handleAt.x} y={handleAt.y} /> : null}
      </div>
      {tray.length > 0
        ? (
            <button
              aria-haspopup='menu'
              className='absolute top-3 left-3 z-[4] flex h-10 cursor-pointer items-center gap-2 rounded-[10px] border border-border bg-popover ps-3 pe-2.5 text-compact whitespace-nowrap text-[var(--color-text-secondary)] outline-none hover:bg-[color-mix(in_oklab,var(--foreground)_5%,var(--color-popover))] focus-visible:border-primary'
              data-overlay
              onClick={(event) => {
                const anchor = event.currentTarget;
                const by = (kind: Place['kind'], head: string): MenuEntry[] => {
                  const found = tray.filter(place => place.kind === kind);
                  return found.length > 0 ? [{ head }, ...found.map(place => ({ icon: kind === 'group' ? <GroupIcon /> : undefined, label: place.name, trail: metaOf(model, place), value: place.id }))] : [];
                };
                openMenu(anchor, {
                  entries: [
                    ...by('group', t('network.topology.kind.group')),
                    ...by('fleet', t('network.topology.kind.mine')),
                    ...by('imported', t('network.topology.kind.imported')),
                  ],
                  label: t('network.topology.tray'),
                  onPick: (id) => {
                    const all = [...positions.values()];
                    const beside = all.length > 0
                      ? { x: Math.max(...all.map(box => box.x)) + CW + 60, y: Math.min(...all.map(box => box.y)) }
                      : undefined;
                    keepAlso(id, beside);
                    broughtRef.current = id;
                    onPick({ id, kind: 'node' });
                  },
                });
              }}
              type='button'
            >
              <Layers aria-hidden='true' className='size-[15px]' />
              {t('network.topology.tray')}
              <span className='text-xs text-muted-foreground tabular-nums'>{tray.length}</span>
              <ChevronDown aria-hidden='true' className='size-3.5 text-[var(--color-text-faint)]' />
            </button>
          )
        : null}
      {pick || route
        ? <TopologyPanel actions={actions} pick={pick} route={route} />
        : null}
      {menu
        ? (
            <PickMenu
              align={menu.align}
              anchor={menu.anchor}
              checked={menu.checked}
              entries={menu.entries}
              key={menu.id}
              label={menu.label}
              onClose={() => {
                menu.onClose?.();
                setMenu(value => (value?.id === menu.id ? null : value));
              }}
              onPick={menu.onPick}
              open
              value={menu.value}
            />
          )
        : null}
    </div>
  );
}

/** A line's label, and its own direct or reject when it goes there. */
function LineLabelGroup({ conflict, dim, label, line, model, moving, on, onOpen, stub, stubDim, style }: {
  conflict: boolean;
  dim: boolean;
  label: string;
  line: Line;
  model: NetModel;
  moving: boolean;
  on: boolean;
  onOpen: () => void;
  stub: { transform: string } | null;
  stubDim: boolean;
  style: { transform: string };
}) {
  return (
    <>
      <LineLabel
        conflict={conflict}
        dim={dim}
        label={label}
        line={line}
        model={model}
        moving={moving}
        on={on}
        onClick={onOpen}
        style={style}
      />
      {stub ? <Stub dim={stubDim} label={label} line={line} onClick={onOpen} style={stub} /> : null}
    </>
  );
}

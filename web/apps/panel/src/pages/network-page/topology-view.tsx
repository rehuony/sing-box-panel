import type { KeyboardEvent, PointerEvent as ReactPointerEvent, RefObject } from 'react';

import { cn } from '@shared/lib/utils';
import { createPortal } from 'react-dom';
import { Network, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from '@shared/components/ui/toast-manager';
import { Fragment, useCallback, useDeferredValue, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { Rules } from '@/api/api-client';

import { IconAction } from '@/components/icon-action';
import { RegionState } from '@/components/region-state';
import { useRuleSetMatches } from '@/hooks/use-rule-set-matches';
import { useCommandSession } from '@/stores/command-session.store';

import type { MenuEntry } from './topology-menu';
import type { RoutingDraft } from './use-routing-draft';
import type { Box, Positions, Sheet } from './topology-layout';
import type { TopologyPlacement } from './use-topology-placement';
import type { Catalog, Line, Place, Plan, Walk } from './routing-graph';
import type { NetLink, NetModel, NetworkSync, RouteFocus, TopologyPick } from './network-model';

import { ViewBar } from './view-tools';
import { PickMenu } from './topology-menu';
import { TopologyDock } from './topology-dock';
import { TopologyPanel } from './topology-panels';
import { conflictsOf, totalOf } from './routing-conflicts';
import { usePlaceMeta, usePlaceName } from './topology-names';
import { fly, loadWidth, mayLight, newLights } from './link-lights';
import { Card, GroupIcon, LineEnd, LineLabel, RestIcon, SetIcon, Stub } from './topology-sheet';
import { curveTo, CW, drawLines, HD, heightOf, isLane, keepPlaces, labelID, layoutSheet, MR, widthOf } from './topology-layout';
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
  stubID,
  stubOf,
  ungroup,
  unlink,
} from './routing-graph';

function nodeFocus(lines: readonly Line[], id: string) {
  const touching = lines.filter(line => line.unit === id || line.to === id);
  const places = new Set([id, ...touching.flatMap(line => [line.unit, line.to])]);
  return { lines: new Set(touching.map(line => line.key)), places };
}

// Follow only unambiguous upstream links. A merge does not identify a single source.
function lineFocus(lines: readonly Line[], key: string) {
  let line = lines.find(each => each.key === key);
  if (!line) return null;
  const path = new Set<string>();
  const places = new Set([line.to]);
  while (line && !path.has(line.key)) {
    path.add(line.key);
    const unit: string = line.unit;
    places.add(unit);
    const incoming = lines.filter(each => each.to === unit);
    line = incoming.length === 1 ? incoming[0] : undefined;
  }
  return { lines: path, places };
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (low: number, value: number, high: number) => Math.max(low, Math.min(high, value));
const ease = (k: number) => 1 - (1 - k) ** 3;

/** All gestures use the same origin as the sheet, clear of the open library. */
function canvasPoint(element: HTMLElement, { clientX, clientY }: MouseEvent): [number, number] {
  const { left, top } = element.getBoundingClientRect();
  return [clientX - left, clientY - top];
}

/** The handle on the topology: the view's tools. */
export interface TopologyControls {
  home: () => void;
  tidy: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  createGroup: () => void;
  place: (id: string) => void;
  startPlacement: (event: ReactPointerEvent<HTMLButtonElement>, value: string, onDrag: () => void) => void;
}

/** A menu open on the sheet, at its anchor, and what picking an option does. */
interface MenuState {
  id: number;
  label?: string;
  value?: string;
  anchor: Element;
  entries: MenuEntry[];
  onClose?: () => void;
  align?: 'start' | 'end';
  checked?: ReadonlySet<string>;
  onPick: (value: string) => void;
}

/** What a press on the sheet is doing while the pointer is down. */
interface Wire {
  from: string;
  line?: string;
  ok: Set<string>;
  over: string | null;
}

// The 348px panel and its two 12px gutters.
const PANEL_SPACE = 372;
const NEW_GROUP = '+group';
const REST = '*';

/** The editing a panel or a menu asks of the sheet. */
export interface TopologyActions {
  model: NetModel;
  graph: RoutingGraph;
  closeRoute: () => void;
  apply: (plan: Plan) => void;
  unlink: (line: Line) => void;
  ungroup: (group: string) => void;
  totals: ReadonlyMap<string, number>;
  conflicts: ReturnType<typeof conflictsOf>;
  pick: (pick: TopologyPick | null) => void;
  dropSet: (unit: string, set: string) => void;
  addSet: (anchor: Element, line: Line) => void;
  leave: (group: string, member: string) => void;
  joinMenu: (anchor: Element, id: string) => void;
  setRest: (unit: string, target: string) => void;
  addMember: (anchor: Element, group: string) => void;
  reorder: (unit: string, from: number, to: number) => void;
  addLine: (anchor: Element, unit: string, value: string) => void;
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
export function TopologyView({
  catalog, controls, draft, empty, graph, model, onCloseRoute, onPick, pick, placement, route, rules, sync, zoomRef,
}: {
  catalog: Catalog;
  controls: RefObject<TopologyControls | null>;
  zoomRef: RefObject<HTMLSpanElement | null>;
  draft: RoutingDraft;
  placement: TopologyPlacement;
  sync: NetworkSync | null;
  empty?: string;
  graph: RoutingGraph;
  model: NetModel;
  onPick: (pick: TopologyPick | null) => void;
  onCloseRoute: () => void;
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
  const { keep, kept, setKept, include, remove } = placement;
  const [preview, setPreview] = useState<{
    id: string;
    x: number;
    y: number;
    scale: number;
    into: string | null;
  } | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [anchor, setAnchor] = useState<{ id: string; y: number } | null>(null);
  const [hoverNode, setHoverNode] = useState<string | null>(null);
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
  const on = useMemo(() => {
    const visible = graph.onSheet(keep);
    for (const id of keep) {
      if (id.startsWith('pending:')) visible.add(id);
    }
    if (route) visible.add(CLIENT);
    return visible;
  }, [graph, keep, route]);
  const lines = useMemo(
    () => graph.drawn(on, route ? new Set([...keep, ...route.walk.places]) : keep),
    [graph, on, keep, route],
  );
  const sheet = useMemo<Sheet>(() => ({
    cardHeight: (id) => {
      const group = graph.group(id);
      return HD + (group && !collapsed.has(id) ? Math.max(1, group.members.length) * MR + 8 : 0);
    },
    lines,
    on,
  }), [collapsed, graph, lines, on]);
  const laid = useMemo(() => {
    const layout = layoutSheet(sheet);
    // Reflow below the disclosure button without moving it under the pointer.
    if (anchor && layout.has(anchor.id)) {
      const dy = anchor.y - layout.get(anchor.id)!.y;
      for (const box of layout.values()) box.y += dy;
    }
    return layout;
  }, [sheet, anchor]);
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
  const drawn = useMemo(() => drawLines(sheet, id => display.get(id), moves?.id), [display, moves?.id, sheet]);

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
    if (pick?.kind === 'line') return lineFocus(lines, pick.key);
    if (pick?.kind === 'node') return nodeFocus(lines, pick.id);
    return route?.walk ?? null;
  }, [lines, pick, route]);

  // ---------- the camera ----------
  const cameraRef = useRef({ fitted: false, k: 1, x: 0, y: 0 });
  const goalRef = useRef<{ k: number; x: number; y: number } | null>(null);
  const backRef = useRef<{ k: number; x: number; y: number } | 'fit' | null>(null);
  const glideRef = useRef(0);
  const apply = useCallback(() => {
    const { k, x, y } = cameraRef.current;
    const percent = `${Math.round(k * 100)}%`;
    if (zoomRef.current && zoomRef.current.textContent !== percent) zoomRef.current.textContent = percent;
    if (sheetRef.current) sheetRef.current.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) scale(${k})`;
    boxRef.current?.style.setProperty('--grid-x', `${x}px`);
    boxRef.current?.style.setProperty('--grid-y', `${y}px`);
    boxRef.current?.style.setProperty('--grid-size', `${24 * k}px`);
  }, [zoomRef]);
  // The sibling toolbar mounts after the initial layout fit.
  useEffect(apply, [apply]);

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
  const fit = (soft: boolean, reveal?: string) => {
    const { panelOpen, positions, sheet } = latestRef.current;
    const element = boxRef.current;
    const placed = [...positions].filter(([id]) => !isLane(id));
    const all = placed.map(([id, box]) => ({ ...box, h: heightOf(sheet, id), w: widthOf(id) }));
    if (!element || all.length === 0) return;
    const width = element.clientWidth;
    const height = element.clientHeight;
    const wide = width >= 640;
    const right = wide && panelOpen ? PANEL_SPACE : 0;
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
    let x = (width - right) / 2 - ((x0 + x1) / 2) * k;
    const id = reveal ?? CLIENT;
    const target = positions.get(id);
    if ((x1 - x0) * k > roomWidth) {
      x = target && reveal ? width / 2 - (target.x + widthOf(id) / 2) * k : 12 - x0 * k;
    }
    if (target && (y1 - y0) * k > roomHeight) y = top + roomHeight / 2 - (target.y + HD / 2) * k;
    moveTo({ k, x, y }, soft);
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
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const tidy = () => {
    setKept(null);
    window.setTimeout(() => fitRef.current(true), 0);
  };

  useLayoutEffect(() => {
    if (!cameraRef.current.fitted && positions.size > 0 && (boxRef.current?.clientWidth ?? 0) > 0) {
      cameraRef.current.fitted = true;
      fit(false);
    }
  });

  // Refit when the library opens or the window changes size.
  useLayoutEffect(() => {
    const element = boxRef.current;
    if (!element) return;
    let width = element.clientWidth;
    let height = element.clientHeight;
    const alignGrid = () => element.style.setProperty('--grid-origin', `${element.offsetLeft}px`);
    alignGrid();
    const observer = new ResizeObserver(() => {
      if (width === element.clientWidth && height === element.clientHeight) return;
      width = element.clientWidth;
      height = element.clientHeight;
      alignGrid();
      // Fit the new viewport when the inspector closes.
      backRef.current = latestRef.current.panelOpen ? 'fit' : null;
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
      const { k: from, x, y } = cameraRef.current;
      const k = clamp(0.25, from * Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015)), 2);
      const [px, py] = canvasPoint(element, event);
      Object.assign(cameraRef.current, { k, x: px - ((px - x) * k) / from, y: py - ((py - y) * k) / from });
      apply();
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [apply]);

  // What opens moves out from under the panel and into view, no further than it takes,
  // and goes back when the panel closes.
  const revealRef = useRef('');
  // A newly created group stays in view after its inspector closes.
  const broughtRef = useRef<string | null>(null);
  useEffect(() => {
    const key = JSON.stringify([pick, route?.kind === 'set' ? route.set.id : route?.trace.target ?? null]);
    if (revealRef.current === key) return;
    revealRef.current = key;
    const element = boxRef.current;
    if (!element) return;
    if (!lit || !panelOpen) {
      if (backRef.current === 'fit') fit(true);
      else if (backRef.current) moveTo(backRef.current, true);
      backRef.current = null;
      return;
    }
    const view = goalRef.current ?? { ...cameraRef.current };
    const width = element.clientWidth;
    if (width < 640) {
      const id = pick?.kind === 'line' ? labelID(pick.key) : pick?.id;
      const box = pick?.kind === 'line' ? drawn.get(pick.key)?.label : id ? positions.get(id) : undefined;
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
    const limit = width - PANEL_SPACE - 16;
    let next = { ...view };
    if (x1 - x0 > limit - 32) {
      const scale = ((limit - 32) / (x1 - x0)) * k;
      const middle = element.clientHeight / 2;
      next = { k: scale, x: 16 - ((x0 - view.x) / k) * scale, y: middle - ((middle - view.y) / k) * scale };
    } else if (x1 > limit || x0 < 16) {
      next.x += x1 > limit ? limit - x1 : 16 - x0;
    }
    // Clear of the controls below, when it fits between them.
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
    if (next === graph.plan) return true;
    if (!new RoutingGraph(next, catalog).acyclic()) {
      toast.add({ title: t('network.topology.why.loop'), type: 'warning' });
      return false;
    }
    // Keep the source available for the next wire after its last rule is removed.
    if (next.tables.length < graph.plan.tables.length) {
      const remaining = new Set(next.tables.map(table => table.unit));
      for (const { unit } of graph.plan.tables) {
        if (!remaining.has(unit)) include(unit);
      }
    }
    draft.edit(() => next);
    return true;
  };
  const openLine = (next: Plan, key: string) => {
    const line = new RoutingGraph(next, catalog).line(key);
    onPick(!line ? null : line.quiet ? { id: line.unit, kind: 'node' } : { key, kind: 'line' });
  };
  // A built-in exit on the floor gets a source only after its rule is chosen.
  const bindTarget = (unit: string, id: string, nextPlan: Plan) => {
    const end = stubOf(id)?.end;
    if (!end) {
      if (id !== DIRECT && id !== REJECT && !on.has(id)) include(id);
      return;
    }
    if (!on.has(id)) return;
    const bound = stubID(unit, end);
    remove(id);
    if (end === DIRECT && !nextPlan.tables.some(table => table.unit === unit)) include(bound);
    const box = positions.get(id)!;
    const next = new Map(positions);
    next.delete(id);
    next.set(bound, box);
    setKept(next);
  };

  /** Where a set's traffic goes from a unit now: on this line, another, the rest, or nowhere near. */
  const setTrail = (unit: string, set: string, to: string): string => {
    const line = graph.ruled(unit).find(each => each.sets.includes(set));
    if (line && line.to === to) return t('network.topology.onThisLine');
    if (line) return `→ ${nameOf(line.to)}`;
    return unit === CLIENT || graph.pathOf(set).places.has(unit) ? t('network.topology.rest') : t('network.topology.unreachableHere');
  };
  const setEntries = (unit: string, to: string, rest: boolean): MenuEntry[] => {
    const table = graph.lines(unit);
    const restLine = table.find(line => line.rest);
    return [
      ...sets.map((set) => {
        return { icon: <SetIcon icon={set.icon} />, label: set.name, trail: setTrail(unit, set.id, to), value: set.id };
      }),
      ...(sets.length ? [{ separator: true as const }] : []),
      {
        icon: <RestIcon />,
        label: t(graph.ruled(unit).length > 0 ? 'network.topology.restTraffic' : 'network.topology.allTraffic'),
        trail: rest || restLine?.to === to ? t('network.topology.onThisLine') : `→ ${nameOf(restLine?.to ?? DIRECT)}`,
        value: REST,
      },
    ];
  };

  const openMenu = (anchor: Element, spec: Omit<MenuState, 'id' | 'anchor'>) => {
    menuIDRef.current += 1;
    setMenu({ ...spec, anchor, id: menuIDRef.current });
  };

  /** A new line carries one rule set, or the rest, picked as it is drawn. */
  const lineMenu = (anchor: Element, unit: string, id: string) => {
    const target = stubOf(id)?.end ?? id;
    const to = graph.drawnTo(unit, target);
    openMenu(anchor, {
      entries: [{ head: `${nameOf(unit)} → ${nameOf(target)}` }, ...setEntries(unit, to, false)],
      label: t('network.topology.lineSets'),
      onClose: () => setWireShown(false),
      onPick: (choice) => {
        const next = choice === REST
          ? setRest(graph.plan, unit, target)
          : routeSet(graph.plan, unit, choice, target);
        setWireShown(false);
        if (!commit(next)) return;
        bindTarget(unit, id, next);
        onPick(null);
        onCloseRoute();
      },
    });
  };

  const moveLineTo = (line: Line, id: string, stay = false) => {
    const target = stubOf(id)?.end ?? id;
    if (line.target === target) return;
    const next = moveLine(graph.plan, line.unit, line.target, target);
    if (!commit(next)) return;
    bindTarget(line.unit, id, next);
    if (!stay) openLine(next, `${line.unit}>${graph.drawnTo(line.unit, target)}`);
  };

  const actions: TopologyActions = {
    addLine: (anchor, unit, value) => lineMenu(anchor, unit, value),
    addMember: (anchor, id) => {
      const group = graph.group(id)!;
      const fits = graph.places().filter(place => graph.accepts(group, place));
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
      const groups = graph.plan.groups.filter(group => graph.accepts(group, place));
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
          include(group, positions.get(id));
          onPick({ id: group, kind: 'node' });
          toast.add({ title: t('network.topology.grouped', { group: name, node: place.name }), type: 'success' });
        },
      });
    },
    leave: (group, member) => {
      const next = leave(graph.plan, group, member);
      if (!commit(next)) return;
      const box = positions.get(group);
      include(member, box ? { x: box.x, y: box.y + sheet.cardHeight(group) + 32 } : undefined);
      toast.add({ title: t('network.topology.left', { group: graph.nameOf(group), node: graph.nameOf(member) }), type: 'success' });
    },
    menu: (anchor, spec) => openMenu(anchor, spec),
    model,
    moveLine: (line, target, follow) => moveLineTo(line, target, !follow),
    pick: onPick,
    reorder: (unit, from, to) => {
      if (from !== to) commit(reorderLine(graph.plan, unit, from, to));
    },
    closeRoute: onCloseRoute,
    setRest: (unit, target) => commit(setRest(graph.plan, unit, target)),
    totals,
    ungroup: (id) => {
      const group = graph.group(id)!;
      const result = ungroup(graph.plan, id);
      if (!commit(result.plan)) return;
      for (const member of group.members) include(member);
      if (kept && result.first && kept.has(id)) setKept(new Map(kept).set(result.first, kept.get(id)!));
      onPick(result.first ? { id: result.first, kind: 'node' } : null);
      toast.add({ title: t('network.topology.ungrouped', { group: group.name }), type: 'success' });
    },
    unlink: (line) => {
      if (line.sets.length === 0 && line.target === DIRECT) {
        remove(line.to);
        onPick(null);
        return;
      }
      const next = unlink(graph.plan, line.unit, line.target);
      if (!commit(next)) return;
      openLine(next, line.key);
      toast.add({
        title: line.sets.length > 0
          ? t('network.topology.unlinked', { count: line.sets.length, from: nameOf(line.unit), to: nameOf(line.to) })
          : t(line.target === REJECT ? 'network.topology.unlinkedRest' : 'network.topology.removedExit', {
              from: nameOf(line.unit), to: nameOf(line.to),
            }),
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
    include(result.group, positions.get(into));
    onPick({ id: result.group, kind: 'node' });
    toast.add({ title: t('network.topology.joined', { group: name, node: graph.nameOf(id) }), type: 'success' });
  }

  /** Whether a card may be dropped on another to group them: nodes of one kind, or a group that takes it. */
  const joinable = (id: string, other: string | null): other is string => {
    if (!other || other === id) return false;
    const place = graph.place(id);
    const target = graph.place(other);
    if (!place || !target || (place.kind !== 'fleet' && place.kind !== 'imported')) return false;
    return target.kind === 'group' ? graph.accepts(target.group!, place) : target.kind === place.kind;
  };

  // ---------- presses on the sheet ----------
  const local = (event: PointerEvent): [number, number] => {
    const [px, py] = canvasPoint(boxRef.current!, event);
    const { k, x, y } = cameraRef.current;
    return [(px - x) / k, (py - y) / k];
  };
  const gestureRef = useRef<AbortController | null>(null);
  useEffect(() => () => gestureRef.current?.abort(), []);
  const cancelGesture = () => {
    gestureRef.current?.abort();
    gestureRef.current = null;
    eatClickRef.current = true;
    setPreview(null);
    setMoves(null);
    setWire(null);
    setWireShown(false);
    setHover(null);
    if (boxRef.current) boxRef.current.style.cursor = '';
  };
  const track = (
    pointer: ReactPointerEvent,
    move: (event: PointerEvent) => void,
    end: (event: PointerEvent) => void,
  ) => {
    const controller = new AbortController();
    gestureRef.current = controller;
    const { signal } = controller;
    window.addEventListener('pointermove', (event) => {
      if (event.pointerId === pointer.pointerId) move(event);
    }, { signal });
    window.addEventListener('pointerup', (event) => {
      if (event.pointerId !== pointer.pointerId) return;
      controller.abort();
      gestureRef.current = null;
      end(event);
    }, { signal });
    window.addEventListener('pointercancel', (event) => {
      if (event.pointerId === pointer.pointerId) cancelGesture();
    }, { signal });
    window.addEventListener('blur', cancelGesture, { signal });
  };
  const cardAt = (target: Element | null) => {
    const element = target?.closest<HTMLElement>('[data-card],[data-stub]');
    return element?.dataset.card ?? element?.dataset.stub ?? null;
  };
  // Drops on the library or inspector leave the sheet unchanged.
  const dropTarget = (event: PointerEvent) => {
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (!target || !boxRef.current?.contains(target) || target.closest('[data-overlay]')) return null;
    return target;
  };
  const cardUnder = (event: PointerEvent) => cardAt(dropTarget(event));

  const startWire = (from: string, line?: Line): Wire => {
    const targets = [...on, ...lines.filter(each => stubOf(each.to)).map(each => each.to)];
    const ok = new Set(targets.filter(id => id !== line?.to && (id.startsWith('pending:') || !graph.why(from, id))));
    return { from, line: line?.key, ok, over: null };
  };
  const finishWire = (current: Wire, over: string | null) => {
    setWire(null);
    setHover(null);
    if (!over || !current.ok.has(over) || !on.has(current.from) || !graph.routes(current.from)) {
      setWireShown(false);
      const why = over && graph.why(current.from, over);
      if (why && why !== 'self') toast.add({ title: t(`network.topology.why.${why}`), type: 'warning' });
      return;
    }
    if (current.line) {
      setWireShown(false);
      moveLineTo(graph.line(current.line)!, over);
      return;
    }
    const escaped = CSS.escape(over);
    const anchor = sheetRef.current!.querySelector(`[data-card-head="${escaped}"],[data-stub="${escaped}"]`)!;
    lineMenu(anchor, current.from, over);
  };

  const removeCard = (id: string) => {
    remove(id);
    if (pick?.kind === 'node' && pick.id === id) onPick(null);
  };

  const addToSheet = (id: string, box?: Box) => {
    setWire(null);
    onCloseRoute();
    if (on.has(id)) {
      onPick({ id, kind: 'node' });
      return;
    }
    onPick(null);
    include(id);
    if (box) {
      instantRef.current = true;
      cameraRef.current.fitted = true;
      backRef.current = null;
      setKept(new Map(positions).set(id, box));
    } else {
      window.setTimeout(() => fitRef.current(true, id), 0);
    }
  };
  const libraryID = (value: string) => {
    if (value !== DIRECT && value !== REJECT) return value;
    let i = 1;
    while (keep.has(stubID(`pending:${i}`, value))) i++;
    return stubID(`pending:${i}`, value);
  };
  const connectTerminal = (id: string) => {
    const sources = [...on].filter(unit => graph.routes(unit));
    if (!sources.length) {
      toast.add({ title: t('network.topology.needSource'), type: 'info' });
      return;
    }
    const anchor = sheetRef.current!.querySelector(`[data-stub="${id}"]`)!;
    if (sources.length === 1) return lineMenu(anchor, sources[0]!, id);
    const label = t('network.topology.chooseSource');
    openMenu(anchor, {
      entries: [{ head: label }, ...sources.map(unit => ({ label: nameOf(unit), value: unit }))],
      label,
      onPick: unit => lineMenu(anchor, unit, id),
    });
  };
  const startPlacement = (event: ReactPointerEvent<HTMLButtonElement>, value: string, onDrag: () => void) => {
    if (gestureRef.current) return;
    const id = libraryID(value);
    const x0 = event.clientX;
    const y0 = event.clientY;
    const dropBox = (move: PointerEvent) => {
      const [x, y] = local(move);
      return { x: x - widthOf(id) / 2, y: y - heightOf(sheet, id) / 2 };
    };
    let moved = false;
    track(event, (move) => {
      if (!moved && Math.hypot(move.clientX - x0, move.clientY - y0) < 4) return;
      if (!moved) onDrag();
      moved = true;
      const other = cardUnder(move);
      const into = joinable(id, other) ? other : null;
      setPreview({ id, into, scale: cameraRef.current.k, x: move.clientX, y: move.clientY });
    }, (end) => {
      if (!moved) return;
      eatClickRef.current = true;
      setPreview(null);
      const under = dropTarget(end);
      if (!under) return;
      const into = cardAt(under);
      if (!into) addToSheet(id, dropBox(end));
      else if (joinable(id, into)) joinInto(id, into);
      else toast.add({ title: t('network.topology.incompatibleGroup'), type: 'warning' });
    });
  };

  useImperativeHandle(controls, () => ({
    home: () => fit(true),
    tidy,
    zoomIn: () => zoom(1.25),
    zoomOut: () => zoom(0.8),
    place: value => addToSheet(libraryID(value)),
    startPlacement,
    createGroup: () => {
      const id = newGroupID();
      if (!commit(addGroup(graph.plan, nextGroupName(), id))) return;
      setWire(null);
      onCloseRoute();
      include(id);
      broughtRef.current = id;
      onPick({ id, kind: 'node' });
    },
  }));

  const pointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    // A menu's press bubbles here through its portal; only the sheet's own count.
    if (gestureRef.current || event.button !== 0 || !event.currentTarget.contains(target)) return;
    if (target.closest('[data-overlay],[data-hit],[data-fold],[data-remove]')) return;
    if (wire && target.closest('[data-card],[data-stub]')) return;
    // What is taken is where it will stay.
    if (tween) {
      cancelAnimationFrame(tweenRef.current);
      setTween(null);
    }
    const label = target.closest<HTMLElement>('[data-label]');
    const port = target.closest<HTMLElement>('[data-port]');
    const card = target.closest<HTMLElement>('[data-card],[data-stub]');
    const [x0, y0] = [event.clientX, event.clientY];

    if (label) {
      // A label dragged up or down changes when its line is tried; a click opens the line.
      const line = graph.line(label.dataset.label!);
      const ruled = line ? graph.ruled(line.unit) : [];
      const from = ruled.findIndex(each => each.key === line?.key);
      if (!line || from < 0 || ruled.length < 2) return;
      const box = drawn.get(line.key)!.label;
      const stub = stubOf(line.to) ? display.get(line.to) : undefined;
      let moved = false;
      track(event, (move) => {
        const dy = (move.clientY - y0) / cameraRef.current.k;
        if (!moved && Math.abs(move.clientY - y0) < 4) return;
        moved = true;
        setHover(line.key);
        const at = new Map<string, Box>([[labelID(line.key), { ...box, y: box.y + dy }]]);
        if (stub) at.set(line.to, { ...stub, y: stub.y + dy });
        setMoves({ at, id: labelID(line.key), join: null });
      }, (end) => {
        if (!moved) return;
        eatClickRef.current = true;
        const y = box.y + (end.clientY - y0) / cameraRef.current.k;
        const to = ruled.filter(each => each.key !== line.key && drawn.get(each.key)!.label.y < y).length;
        setMoves(null);
        setHover(null);
        if (to !== from) commit(reorderLine(graph.plan, line.unit, from, to));
      });
      return;
    }

    if (port) {
      // A press picks a source. A drag draws from that source all the way to its target.
      const unit = port.dataset.port!;
      const line = port.dataset.line ? graph.line(port.dataset.line) : undefined;
      const start = display.get(unit)!;
      const a: [number, number] = [start.x + CW, start.y + sheet.cardHeight(unit) / 2];
      let current = startWire(unit, line);
      let moved = false;
      track(event, (move) => {
        if (!moved && Math.hypot(move.clientX - x0, move.clientY - y0) < 4) return;
        if (!moved) {
          moved = true;
          setHoverNode(null);
          setHover(line?.key ?? null);
          setWire(current);
          setWireShown(true);
        }
        const over = cardUnder(move);
        const target = over && current.ok.has(over) ? display.get(over) : null;
        const end: [number, number] = target ? [target.x, target.y + heightOf(sheet, over!) / 2] : local(move);
        wireRef.current?.setAttribute('d', `M${a[0]} ${a[1]}${curveTo(a, end).d}`);
        if (over !== current.over) {
          current = { ...current, over };
          setWire(current);
        }
      }, (end) => {
        if (!moved) return;
        eatClickRef.current = true;
        finishWire(current, cardUnder(end));
      });
      return;
    }

    if (card) {
      // A card moves with its labels and its own direct and reject; dropped on another it groups with it.
      const id = card.dataset.stub ?? card.dataset.card!;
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
      track(event, (move) => {
        const { k } = cameraRef.current;
        const dx = (move.clientX - x0) / k;
        const dy = (move.clientY - y0) / k;
        if (!moved && Math.hypot(dx, dy) * k < 4) return;
        moved = true;
        shift = [dx, dy];
        const over = card.dataset.stub ? null : cardUnder(move);
        aim = joinable(id, over) ? over : null;
        setHover(null);
        const at = new Map(own.map(([key, box]) => [key, { ...box, x: box.x + dx, y: box.y + dy }]));
        setHoverNode(null);
        setMoves({ at, id, join: aim });
      }, (end) => {
        if (!moved) return;
        eatClickRef.current = true;
        setMoves(null);
        if (!dropTarget(end)) return;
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
    track(event, (move) => {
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
      if (wire) setWire(null);
      if (pick) onPick(null);
      if (route?.kind === 'set') onCloseRoute();
    });
  };

  const pointerOver = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch' || wire || moves || !event.currentTarget.contains(event.target as Node)) return;
    const key = (event.target as Element).closest<HTMLElement>('[data-line]')?.dataset.line ?? null;
    if (key !== hover) setHover(key);
    setHoverNode((event.target as Element).closest<HTMLElement>('[data-card]')?.dataset.card ?? null);
  };

  // ---------- keys ----------
  useEffect(() => {
    const down = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || useCommandSession.getState().open) return;
      if (gestureRef.current) {
        if (event.key === 'Escape') {
          cancelGesture();
          event.preventDefault();
        }
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.altKey && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) draft.redo();
        else draft.undo();
      } else if (mod || event.altKey) {
        // Other shortcuts belong to the browser and the shell.
      } else if (event.key === 'Escape' && wire) {
        setWire(null);
        setWireShown(false);
      } else if (event.key === 'Escape' && (pick || route)) {
        onPick(null);
        onCloseRoute();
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
    const right = floor.clientWidth - (wide && panelOpen ? PANEL_SPACE : 0) - 16;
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
  const focus = useMemo(() => {
    if (moves || wire || preview) return null;
    if (lit) return lit;
    if (hover) return lineFocus(lines, hover);
    return hoverNode ? nodeFocus(lines, hoverNode) : null;
  }, [hover, hoverNode, lines, lit, moves, wire, preview]);
  const hard = focus !== null;
  const connected = new Set(lines.flatMap(line => [line.unit, line.to]));
  const roving = pick?.kind === 'node' && on.has(pick.id) ? pick.id : on.values().next().value;
  const handle = !wire && !moves ? (hover ?? (pick?.kind === 'line' ? pick.key : null)) : null;
  const handleAt = handle ? drawn.get(handle)?.end : undefined;
  const handleLine = handle ? lines.find(line => line.key === handle) : undefined;
  const toggleLine = (key: string) => onPick(pick?.kind === 'line' && pick.key === key ? null : { key, kind: 'line' });
  const lineText = (line: Line) => {
    const carried = [...line.sets.map(set => model.sets.get(set)?.name ?? set), ...(line.rest ? [t(line.count === 1 && line.sets.length === 0 ? 'network.topology.allTraffic' : 'network.topology.restTraffic')] : [])]
      .join(t('common.listSeparator'));
    const text = t('network.topology.lineText', { sets: carried, target: nameOf(line.to) });
    return line.sets.length > 0 && line.count > 1 ? t('network.topology.lineNth', { index: line.index + 1, text }) : text;
  };
  const translate = (box: Box | undefined) => ({ transform: `translate(${(box?.x ?? 0).toFixed(1)}px,${(box?.y ?? 0).toFixed(1)}px)` });

  const renderCard = (id: string, ghost = false) => {
    const end = stubOf(id)?.end;
    const style = translate(ghost ? undefined : at(id));
    const canRemove = !ghost && !wire && !connected.has(id) && keep.has(id);
    const onRemove = canRemove ? () => removeCard(id) : undefined;
    if (end) {
      return (
        <Stub
          aim={wire?.over === id}
          id={id}
          key={id}
          kind={end}
          label={nameOf(id)}
          onClick={() => connectTerminal(id)}
          onRemove={onRemove}
          style={style}
        />
      );
    }
    const place = graph.place(id);
    if (!place) return null;
    const join = moves?.join === id || preview?.into === id;
    let joinHint: string | null = null;
    if (join) {
      joinHint = graph.group(id)
        ? t('network.topology.joinGroup', { group: place.name })
        : t('network.topology.joinNew', { node: graph.nameOf(moves?.id ?? preview!.id) });
    }
    return (
      <Card
        aim={join || (wire?.over === id && wire.ok.has(id))}
        collapsed={collapsed.has(id)}
        dim={focus !== null && !focus.places.has(id)}
        dragging={ghost || moves?.id === id}
        exit={graph.isExit(id) && place.group?.members.length !== 0 && !lines.some(line => line.unit === id)}
        joinHint={joinHint}
        key={id}
        model={model}
        nameOf={member => graph.nameOf(member)}
        connecting={wire?.from === id}
        onConnect={() => {
          onPick(null);
          onCloseRoute();
          const current = startWire(id);
          if (current.ok.size) setWire(current);
          else toast.add({ title: t('network.topology.needTarget'), type: 'info' });
        }}
        onRemove={onRemove}
        onKeyDown={cardKeys}
        onToggle={() => {
          const next = new Set(collapsed);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          setAnchor({ id, y: display.get(id)!.y });
          setCollapsed(next);
        }}
        onOpen={() => onPick(pick?.kind === 'node' && pick.id === id ? null : { id, kind: 'node' })}
        place={place}
        pressed={pick?.kind === 'node' && pick.id === id}
        refused={wire !== null && !wire.ok.has(id) && id !== wire.from}
        routes={graph.routes(id)}
        style={style}
        tabIndex={id === roving ? 0 : -1}
      />
    );
  };

  return (
    <div
      className='absolute inset-0 flex'
      onPointerDownCapture={() => {
        eatClickRef.current = false;
      }}
      onClickCapture={(event) => {
        if (!event.detail || !eatClickRef.current) return;
        event.stopPropagation();
        event.preventDefault();
      }}
    >
      <TopologyDock
        empty={empty}
        graph={graph}
        model={model}
        on={on}
        sync={sync}
        controls={controls}
        selected={pick?.kind === 'node' ? pick.id : undefined}
      />
      {preview && createPortal(
        <div
          aria-hidden
          className='pointer-events-none fixed z-(--z-popover) origin-top-left'
          inert
          style={{
            left: preview.x,
            top: preview.y,
            transform: `scale(${preview.scale}) translate(${-widthOf(preview.id) / 2}px, ${-heightOf(sheet, preview.id) / 2}px)`,
          }}
        >
          {renderCard(preview.id, true)}
        </div>,
        document.body,
      )}
      <div
        className={cn(
          'min-w-0 flex-1 cursor-grab touch-none select-none',
          wire && '[&_[data-label]]:pointer-events-none [&_[data-port]]:pointer-events-none [&_[data-hit]]:pointer-events-none [&_[data-card]_button]:cursor-crosshair',
          preview && 'cursor-grabbing',
        )}
        onClickCapture={(event) => {
          if (!wire || !sheetRef.current?.contains(event.target as Node)) return;
          const id = cardAt(event.target as Element);
          if (!id) return;
          event.preventDefault();
          event.stopPropagation();
          finishWire(wire, id);
        }}
        onPointerDown={pointerDown}
        onPointerLeave={() => {
          setHover(null);
          setHoverNode(null);
        }}
        onPointerOver={pointerOver}
        ref={boxRef}
      >
        {/* The grid spans the canvas. The camera uses only the space beside the library. */}
        <div
          aria-hidden
          className='pointer-events-none absolute inset-0 [background-image:radial-gradient(circle_at_1px_1px,color-mix(in_oklab,var(--color-map-line)_13%,transparent)_1px,transparent_1.5px)] [background-position:calc(var(--grid-origin,0px)+var(--grid-x,0px))_var(--grid-y,0px)] [background-size:var(--grid-size,24px)_var(--grid-size,24px)]'
        />
        <div className='@container relative h-full'>
          <div aria-label={t('network.topology.cards')} className='absolute top-0 left-0 h-0 w-0 origin-top-left' ref={sheetRef} role='group'>
            {/* Uncapped inline: the base styles would cap the image at its parent's zero width. */}
            <svg aria-hidden='true' className='pointer-events-none absolute top-0 left-0 overflow-visible' height='1' style={{ maxWidth: 'none' }} width='1'>
              <defs>
                {(['line', 'warning', 'accent'] as const).map(kind => (
                  <marker id={`topology-arrow-${kind}`} key={kind} markerHeight='7' markerUnits='userSpaceOnUse' markerWidth='7' orient='auto-start-reverse' refX='7' refY='4' viewBox='0 0 8 8'>
                    <path d='M0 0.5L8 4L0 7.5z' style={{ fill: { accent: 'var(--color-primary)', line: 'var(--color-map-line)', warning: 'var(--color-warning)' }[kind] }} />
                  </marker>
                ))}
              </defs>
              {lines.map((line) => {
                const path = drawn.get(line.key);
                if (!path) return null;
                const links = lineLinks.get(line.key) ?? [];
                const broken = links.some(link => link.broken);
                const lighted = focus?.lines.has(line.key) ?? false;
                const soft = !lit && hover === line.key;
                const rate = links.reduce((sum, link) => ({
                  download: sum.download + (link.rate?.download ?? 0),
                  upload: sum.upload + (link.rate?.upload ?? 0),
                }), { download: 0, upload: 0 });
                let marker = 'line';
                if (broken) marker = 'warning';
                else if (lighted || soft) marker = 'accent';
                return (
                  <g key={line.key}>
                    <path
                      className={cn(
                        'fill-none [stroke-linecap:round] [stroke-linejoin:round] transition-opacity duration-150 ease-out',
                        broken ? '[stroke:var(--color-warning)] [stroke-dasharray:3_5]' : '[stroke:var(--color-map-line)]',
                        lighted || soft ? 'opacity-95' : 'opacity-60',
                        (lighted || soft) && !broken && '[stroke:var(--color-primary)]',
                        hard && !lighted && !soft && 'opacity-10',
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
                      onClick={() => toggleLine(line.key)}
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
              const lighted = focus?.lines.has(line.key) ?? false;
              const label = `${nameOf(line.unit)}, ${lineText(line)}`;
              const open = () => toggleLine(line.key);
              const stub = stubOf(line.to);
              return (
                <Fragment key={line.key}>
                  <LineLabel
                    conflict={dead.has(line.key)}
                    dim={hard && !lighted}
                    label={label}
                    line={line}
                    model={model}
                    moving={moves?.id === labelID(line.key)}
                    on={pick?.kind === 'line' ? pick.key === line.key : !pick && !!lit?.lines.has(line.key)}
                    onClick={open}
                    style={translate(drawn.get(line.key)?.label)}
                  />
                  {stub && (
                    <Stub
                      aim={wire?.over === line.to && wire.ok.has(line.to)}
                      dim={(hard && !lighted) || (wire !== null && !wire.ok.has(line.to))}
                      id={line.to}
                      kind={stub.end}
                      label={label}
                      line={line}
                      onClick={open}
                      style={translate(at(line.to))}
                    />
                  )}
                </Fragment>
              );
            })}
            {[...on].map(id => renderCard(id))}
            {handleAt && handleLine ? <LineEnd line={handleLine} x={handleAt.x} y={handleAt.y} /> : null}
          </div>
          {on.size === 0 && !preview && (
            <RegionState
              className='pointer-events-none absolute inset-0'
              icon={Network}
              title={t('network.topology.start')}
            />
          )}
          {wire && !wireShown && (
            <ViewBar className='absolute top-3 start-1/2 max-w-[calc(100%-7rem)] -translate-x-1/2 gap-1 rounded-xl ps-3 pe-1 text-compact' data-overlay>
              <span className='truncate' role='status'>{t('network.topology.chooseEnd', { name: nameOf(wire.from) })}</span>
              <IconAction label={t('common.cancel')} onClick={() => setWire(null)}><X aria-hidden /></IconAction>
            </ViewBar>
          )}
          {pick || route
            ? <TopologyPanel actions={actions} key={pick?.kind === 'line' ? pick.key : pick?.id} pick={pick} route={route} />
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
      </div>
    </div>
  );
}

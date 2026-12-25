import type { KeyboardEvent, MouseEvent, PointerEvent as ReactPointerEvent, RefObject } from 'react';

import { cn } from '@shared/lib/utils';
import { createPortal } from 'react-dom';
import { Network, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ReactFlowProvider } from '@xyflow/react';
import { toast } from '@shared/components/ui/toast-manager';
import { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';

import type { Rules } from '@/api/api-client';

import { IconAction } from '@/components/icon-action';
import { RegionState } from '@/components/region-state';
import { useCommandSession } from '@/stores/command-session.store';

import type { RoutingDraft } from './use-routing-draft';
import type { Box, Positions, Sheet } from './topology-layout';
import type { Line, RoutingGraph, Walk } from './routing-graph';
import type { NetLink, NetModel, NetworkSync, RouteFocus, TopologyPick } from './network-model';

import { ViewBar } from './view-tools';
import { PickMenu } from './topology-menu';
import { Card, Stub } from './topology-sheet';
import { TopologyDock } from './topology-dock';
import { usePlaceName } from './topology-names';
import { TopologyPanel } from './topology-panels';
import { TopologyCanvas } from './topology-canvas';
import { placeNode, routeEdge } from './topology-flow';
import { useTopologyCamera } from './use-topology-camera';
import { useTopologyActions } from './use-topology-actions';
import { fly, land, mayLight, newLights } from './link-lights';
import { CleanupDialog, TopologyTools } from './topology-tools';
import { cleanWorkspace, deleteSelection, place } from './topology-workspace';
import { CLIENT, DIRECT, newTerminalID, REJECT, requiredRest, stubOf } from './routing-graph';
import { arrange, HD, heightOf, keepPlaces, layoutSheet, lineCourses, MR, widthOf } from './topology-layout';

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

export interface TopologyControls {
  home: () => void;
  tidy: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  createGroup: () => void;
  place: (id: string) => void;
  startPlacement: (event: ReactPointerEvent<HTMLButtonElement>, value: string, onDrag: () => void) => void;
}

interface TopologyProps {
  empty?: string;
  model: NetModel;
  draft: RoutingDraft;
  graph: RoutingGraph;
  onCloseRoute: () => void;
  route: RouteFocus | null;
  rules: Rules | undefined;
  sync: NetworkSync | null;
  pick: TopologyPick | null;
  drawing: Pick<Sheet, 'on' | 'lines'>;
  zoomRef: RefObject<HTMLSpanElement | null>;
  onPick: (pick: TopologyPick | null) => void;
  controls: RefObject<TopologyControls | null>;
}

export function TopologyView(props: TopologyProps) {
  return <ReactFlowProvider><WorkspaceView {...props} /></ReactFlowProvider>;
}

function WorkspaceView({
  controls, draft, drawing, empty, graph, model, onCloseRoute, onPick, pick, route, rules, sync, zoomRef,
}: TopologyProps) {
  const { t } = useTranslation();
  const placeName = usePlaceName();
  const boxRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const lightsRef = useRef<HTMLDivElement>(null);
  const seenRef = useRef(new Map<string, string>());
  const eatClickRef = useRef(false);
  const workspace = draft.workspace!;
  const { keep, kept } = workspace;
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

  const [wire, setWire] = useState<string | null>(null);
  const [draggingWire, setDraggingWire] = useState(false);
  const [ranking, setRanking] = useState<{ key: string; target?: string } | null>(null);
  const [joining, setJoining] = useState<string | null>(null);
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [selecting, setSelecting] = useState(false);
  const [confirmClean, setConfirmClean] = useState(false);
  const cleanup = useMemo(
    () => confirmClean ? cleanWorkspace(workspace, graph, draft.unresolved) : null,
    [confirmClean, draft.unresolved, graph, workspace],
  );

  const { lines, on } = drawing;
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

  const { courses, inlets } = useMemo(() => lineCourses(sheet, id => positions.get(id)), [positions, sheet]);
  const { actions, createGroup, joinInto, lineMenu, menu, moveLineTo, setMenu } = useTopologyActions({
    draft, graph, model, onCloseRoute, onPick, positions, rules, sheet,
  });
  const dead = useMemo(
    () => new Set(actions.conflicts.filter(each => each.full).map(each => each.line)),
    [actions.conflicts],
  );
  const inspect = pick?.kind === 'node' ? pick.id : pick?.kind === 'line' ? graph.line(pick.key)?.to ?? null : route ? CLIENT : null;
  const camera = useTopologyCamera(boxRef, zoomRef, sheet, positions, inspect, !!kept);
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

  const byKey = new Map(lines.map(line => [line.key, line]));
  const terminals = new Map(lines.filter(line => stubOf(line.to)).map(line => [line.to, line]));
  const cards = new Set([...on, ...terminals.keys()]);
  const selectedCards = new Set([...selection].filter(id => cards.has(id)));
  const selectedLines = new Set([...selection].filter(id => byKey.has(id)));
  const count = selectedCards.size + selectedLines.size;
  if (selection.size && (pick || route)) setSelection(new Set());
  else if (selection.size !== count) setSelection(new Set([...selectedCards, ...selectedLines]));

  const nameOf = (id: string) => placeName(graph, id);
  const lineText = (line: Line) => {
    const carried = [...line.sets.map(set => model.sets.get(set)?.name ?? set), ...(line.rest ? [t(line.count === 1 && line.sets.length === 0 ? 'network.topology.allTraffic' : 'network.topology.restTraffic')] : [])]
      .join(t('common.listSeparator'));
    const text = t('network.topology.lineText', { sets: carried, target: nameOf(line.to) });
    return line.sets.length > 0 && line.count > 1 ? t('network.topology.lineNth', { index: line.index + 1, text }) : text;
  };

  const focus = useMemo(() => {
    if (wire || preview || selection.size || ranking) return null;
    if (lit) return lit;
    if (hover) return lineFocus(lines, hover);
    return hoverNode ? nodeFocus(lines, hoverNode) : null;
  }, [hover, hoverNode, lines, lit, preview, ranking, selection, wire]);

  // Each reading with traffic sends its light along its line, in the sheet's own coordinates.
  useEffect(() => {
    const shown = (key: string) => (lit ? lit.lines.has(key) : graph.line(key));
    const lined = [...lineLinks].flatMap(([key, each]) => (shown(key) ? each.map(link => link.key) : []));
    const lights = newLights(model, seenRef.current, new Set(lined), lit !== null);
    const layer = lightsRef.current;
    if (lights.length === 0 || wire || !mayLight(layer)) return;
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

  function select(ids: ReadonlySet<string>) {
    onPick(null);
    onCloseRoute();
    setWire(null);
    setSelection(ids);
  }
  function clear() {
    setSelecting(false);
    select(new Set());
  }
  function toggle(event: MouseEvent, id: string) {
    if (!selecting && !event.metaKey && !event.ctrlKey && !event.shiftKey) return false;
    const next = new Set(selection);
    if (pick) next.add(pick.kind === 'node' ? pick.id : pick.key);
    if (!next.delete(id)) next.add(id);
    select(next);
    return true;
  }
  const selectAll = () => select(new Set(cards));
  const remove = (nodes: ReadonlySet<string>, edges: ReadonlySet<string>) => {
    if ([...nodes].every(id => requiredRest(terminals.get(id)))
      && [...edges].every(key => requiredRest(byKey.get(key)))) {
      toast.add({ title: t('network.canvas.requiredRest'), type: 'info' });
      return;
    }
    draft.edit(current => deleteSelection(current, nodes, edges, lines));
    clear();
  };
  const removeSelected = () => {
    if (pick?.kind === 'line') remove(new Set(), new Set([pick.key]));
    else if (pick?.kind === 'node') remove(new Set([pick.id]), new Set());
    else if (count) remove(selectedCards, selectedLines);
  };
  const applyCleanup = (result: ReturnType<typeof cleanWorkspace>) => {
    if (result.workspace.plan === graph.plan && !result.islands) {
      setConfirmClean(false);
      toast.add({ title: t('network.canvas.cleanAlready'), type: 'info' });
      return;
    }
    draft.edit(() => result.workspace);
    setConfirmClean(false);
    clear();
    toast.add({ title: t('network.canvas.cleaned'), type: 'success' });
  };
  const clean = () => {
    const result = cleanWorkspace(workspace, graph, draft.unresolved);
    if (result.workspace.plan !== graph.plan) setConfirmClean(true);
    else applyCleanup(result);
  };

  function canConnect(from: string, id: string) {
    return on.has(from) && graph.routes(from) && !graph.catalog.issues?.has(from)
      && cards.has(id) && !graph.catalog.issues?.has(id) && (id.startsWith('pending:') || !graph.why(from, id));
  }
  function source(from: string, drag = false) {
    clear();
    if (!drag && ![...cards].some(id => canConnect(from, id))) {
      toast.add({ title: t('network.topology.needTarget'), type: 'info' });
      return;
    }
    setDraggingWire(drag);
    setWire(from);
  }
  function connect(from: string, id: string, key?: string) {
    setWire(null);
    if (!canConnect(from, id)) {
      const why = graph.why(from, id);
      if (why) toast.add({ title: t(`network.topology.why.${why}`), type: 'warning' });
      return;
    }
    const line = key && byKey.get(key);
    if (line) return moveLineTo(line, id);
    const escaped = CSS.escape(id);
    const anchor = sheetRef.current!.querySelector(`[data-card-head="${escaped}"],[data-stub="${escaped}"]`)!;
    lineMenu(anchor, from, id);
  }

  const connectTerminal = (id: string) => {
    const sources = [...on].filter(unit => canConnect(unit, id));
    if (!sources.length) {
      toast.add({ title: t('network.topology.needSource'), type: 'info' });
      return;
    }
    const anchor = sheetRef.current!.querySelector(`[data-stub="${id}"]`)!;
    if (sources.length === 1) return lineMenu(anchor, sources[0]!, id);
    const label = t('network.topology.chooseSource');
    actions.menu(anchor, {
      entries: [{ head: label }, ...sources.map(unit => ({ label: nameOf(unit), value: unit }))],
      label,
      onPick: unit => lineMenu(anchor, unit, id),
    });
  };

  const openLine = (event: MouseEvent, key: string) => {
    if (toggle(event, key)) return;
    clear();
    onPick(pick?.kind === 'line' && pick.key === key ? null : { key, kind: 'line' });
  };
  const openCard = (event: MouseEvent, id: string) => {
    if (wire) return connect(wire, id);
    if (toggle(event, id)) return;
    clear();
    const line = terminals.get(id);
    if (line) return openLine(event, line.key);
    if (stubOf(id)) return connectTerminal(id);
    onPick(pick?.kind === 'node' && pick.id === id ? null : { id, kind: 'node' });
  };
  const libraryID = (value: string) => value === DIRECT || value === REJECT ? newTerminalID(value) : value;
  const addToSheet = (id: string, box?: Box) => {
    clear();
    if (on.has(id)) {
      onPick({ id, kind: 'node' });
      if (pick?.kind === 'node' && pick.id === id) camera.locate(id);
      return;
    }
    if (!box) camera.revealRef.current = id;
    else camera.navigate();
    draft.edit(current => place(current, { include: [id], positions: box ? new Map(positions).set(id, box) : kept }));
  };

  // Only an explicit drop on a compatible group changes membership.
  const groupAt = (event: globalThis.MouseEvent | TouchEvent, id: string) => {
    const pointer = 'changedTouches' in event ? event.changedTouches[0]! : event;
    const node = graph.place(id);
    if (!node || (node.kind !== 'fleet' && node.kind !== 'imported')) return null;
    const under = document.elementsFromPoint(pointer.clientX, pointer.clientY);
    for (const element of under) {
      if (element.hasAttribute('data-overlay')) return null;
      const target = element.getAttribute('data-card');
      if (!target || target === id) continue;
      const group = graph.group(target);
      return group && graph.accepts(group, node) ? target : null;
    }
    return null;
  };
  const drop = (event: globalThis.MouseEvent | TouchEvent, moved: Positions | null) => {
    setJoining(null);
    if (!moved) return false;
    const pointer = 'changedTouches' in event ? event.changedTouches[0]! : event;
    if (!dropTarget(pointer)) return false;
    const first = moved.keys().next().value!;
    const group = moved.size === 1 && groupAt(event, first);
    if (group) {
      clear();
      joinInto(first, group);
      return false;
    }
    if (!selectedCards.has(first) && (count || (pick && inspect !== first))) clear();
    const next = new Map(positions);
    for (const [id, point] of moved) next.set(id, point);
    camera.navigate();
    draft.edit(current => ({ ...current, kept: next }));
    return true;
  };
  const gestureRef = useRef<AbortController | null>(null);
  useEffect(() => () => gestureRef.current?.abort(), []);
  const cancelGesture = () => {
    gestureRef.current?.abort();
    gestureRef.current = null;
    eatClickRef.current = true;
    setPreview(null);
    setRanking(null);
    setWire(null);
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

  function dropTarget(pointer: { clientX: number; clientY: number }) {
    const target = document.elementFromPoint(pointer.clientX, pointer.clientY);
    if (!target || !boxRef.current?.contains(target) || target.closest('[data-overlay]')) return null;
    return target;
  }

  // Reordering is an explicit gesture between labels of the same source.
  // Their visual order can differ from priority after moving a card.
  const startOrder = (event: ReactPointerEvent) => {
    if (event.button || event.shiftKey || event.metaKey || event.ctrlKey || selecting || wire) return;
    const label = (event.target as Element).closest<HTMLElement>('[data-label]');
    if (!label) return;
    const line = byKey.get(label.dataset.label!);
    if (!line?.sets.length || graph.catalog.issues?.has(line.unit)) return;
    const siblings = lines.filter(other => other.unit === line.unit && other.sets.length);
    if (siblings.length < 2) return;
    const targets = siblings.map((other) => {
      const element = sheetRef.current!.querySelector(`[data-label="${CSS.escape(other.key)}"]`)!;
      return { other, box: element.getBoundingClientRect() };
    });
    const over = (pointer: PointerEvent) => targets.find(({ box }) =>
      pointer.clientX >= box.left && pointer.clientX <= box.right
      && pointer.clientY >= box.top - 6 && pointer.clientY <= box.bottom + 6)?.other;
    let moved = false;
    let target: Line | undefined;
    track(event, (move) => {
      if (!moved && Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY) < 4) return;
      const next = over(move);
      if (moved && target === next) return;
      moved = true;
      target = next;
      setRanking({ key: line.key, target: next?.key });
    }, (end) => {
      if (!moved) return;
      eatClickRef.current = true;
      setRanking(null);
      const to = over(end);
      if (to && dropTarget(end)) actions.reorder(line.unit, line.index, to.index);
    });
  };

  const startPlacement = (event: ReactPointerEvent<HTMLButtonElement>, value: string, onDrag: () => void) => {
    if (gestureRef.current) return;
    const id = libraryID(value);
    const x0 = event.clientX;
    const y0 = event.clientY;
    const dropBox = (move: PointerEvent) => {
      const { x, y } = camera.at(move);
      return { x: x - widthOf(id) / 2, y: y - heightOf(sheet, id) / 2 };
    };
    let moved = false;
    track(event, (move) => {
      if (!moved && Math.hypot(move.clientX - x0, move.clientY - y0) < 4) return;
      if (!moved) onDrag();
      moved = true;

      setPreview({ id, into: groupAt(move, id), scale: camera.scale(), x: move.clientX, y: move.clientY });
    }, (end) => {
      if (!moved) return;
      eatClickRef.current = true;
      setPreview(null);
      const under = dropTarget(end);
      if (!under) return;

      const into = groupAt(end, id);
      if (into) joinInto(id, into);
      else if (!under.closest('[data-card],[data-stub]')) addToSheet(id, dropBox(end));
      else toast.add({ title: t('network.topology.incompatibleGroup'), type: 'warning' });
    });
  };
  function tidy() {
    setAnchor(null);
    if (kept) {
      camera.revealRef.current = CLIENT;
      draft.edit(current => ({ ...current, kept: null }));
    } else {
      camera.fit();
    }
  }

  useImperativeHandle(controls, () => ({
    home: () => camera.fit(),
    tidy,
    zoomIn: () => camera.zoom(1.25),
    zoomOut: () => camera.zoom(0.8),
    place: value => addToSheet(libraryID(value)),
    startPlacement,
    createGroup: () => {
      clear();
      createGroup();
    },
  }));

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

      if (event.altKey || event.isComposing || cleanup || menu) return;
      const key = event.key.toLowerCase();
      if (mod && key === 'z') {
        if (event.shiftKey) draft.redo();
        else draft.undo();
      } else if (mod && key === 'y') {
        draft.redo();
      } else if (mod && key === 'a') {
        selectAll();
      } else if (mod) {
        return;
      } else if (event.key === 'Escape' && (wire || pick || route || count || selecting)) {
        clear();
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && (pick || count)) {
        removeSelected();
      } else if (event.key === '0') {
        camera.fit();
      } else if (event.key === '+' || event.key === '=') {
        camera.zoom(1.25);
      } else if (event.key === '-') {
        camera.zoom(0.8);
      } else if (key === 't') {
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
    const where = (head: HTMLElement) => positions.get(head.dataset.cardHead!) ?? { x: 0, y: 0 };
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

    camera.locate(id);
  };

  const connected = new Set(lines.flatMap(line => [line.unit, line.to]));
  const outgoing = new Set(lines.map(line => line.unit));
  const roving = pick?.kind === 'node' && on.has(pick.id) ? pick.id : on.values().next().value;
  const renderCard = (id: string, ghost = false) => {
    const end = stubOf(id)?.end;
    const canRemove = !ghost && !wire && !connected.has(id) && keep.has(id);
    const onRemove = canRemove ? () => remove(new Set([id]), new Set()) : undefined;
    const pressed = selectedCards.has(id) || (pick?.kind === 'node' && pick.id === id);
    const refused = !!wire && wire !== id && !canConnect(wire, id);
    const dim = !ghost && !!focus && !focus.places.has(id);
    if (end) {
      const line = terminals.get(id);
      const label = line ? `${nameOf(line.unit)}, ${lineText(line)}` : nameOf(id);
      return (
        <Stub
          dim={dim || refused}
          id={id}
          kind={end}
          label={label}
          line={line}
          onClick={event => openCard(event, id)}
          onRemove={onRemove}
          pressed={pressed || (pick?.kind === 'line' && pick.key === line?.key)}
        />
      );
    }
    const node = graph.place(id);
    if (!node) return null;
    const join = joining === id || preview?.into === id;
    return (
      <Card
        aim={join}
        collapsed={collapsed.has(id)}
        dim={dim}
        dragging={ghost}
        exit={!node.issue && graph.isExit(id) && node.group?.members.length !== 0 && !outgoing.has(id)}
        joinHint={join ? t('network.topology.joinGroup', { group: node.name }) : null}
        model={model}
        graph={graph}
        connecting={wire === id}
        onConnect={() => wire === id ? clear() : source(id)}
        onRemove={onRemove}
        onKeyDown={cardKeys}
        onToggle={() => {
          const next = new Set(collapsed);
          if (!next.delete(id)) next.add(id);
          setAnchor({ id, y: positions.get(id)!.y });
          setCollapsed(next);
        }}
        onOpen={event => openCard(event, id)}
        place={node}
        pressed={pressed}
        refused={refused}
        routes={!ghost && !node.issue && graph.routes(id)}
        tabIndex={id === roving ? 0 : -1}
      />
    );
  };

  const nodes = [...cards].map(id => placeNode(
    id, sheet, positions, renderCard(id), selectedCards.has(id) || (pick?.kind === 'node' && pick.id === id), inlets.get(id),
  ));
  const ordered = new Set([...outgoing].filter(unit =>
    graph.ruled(unit).length > 1 && !graph.catalog.issues?.has(unit)));
  const edges = lines.map((line) => {
    const pressed = selectedLines.has(line.key) || (pick?.kind === 'line' ? pick.key === line.key : !pick && !!lit?.lines.has(line.key));
    const lighted = focus?.lines.has(line.key) ?? false;
    return routeEdge({
      line, model, pressed, label: `${nameOf(line.unit)}, ${lineText(line)}`,
      course: courses.get(line.key)!,
      reorderable: line.sets.length > 0 && ordered.has(line.unit),
      rank: !!kept || !!ranking,
      drop: ranking?.target === line.key && ranking.key !== line.key,
      links: lineLinks.get(line.key) ?? [],
      conflict: dead.has(line.key),
      invalid: !!(graph.catalog.issues?.has(line.unit) || graph.catalog.issues?.has(line.target)
        || line.sets.some(id => graph.catalog.missingSets?.has(id))),
      dim: !!focus && !lighted, lit: lighted || pressed,
      onOpen: event => openLine(event, line.key),
    });
  });
  const groupKinds = new Set([...selectedCards].map(id => graph.place(id)?.kind));
  const canGroup = selectedCards.size > 1 && !selectedLines.size && groupKinds.size === 1
    && (groupKinds.has('fleet') || groupKinds.has('imported')) && ![...selectedCards].some(id => graph.catalog.issues?.has(id));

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

      <div
        aria-hidden
        className='pointer-events-none absolute inset-0 [background-image:radial-gradient(circle_at_1px_1px,color-mix(in_oklab,var(--color-map-line)_13%,transparent)_1px,transparent_1.5px)] [background-position:var(--grid-x,0px)_var(--grid-y,0px)] [background-size:var(--grid-size,24px)_var(--grid-size,24px)]'
      />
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
        className={cn('@container relative min-w-0 flex-1 select-none', preview && 'cursor-grabbing')}
        ref={boxRef}
        onPointerOver={(event) => {
          if (event.pointerType === 'touch' || wire || event.buttons || !sheetRef.current?.contains(event.target as Node)) return;
          const target = event.target as Element;
          setHover(target.closest<HTMLElement>('[data-line]')?.dataset.line ?? null);
          setHoverNode(target.closest<HTMLElement>('[data-card]')?.dataset.card ?? null);
        }}
        onPointerLeave={() => {
          setHover(null);
          setHoverNode(null);
        }}
      >
        <div
          aria-label={t('network.topology.cards')}
          className={cn('absolute inset-0', ranking && '[&_*]:cursor-grabbing!')}
          onPointerDownCapture={startOrder}
          ref={sheetRef}
          role='group'
        >
          <TopologyCanvas
            positions={positions}
            edges={edges}
            nodes={nodes}
            lightsRef={lightsRef}
            selecting={selecting}
            canConnect={canConnect}
            onMove={camera.update}
            onNavigate={() => {
              land(lightsRef.current);
              camera.navigate();
            }}
            onBackground={() => select(new Set())}
            onBox={select}
            onDrag={(event, ids) => {
              setHover(null);
              setHoverNode(null);
              setJoining(ids.length === 1 ? groupAt(event, ids[0]!) : null);
            }}
            onDrop={drop}
            onStart={from => source(from, true)}
            onConnect={connect}
            onEnd={() => {
              setDraggingWire(false);
              setWire(null);
            }}
          />
        </div>
        {!on.size && !preview && <RegionState className='pointer-events-none absolute inset-0' icon={Network} title={t('network.topology.start')} />}
        {!pick && !route && !wire && (
          <TopologyTools
            cards={selectedCards.size}
            count={count}
            canGroup={canGroup}
            selecting={selecting}
            onMode={() => setSelecting(!selecting)}
            onClean={clean}
            onAll={selectAll}
            onClear={clear}
            onDelete={removeSelected}
            onFit={() => {
              const targets = new Set(selectedCards);
              for (const key of selectedLines) {
                const line = byKey.get(key)!;
                targets.add(line.unit);
                targets.add(line.to);
              }
              camera.fit(targets);
            }}
            onGroup={() => createGroup([...selectedCards])}
            onArrange={action => draft.edit(current => ({
              ...current, kept: arrange(positions, sheet, selectedCards, action),
            }))}
          />
        )}
        {cleanup && (
          <CleanupDialog
            result={cleanup}
            onCancel={() => setConfirmClean(false)}
            onConfirm={() => applyCleanup(cleanup)}
          />
        )}
        {wire && !draggingWire && (
          <ViewBar className='absolute top-3 start-1/2 max-w-[calc(100%-7rem)] -translate-x-1/2 gap-1 rounded-xl ps-3 pe-1 text-compact' data-overlay>
            <span className='truncate' role='status'>{t('network.topology.chooseEnd', { name: nameOf(wire) })}</span>
            <IconAction label={t('common.cancel')} onClick={clear}><X aria-hidden /></IconAction>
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
  );
}

import type { KeyboardEvent, PointerEvent as ReactPointerEvent, Ref } from 'react';

import { cn } from '@shared/lib/utils';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { ruleSetIcon } from '@/constants/rule-set-icons';

import type { ViewControls } from './world-map';
import type { Positions } from './topology-layout';
import type { Focus, NetModel, Scene } from './network-model';

import { clamp } from './map-projection';
import { cityOf } from './network-model';
import { fly, loadWidth, mayLight, newLights } from './link-lights';
import { CARD_HEIGHT, CARD_WIDTH, edgePaths, layoutTopology, topologyGraph } from './topology-layout';

const STORAGE_KEY = 'sing-box-panel.network.topology';

const cardFace = cn(
  'grid h-14 w-46 cursor-pointer grid-rows-[20px_18px] content-center gap-0.5 rounded-[10px] border border-border bg-popover px-3 text-start whitespace-nowrap outline-none',
  'hover:border-[var(--color-border-strong)] focus-visible:border-[var(--ring)]',
);

function readSaved(): Positions {
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, [number, number]>;
    const kept = Object.entries(raw).filter(([, p]) => Array.isArray(p) && p.length === 2);
    return new Map(kept.map(([id, [x, y]]) => [id, { x, y }]));
  } catch {
    return new Map();
  }
}

function writeSaved(positions: Positions | null) {
  try {
    if (!positions) {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      const rounded = [...positions].map(([id, p]) => [id, [Math.round(p.x), Math.round(p.y)]]);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(rounded)));
    }
  } catch {
    // Positions stay for this visit when browser storage is unavailable.
  }
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The handle on the topology: the map's tools and tidying. */
export interface TopologyControls extends ViewControls {
  tidy: () => void;
}

/**
 * The network as cards: entries first, the nodes they send traffic out of
 * after them. Cards are put anywhere by dragging and stay there; tidying
 * arranges them again. Dragging the free space moves the view, the wheel
 * zooms it.
 */
export function TopologyView({ controls, focusID, model, onFocus, panelOpen, scene, tracing }: {
  controls: Ref<TopologyControls>;
  focusID: string | null;
  model: NetModel;
  onFocus: (focus: Focus | null) => void;
  panelOpen: boolean;
  scene: Scene | null;
  /** The scene is a trace, whose links take the trace's colour. */
  tracing: boolean;
}) {
  const { i18n, t } = useTranslation();
  const boxRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const lightsRef = useRef<HTMLDivElement>(null);
  const seenRef = useRef(new Map<string, string>());
  const [unfolded, setUnfolded] = useState(false);
  const graph = useMemo(() => topologyGraph(model, unfolded), [model, unfolded]);
  const [saved, setSaved] = useState<Positions>(readSaved);
  const [gliding, setGliding] = useState(false);
  const positions = useMemo(() => {
    const laid = layoutTopology(graph);
    const merged: Positions = new Map();
    for (const item of graph.items) merged.set(item.id, saved.get(item.id) ?? laid.get(item.id)!);
    return merged;
  }, [graph, saved]);
  const [moving, setMoving] = useState<{ id: string; x: number; y: number } | null>(null);
  const shown = useMemo(
    () => (moving ? new Map(positions).set(moving.id, { x: moving.x, y: moving.y }) : positions),
    [moving, positions],
  );
  const paths = useMemo(() => edgePaths(graph, shown), [graph, shown]);
  const cameraRef = useRef({ fitted: false, k: 1, x: 0, y: 0 });
  const dragRef = useRef<null | {
    id: string | null;
    x: number;
    y: number;
    from: { x: number; y: number };
    moved: boolean;
    on: boolean;
  }>(null);

  const apply = () => {
    const { k, x, y } = cameraRef.current;
    if (sheetRef.current) sheetRef.current.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) scale(${k})`;
    boxRef.current?.style.setProperty('--grid-x', `${x}px`);
    boxRef.current?.style.setProperty('--grid-y', `${y}px`);
    boxRef.current?.style.setProperty('--grid-size', `${24 * k}px`);
  };
  const glideRef = useRef(0);
  const moveTo = (to: { k: number; x: number; y: number }, soft: boolean) => {
    cancelAnimationFrame(glideRef.current);
    if (!soft || reducedMotion()) {
      Object.assign(cameraRef.current, to);
      apply();
      return;
    }
    const from = { ...cameraRef.current };
    const start = performance.now();
    const step = (now: number) => {
      const progress = 1 - (1 - clamp(0, (now - start) / 400, 1)) ** 3;
      cameraRef.current.k = from.k + (to.k - from.k) * progress;
      cameraRef.current.x = from.x + (to.x - from.x) * progress;
      cameraRef.current.y = from.y + (to.y - from.y) * progress;
      apply();
      if (progress < 1) glideRef.current = requestAnimationFrame(step);
    };
    glideRef.current = requestAnimationFrame(step);
  };
  const fit = (soft: boolean) => {
    const element = boxRef.current;
    const all = [...positions.values()];
    if (!element || all.length === 0) return;
    const width = element.clientWidth;
    const height = element.clientHeight;
    const wide = width >= 640;
    const right = wide && panelOpen ? 372 : 0;
    const bottom = wide ? 64 : panelOpen ? height * 0.5 : 64;
    const x0 = Math.min(...all.map(p => p.x));
    const x1 = Math.max(...all.map(p => p.x)) + CARD_WIDTH;
    const y0 = Math.min(...all.map(p => p.y));
    const y1 = Math.max(...all.map(p => p.y)) + CARD_HEIGHT;
    const roomWidth = width - right - (wide ? 72 : 24);
    const roomHeight = height - 24 - bottom;
    const k = clamp(wide ? 0.3 : 0.6, Math.min(roomWidth / (x1 - x0), roomHeight / (y1 - y0)), 1);
    const to = { k, x: (width - right) / 2 - ((x0 + x1) / 2) * k, y: 24 + roomHeight / 2 - ((y0 + y1) / 2) * k };
    if (!wide && (x1 - x0) * k > roomWidth) to.x = 12 - x0 * k;
    moveTo(to, soft);
  };
  const zoom = (factor: number, x?: number, y?: number) => {
    const element = boxRef.current;
    if (!element) return;
    const px = x ?? element.clientWidth / 2;
    const py = y ?? element.clientHeight / 2;
    const { k: from, x: cx, y: cy } = cameraRef.current;
    const k = clamp(0.2, from * factor, 2);
    moveTo({ k, x: px - ((px - cx) * k) / from, y: py - ((py - cy) * k) / from }, x === undefined);
  };

  useImperativeHandle(controls, () => ({
    home: () => fit(true),
    tidy: () => {
      writeSaved(null);
      setSaved(new Map());
      setGliding(true);
      window.setTimeout(setGliding, 420, false);
    },
    zoomIn: () => zoom(1.4),
    zoomOut: () => zoom(1 / 1.4),
  }));

  useLayoutEffect(() => {
    if (!cameraRef.current.fitted && positions.size > 0 && (boxRef.current?.clientWidth ?? 0) > 0) {
      cameraRef.current.fitted = true;
      fit(false);
    }
  });

  // Each reading with traffic sends its light along its line, in the sheet's own coordinates.
  useEffect(() => {
    const lights = newLights(model, seenRef.current, scene?.links ?? null);
    const layer = lightsRef.current;
    if (lights.length === 0 || dragRef.current || !mayLight(layer)) return;
    for (const light of lights) {
      const path = sheetRef.current?.querySelector<SVGPathElement>(`[data-edge="${CSS.escape(light.key)}"]`);
      if (!path || typeof path.getTotalLength !== 'function') continue;
      const length = path.getTotalLength();
      const count = Math.min(40, Math.max(6, Math.round(length / 14)));
      const points = Array.from({ length: count + 1 }, (_, index): [number, number] => {
        const point = path.getPointAtLength((length * index) / count);
        return [point.x, point.y];
      });
      fly(layer, points, light, scene !== null);
    }
  }, [model, scene]);

  // What comes into focus moves out from under the panel and the bars, no further than it takes.
  const revealRef = useRef('');
  useEffect(() => {
    const element = boxRef.current;
    const key = scene ? `${[...scene.places].join()}:${panelOpen}` : '';
    if (!element || !scene || revealRef.current === key) return;
    revealRef.current = key;
    const cards = [...scene.places].map(id => positions.get(id)).filter(each => each !== undefined);
    if (cards.length === 0) return;
    const { k, x, y } = cameraRef.current;
    const width = element.clientWidth;
    const height = element.clientHeight;
    const wide = width >= 640;
    const right = width - (panelOpen && wide ? 396 : 24);
    const bottom = height - (panelOpen && !wide ? height * 0.5 : 64);
    const left = Math.min(...cards.map(p => p.x * k + x));
    const top = Math.min(...cards.map(p => p.y * k + y));
    let dx = Math.min(0, right - Math.max(...cards.map(p => (p.x + CARD_WIDTH) * k + x)));
    let dy = Math.min(0, bottom - Math.max(...cards.map(p => (p.y + CARD_HEIGHT) * k + y)));
    if (left + dx < 24) dx = 24 - left;
    if (top + dy < 24) dy = 24 - top;
    if (dx || dy) moveTo({ k, x: x + dx, y: y + dy }, true);
  });

  useEffect(() => {
    const element = boxRef.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const bounds = element.getBoundingClientRect();
      const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.002));
      zoom(factor, event.clientX - bounds.left, event.clientY - bounds.top);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    const current = glideRef.current;
    return () => {
      element.removeEventListener('wheel', wheel);
      cancelAnimationFrame(current);
    };
  });

  // A press that does not move is a click, which the card or link takes itself; one that moves drags.
  const pointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as Element;
    const id = target.closest<HTMLElement>('[data-card]')?.dataset.card ?? null;
    const from = id ? positions.get(id)! : { x: cameraRef.current.x, y: cameraRef.current.y };
    cancelAnimationFrame(glideRef.current);
    dragRef.current = { from, id, moved: false, on: id !== null || target.closest('[data-edge]') !== null, x: event.clientX, y: event.clientY };
  };
  const pointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = dragRef.current;
    if (!current) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.moved && Math.hypot(dx, dy) < 4) return;
    if (!current.moved) event.currentTarget.setPointerCapture(event.pointerId);
    current.moved = true;
    event.currentTarget.style.cursor = 'grabbing';
    if (current.id) {
      const { k } = cameraRef.current;
      setMoving({ id: current.id, x: current.from.x + dx / k, y: current.from.y + dy / k });
    } else {
      cameraRef.current.x = current.from.x + dx;
      cameraRef.current.y = current.from.y + dy;
      apply();
    }
  };
  const pointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = dragRef.current;
    dragRef.current = null;
    event.currentTarget.style.cursor = '';
    if (!current) return;
    if (current.moved) {
      if (current.id && moving) {
        const next = new Map(positions).set(current.id, { x: moving.x, y: moving.y });
        writeSaved(next);
        setSaved(next);
      }
      setMoving(null);
      return;
    }
    if (!current.on) onFocus(null);
  };

  // The cards are one stop: the arrow keys move between them by where they stand.
  const cardKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const cards = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-card]')];
    const index = cards.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    const at = (card: HTMLElement) => shown.get(card.dataset.card!)!;
    const here = at(cards[index]!);
    let next: HTMLButtonElement | undefined;
    if (event.key === 'Home' || event.key === 'End') {
      const sorted = [...cards].sort((a, b) => at(a).x - at(b).x || at(a).y - at(b).y);
      next = event.key === 'Home' ? sorted[0] : sorted.at(-1);
    } else {
      const [dx, dy] = { ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1] }[event.key]!;
      let best = Number.POSITIVE_INFINITY;
      for (const card of cards) {
        const p = at(card);
        const ahead = (p.x - here.x) * dx + (p.y - here.y) * dy;
        if (card === cards[index] || ahead <= 0) continue;
        const aside = Math.abs((p.x - here.x) * dy) + Math.abs((p.y - here.y) * dx);
        if (ahead + aside * 2 < best) {
          best = ahead + aside * 2;
          next = card;
        }
      }
    }
    next?.focus();
  };
  const current = focusID && shown.has(focusID) ? focusID : graph.items[0]?.id;

  const language = i18n.language;
  return (
    <div
      className={cn(
        'absolute inset-0 cursor-grab touch-none overflow-hidden select-none',
        'bg-[var(--color-map-floor)] [background-image:radial-gradient(circle_at_1px_1px,color-mix(in_oklab,var(--color-map-line)_11%,transparent)_1px,transparent_1.5px)]',
        '[background-position:var(--grid-x,0)_var(--grid-y,0)] [background-size:var(--grid-size,24px)_var(--grid-size,24px)]',
      )}
      onPointerCancel={pointerUp}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      ref={boxRef}
    >
      <div aria-label={t('network.topology.cards')} className='absolute top-0 left-0 origin-top-left' onKeyDown={cardKeys} ref={sheetRef} role='group'>
        {/* Uncapped inline: the base styles cap an image at its zero-width parent's width, which stops it drawing. */}
        <svg aria-hidden='true' className='absolute top-0 left-0 overflow-visible' height='1' style={{ maxWidth: 'none' }} width='1'>
          {graph.edges.map((edge) => {
            const path = paths.get(edge.key);
            if (!path) return null;
            const link = model.links.find(each => each.key === edge.key);
            const on = scene?.links.has(edge.key) ?? false;
            // A line grows with its traffic, except where it shows a trace or a fault.
            let width = (on ? 1.75 : 1.25) + loadWidth(link?.rate);
            let stroke = on ? '[stroke:var(--color-map-label)]' : '[stroke:var(--color-map-line)]';
            if (on && tracing) [stroke, width] = ['[stroke:var(--color-highlight-magenta)]', 2];
            if (link?.broken) [stroke, width] = ['[stroke:var(--color-warning)] [stroke-dasharray:3_5]', 1.5];
            return (
              <g key={edge.key}>
                <path
                  className={cn('fill-none transition-[stroke,opacity] duration-150', stroke, !on && (scene ? 'opacity-[0.12]' : 'opacity-50'))}
                  d={path.d}
                  strokeWidth={width}
                />
                <path
                  className='pointer-events-auto cursor-pointer fill-none [stroke:transparent] [stroke-width:12]'
                  d={path.d}
                  data-edge={edge.key}
                  onClick={() => onFocus({ key: edge.key, kind: 'link' })}
                />
              </g>
            );
          })}
        </svg>
        <div aria-hidden='true' className='pointer-events-none absolute top-0 left-0' ref={lightsRef} />
        {graph.items.map((item) => {
          const p = shown.get(item.id)!;
          const dim = scene !== null && !scene.places.has(item.id);
          const style = { transform: `translate(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px)` };
          const motion = gliding ? 'transition-[transform,opacity] duration-400 ease-[cubic-bezier(.16,1,.3,1)]' : 'transition-opacity duration-150';
          if (item.members) {
            return (
              <div className={cn('absolute top-0 left-0', motion, dim && 'opacity-25')} key={item.id} style={style}>
                <button
                  aria-label={t('network.topology.unfold', { count: item.members.length })}
                  className={cardFace}
                  data-card={item.id}
                  onClick={() => setUnfolded(true)}
                  tabIndex={item.id === current ? 0 : -1}
                  type='button'
                >
                  <span className='flex min-w-0 items-center gap-2'>
                    <b className='truncate text-compact font-medium'>{t('network.topology.idle')}</b>
                    <span className='ms-auto flex items-center gap-1 text-xs text-muted-foreground tabular-nums'>
                      {item.members.length}
                      <ChevronDown aria-hidden='true' className='size-3.5' />
                    </span>
                  </span>
                  <span className='truncate text-xs text-muted-foreground'>{t('network.topology.idleDetail')}</span>
                </button>
              </div>
            );
          }
          const node = model.nodes.get(item.id)!;
          const me = item.id === focusID;
          const sets = node.exitSets.flatMap((each) => {
            const set = each === null ? undefined : model.sets.get(each);
            return set ? [set] : [];
          });
          let role = t('network.topology.unused');
          if (!node.online) role = t('network.legend.offline');
          else if (node.entry && node.exitSets.length === 0) role = t('network.role.entry');
          else if (node.exitSets.includes(null) && sets.length === 0) role = t('network.role.rest');
          return (
            <div
              className={cn('absolute top-0 left-0', motion, dim && 'opacity-25', moving?.id === item.id && 'z-[5]')}
              key={item.id}
              style={style}
            >
              <button
                aria-label={[node.name, cityOf(node.place, language), node.online ? '' : t('network.legend.offline')].filter(Boolean).join(', ')}
                aria-pressed={me}
                className={cn(cardFace, me && 'border-[var(--ring)]', moving?.id === item.id && 'border-[var(--color-border-strong)] shadow-[var(--shadow-popover)]')}
                data-card={item.id}
                onClick={() => onFocus(me ? null : { id: item.id, kind: 'node' })}
                tabIndex={item.id === current ? 0 : -1}
                type='button'
              >
                <span className='flex min-w-0 items-center gap-2'>
                  <span aria-hidden='true' className={cn('size-2 flex-none rounded-full', node.online ? 'bg-[var(--color-success)]' : 'bg-[var(--color-danger)]')} />
                  <b className='truncate text-compact font-medium'>{node.name}</b>
                  <span className='ms-auto truncate text-xs text-muted-foreground'>{cityOf(node.place, language)}</span>
                </span>
                <span className='flex min-w-0 items-center gap-1.5 ps-4 text-xs text-muted-foreground'>
                  {sets.length > 0
                    ? (
                        <>
                          {sets.slice(0, sets.length > 5 ? 4 : 5).map((set) => {
                            const icon = ruleSetIcon(set.icon);
                            return <icon.Icon aria-hidden='true' className='size-3.5 flex-none text-[var(--color-text-secondary)]' key={set.id} stroke={1.75} />;
                          })}
                          {sets.length > 5 ? <span className='tabular-nums'>{`+${sets.length - 4}`}</span> : null}
                          {node.entry ? <span className='ms-auto'>{t('network.role.entry')}</span> : null}
                        </>
                      )
                    : <span className='truncate'>{role}</span>}
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

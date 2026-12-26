import type { RefObject } from 'react';
import type { Viewport } from '@xyflow/react';

import { useReactFlow } from '@xyflow/react';
import { useEffectEvent, useLayoutEffect, useRef } from 'react';

import { getReducedMotionSnapshot } from '@/hooks/use-prefers-reduced-motion';

import type { Positions, Sheet } from './topology-layout';

import { CLIENT } from './routing-graph';
import { heightOf, isLabel, isLane, widthOf } from './topology-layout';

const panelSpace = 372;
const duration = () => getReducedMotionSnapshot() ? 0 : 360;

/**
 * The canvas is the area beside the floating library. Leave room for the
 * inspector on the right on desktop, and for its bottom sheet on phones.
 */
export function useTopologyCamera(
  floor: RefObject<HTMLDivElement | null>,
  zoomRef: RefObject<HTMLSpanElement | null>,
  sheet: Sheet,
  positions: Positions,
  inspect: string | null,
  manual: boolean,
) {
  const flow = useReactFlow();
  const homeRef = useRef(true);
  const backRef = useRef<Viewport | null>(null);
  const revealRef = useRef<string | null>(null);
  const readyRef = useRef(false);

  function update({ x, y, zoom }: Viewport) {
    if (zoomRef.current) zoomRef.current.textContent = `${Math.round(zoom * 100)}%`;
    const element = floor.current;
    if (!element) return;
    element.toggleAttribute('data-compact', zoom < 0.55);
    // Keep the rule names readable at fit-to-view sizes without filling the gap between cards.
    element.style.setProperty('--rule-scale', String(Math.min(1.2, Math.max(1, 0.85 / zoom))));
    const grid = element.parentElement!.style;
    grid.setProperty('--grid-x', `${element.offsetLeft + x}px`);
    grid.setProperty('--grid-y', `${y}px`);
    grid.setProperty('--grid-size', `${24 * zoom * (zoom < 0.5 ? 2 : 1)}px`);
  }

  function fit(ids?: ReadonlySet<string>, animate = true) {
    const element = floor.current;
    if (!element) return;
    const width = element.clientWidth;
    const height = element.clientHeight;
    const wide = width >= 640;
    const available = width - (wide && inspect ? panelSpace : 0);
    const top = wide ? 64 : 56;
    const bottom = inspect && !wide ? height * 0.54 : 68;
    const roomWidth = available - (wide ? 64 : 24);
    const roomHeight = height - top - bottom;
    const items = [...positions].filter(([id]) => !isLane(id) && !isLabel(id) && (!ids || ids.has(id)));
    if (!items.length || roomWidth <= 0 || roomHeight <= 0) {
      update(flow.getViewport());
      return;
    }
    const x0 = Math.min(...items.map(([, box]) => box.x));
    const x1 = Math.max(...items.map(([id, box]) => box.x + widthOf(id)));
    const y0 = Math.min(...items.map(([, box]) => box.y));
    const y1 = Math.max(...items.map(([id, box]) => box.y + heightOf(sheet, id)));
    const minimum = !wide && (inspect || (revealRef.current && revealRef.current !== CLIENT)) ? 0.7 : 0.1;
    const zoom = Math.max(minimum, Math.min(roomWidth / (x1 - x0), roomHeight / (y1 - y0), ids ? 1.4 : 1.1));
    let y = top + roomHeight / 2 - ((y0 + y1) / 2) * zoom;
    let x = available / 2 - ((x0 + x1) / 2) * zoom;
    const id = revealRef.current ?? inspect ?? CLIENT;
    const target = positions.get(id);
    if ((x1 - x0) * zoom > roomWidth + 1) {
      x = target && id !== CLIENT ? available / 2 - (target.x + widthOf(id) / 2) * zoom : 12 - x0 * zoom;
    }
    if (target && (y1 - y0) * zoom > roomHeight + 1) {
      y = top + roomHeight / 2 - (target.y + heightOf(sheet, id) / 2) * zoom;
    }
    homeRef.current = !ids;
    revealRef.current = null;
    void flow.setViewport({ x, y, zoom }, { duration: animate && readyRef.current ? duration() : 0 });
    readyRef.current = true;
  }

  function navigate() {
    homeRef.current = false;
    backRef.current = null;
  }

  function locate(id: string) {
    const box = positions.get(id);
    const element = floor.current;
    if (!box || !element) return;
    const { x, y, zoom } = flow.getViewport();
    const wide = element.clientWidth >= 640;
    const right = element.clientWidth - (wide && inspect ? panelSpace : 0) - 16;
    const bottom = element.clientHeight * (wide || !inspect ? 1 : 0.54) - 64;
    if (zoom < 0.55) {
      // In the overview, labels are hidden. Bring a located card up to a
      // readable size in the area not covered by the inspector.
      void flow.setViewport({
        x: (right + 16) / 2 - box.x - widthOf(id) / 2,
        y: (bottom + 60) / 2 - box.y - heightOf(sheet, id) / 2,
        zoom: 1,
      }, { duration: duration() });
      return;
    }
    const shift = (at: number, size: number, from: number, to: number) =>
      Math.max(from - at, Math.min(0, to - at - size));
    const dx = shift(box.x * zoom + x, widthOf(id) * zoom, 16, right);
    const dy = shift(box.y * zoom + y, heightOf(sheet, id) * zoom, 60, bottom);
    if (dx || dy) void flow.setViewport({ zoom, x: x + dx, y: y + dy }, { duration: duration() });
  }

  const resize = useEffectEvent((changedLayout: boolean) => {
    // The inspector moves between the side and the bottom. A viewport saved
    // for the old layout may put the entire drawing outside the new one.
    if (changedLayout) backRef.current = null;
    if ((homeRef.current || changedLayout) && !inspect) fit(undefined, false);
    else if (inspect) locate(inspect);
    else update(flow.getViewport());
  });
  useLayoutEffect(() => {
    if (!flow.viewportInitialized || !floor.current) return;
    let wide = floor.current.clientWidth >= 640;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry?.contentRect.width || !entry.contentRect.height) return;
      const next = entry.contentRect.width >= 640;
      resize(wide !== next);
      wide = next;
    });
    observer.observe(floor.current);
    return () => observer.disconnect();
  }, [floor, flow.viewportInitialized]);

  const refresh = useEffectEvent(() => {
    if (inspect) {
      if (!readyRef.current) {
        fit(undefined, false);
      } else {
        backRef.current ??= flow.getViewport();
        locate(inspect);
      }
    } else if (backRef.current) {
      void flow.setViewport(backRef.current, { duration: duration() });
      backRef.current = null;
    } else if (!readyRef.current || revealRef.current || (homeRef.current && !manual)) {
      fit();
    }
  });
  useLayoutEffect(() => {
    if (flow.viewportInitialized) refresh();
  }, [flow.viewportInitialized, inspect, positions]);

  return {
    update, fit, navigate, locate, revealRef,
    zoom: (factor: number) => {
      navigate();
      void flow.zoomTo(flow.getZoom() * factor, { duration: duration() });
    },
    at: (event: PointerEvent) => flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }),
    scale: flow.getZoom,
  };
}

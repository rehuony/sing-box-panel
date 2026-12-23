import type { KeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode, PointerEvent as ReactPointerEvent, Ref, RefObject } from 'react';

import { useTranslation } from 'react-i18next';
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';

import type { Mark } from './map-marks';
import type { Point } from './map-lines';
import type { Track } from './map-motion';
import type { NetModel } from './network-model';
import type { Drag, ListTopic, MapView } from './map-engine';

import { SITE } from './network-model';
import { createMapEngine } from './map-engine';
import { RECENT, throwOf } from './map-motion';
import { PlaceMark, SiteMark } from './place-mark';
import { fly, mayLight, newLights } from './link-lights';

/** The page's handle on the map: its view tools, and what keeps things in sight as others open over it. */
export interface MapControls {
  home: () => void;
  /** Gives the keyboard back to the mark Tab reaches. */
  focus: () => void;
  zoomIn: () => void;
  /** What lies over the map has changed its size. */
  refresh: () => void;
  zoomOut: () => void;
  /**
   * Brings what is chosen into sight, or goes back once nothing is. What
   * finds its place later moves the view only until the reader has.
   */
  look: (later?: boolean) => void;
}

/** Where pointers hold the map: one at its own place, two at the point between them, this far apart. */
function gripOf(pointers: Drag['pointers']): Pick<Drag, 'pinch' | 'x' | 'y'> {
  const [a = [0, 0], b] = [...pointers.values()];
  if (!b) return { pinch: undefined, x: a[0], y: a[1] };
  return { pinch: Math.hypot(a[0] - b[0], a[1] - b[1]), x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 };
}

/** How soon and how near a second click follows for the two to be one double click, a finger's too. */
const TWICE = { apart: 24, time: 400 };

/** Where on the map an event is. */
function pointIn(box: Element, { clientX, clientY }: { clientX: number; clientY: number }): [number, number] {
  const { left, top } = box.getBoundingClientRect();
  return [clientX - left, clientY - top];
}

/** A list or anything else that floats inside the map is no part of it. */
const floats = ({ target }: { target: EventTarget }) => (target as Element).closest('[data-float]') !== null;
const markAt = ({ target }: { target: EventTarget }) => (target as Element).closest<HTMLElement>('[data-place]');

/**
 * The network on a flat map of dots: users, nodes and the destination of a
 * trace as marks, those that would touch sharing one with their number, and
 * one line between two marks, however many links it carries. The engine moves
 * it all; marks and their names are buttons placed over its canvas. Dragging
 * moves the map, round the world without an end, and it goes on for a moment
 * when it is thrown; the wheel, pinching and a double click zoom it, and
 * pointing at a mark or a line opens what it holds.
 */
export function WorldMap({
  children, controls, focused, footRef, listRef, model, onClear, onLine, onMark, onPoint, onReach, panelRef, view,
}: {
  /** An open list, placed beside what it is about. */
  children: ReactNode;
  controls: Ref<MapControls>;
  /** The node or user in focus. */
  focused: string | null;
  /** The bars under the map, which hand the wheel on to it. */
  footRef: RefObject<HTMLElement | null>;
  listRef: RefObject<HTMLElement | null>;
  model: NetModel;
  onClear: () => void;
  onLine: (topic: ListTopic & { kind: 'line' }) => void;
  onMark: (mark: Mark, keyboard: boolean) => void;
  /** What the pointer is over, a mark or a line, or neither. */
  onPoint: (topic: ListTopic | null) => void;
  /** The keyboard is on a mark, or has left the marks and their list. */
  onReach: (place: string | null) => void;
  panelRef: RefObject<HTMLElement | null>;
  view: MapView;
}) {
  const { t } = useTranslation();
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lightsRef = useRef<HTMLDivElement>(null);
  const marksRef = useRef(new Map<string, HTMLElement>());
  const dragRef = useRef<Drag | null>(null);
  const seenRef = useRef(new Map<string, string>());
  /** A pan ends in a click too, on what it started on or slid under it; until the next press it opens nothing. */
  const eatRef = useRef(false);
  /** The mark the last press was on, null for none; a click without a press, as a key's, has its own. */
  const pressRef = useRef<string | null | undefined>(undefined);
  /** The last press stopped a map that went on after a throw. */
  const haltRef = useRef(false);
  /** The last click hit nothing, here and then. */
  const missRef = useRef<Track | null>(null);
  // What the engine reads as it draws, kept current without restarting the effects.
  const liveRef = useRef(view);
  liveRef.current = view;
  const [engine] = useState(() => createMapEngine(liveRef, {
    box: boxRef, canvas: canvasRef, foot: footRef, lights: lightsRef, list: listRef, marks: marksRef, panel: panelRef,
  }, dragRef));

  const register = useCallback((id: string, element: HTMLElement | null) => {
    if (element) marksRef.current.set(id, element);
    else marksRef.current.delete(id);
  }, []);

  useImperativeHandle(controls, () => ({
    focus: engine.focusStop,
    home: engine.goHome,
    look: engine.look,
    refresh: engine.refresh,
    zoomIn: () => engine.zoomBy(1.6),
    zoomOut: () => engine.zoomBy(1 / 1.6),
  }), [engine]);

  useEffect(() => {
    const element = boxRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) engine.resize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(element);
    const wheel = (event: WheelEvent) => {
      // A list that scrolls keeps the wheel; one that has nothing to scroll hands it on.
      const region = (event.target as Element).closest('[data-float]')?.querySelector('[data-slot="scroll-area-viewport"]');
      if (region && region.scrollHeight > region.clientHeight) return;
      event.preventDefault();
      // A sideways swipe drifts up and down a little; it is no zoom.
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      let step = event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.002);
      // A trackpad's pinch comes with ctrlKey, in hundredths of the logarithm of how far the fingers spread; the cap
      // keeps a mouse's notch with Ctrl held down near a plain one.
      if (event.ctrlKey && event.deltaMode === 0) step = Math.max(-25, Math.min(25, event.deltaY)) * 0.01;
      engine.wheelAt(Math.exp(-step), ...pointIn(element, event));
    };
    // Safari on a Mac tells that pinch in events of its own, and zooms the page unless they are taken.
    let spread = 1;
    const pinch = (event: Event) => {
      event.preventDefault();
      const { scale } = event as MouseEvent & { scale: number };
      // On a touch screen they come along with the fingers, which move the map themselves.
      if (event.type === 'gesturechange' && !dragRef.current) engine.wheelAt(scale / spread, ...pointIn(element, event as MouseEvent));
      spread = scale;
    };
    const canvas = canvasRef.current;
    canvas?.addEventListener('contextrestored', engine.restore);
    // The bars below have nothing of their own to scroll, so they hand it on to the map.
    const surfaces = [element, footRef.current].filter(each => each !== null);
    for (const each of surfaces) {
      each.addEventListener('wheel', wheel, { passive: false });
      each.addEventListener('gesturestart', pinch);
      each.addEventListener('gesturechange', pinch);
    }
    // A name measured before its font has loaded is measured again.
    let left = false;
    void document.fonts?.ready.then(() => {
      if (!left) engine.remeasure();
    });
    return () => {
      left = true;
      observer.disconnect();
      canvas?.removeEventListener('contextrestored', engine.restore);
      for (const each of surfaces) {
        each.removeEventListener('wheel', wheel);
        each.removeEventListener('gesturestart', pinch);
        each.removeEventListener('gesturechange', pinch);
      }
      engine.dispose();
    };
  }, [engine, footRef]);

  // Whatever React has drawn anew finds its place on the next frame; the first places known also frame the view.
  const { chosen, dark, lines, list, marks, names, panel, phone, places, scene, site } = view;
  useEffect(() => {
    engine.start();
    engine.refresh();
  }, [chosen, dark, engine, lines, list, marks, names, panel, phone, places, scene, site]);
  // Each reading with traffic sends its light along the line that carries it, one light to a line.
  useEffect(() => {
    // A link within a mark has no line, nor has one to a node without a place.
    const links = liveRef.current.lines.flatMap(line => line.links.map(link => link.key));
    const lined = new Set(scene ? links.filter(key => scene.links.has(key)) : links);
    const lights = newLights(model, seenRef.current, lined, scene !== null);
    const layer = lightsRef.current;
    if (lights.length === 0 || !mayLight(layer)) return;
    const lit = new Set<string>();
    for (const light of lights) {
      const line = liveRef.current.lines.find(each => each.links.some(link => link.key === light.key));
      if (!line || lit.has(line.id)) continue;
      lit.add(line.id);
      const link = line.links.find(each => each.key === light.key)!;
      const start = liveRef.current.marks.find(mark => mark.id === line.from);
      const forth = start?.spots.some(spot => spot.id === link.from) ?? true;
      for (const points of engine.routes(line.id)) {
        fly(layer, forth ? points : [...points].reverse(), light, scene !== null);
      }
    }
    engine.lit();
  }, [engine, model, scene]);

  // The map takes the pointers over once they move it, from a mark or its name as from anywhere else.
  const grab = (box: HTMLDivElement, drag: Drag) => {
    if (drag.moved) return;
    drag.moved = true;
    box.style.cursor = '';
    box.dataset.moving = '';
    for (const id of drag.pointers.keys()) box.setPointerCapture(id);
    engine.hover(null);
    view.onMove();
  };
  const letGo = (box: HTMLDivElement) => {
    dragRef.current = null;
    delete box.dataset.moving;
  };
  // A finger that joins or leaves starts the gesture over from where the rest of them are.
  const regrip = (drag: Drag) => {
    const grip = gripOf(drag.pointers);
    const pin = grip.pinch ? engine.grip(grip.x, grip.y, grip.pinch) : undefined;
    Object.assign(drag, grip, { pin, trail: [] });
  };

  // The mark under a pointer, by its name or by its rim: on a touch screen the room around one reaches over the next,
  // and what is nearer is meant.
  const markUnder = (event: ReactPointerEvent<HTMLDivElement>, point: Point) => {
    const found = markAt(event)?.dataset.place;
    if (found === undefined || (event.target as Element).closest('[data-name]')) return found;
    return engine.markNear(point) ?? found;
  };

  const pointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // A press with Ctrl opens a Mac browser's menu, which keeps the release to itself: it is no press of the map, and
    // neither is the click that other systems send after it.
    eatRef.current = event.ctrlKey;
    if (event.button !== 0 || event.ctrlKey || floats(event)) return;
    const box = event.currentTarget;
    const point = pointIn(box, event);
    if (dragRef.current) {
      dragRef.current.pointers.set(event.pointerId, point);
      regrip(dragRef.current);
      return;
    }
    haltRef.current = engine.halt();
    const pointers = new Map([[event.pointerId, point]]);
    dragRef.current = { moved: false, pointers, trail: [], ...gripOf(pointers) };
    pressRef.current = markUnder(event, point) ?? null;
    // What is pressed keeps the pointer until it moves the map, so a slip or a view still on its way loses no click.
    (markAt(event) ?? box).setPointerCapture(event.pointerId);
  };

  const pointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget;
    // A mouse or a pen that passes over is no part of a finger's gesture.
    if (dragRef.current && !dragRef.current.pointers.has(event.pointerId)) return;
    // A press the browser took over, as for its own menu, ends without saying so.
    if (dragRef.current && event.buttons === 0) letGo(box);
    const point = pointIn(box, event);
    const drag = dragRef.current;
    if (!drag) {
      // What slides by under the pointer as the map goes on was not pointed at.
      if (event.pointerType === 'touch' || engine.drifting || floats(event)) return;
      const place = markUnder(event, point);
      const found = place === undefined ? engine.lineAt(point) : null;
      box.style.cursor = found ? 'pointer' : '';
      engine.hover(found?.line.id ?? null);
      // The destination's name says all there is about it.
      if (place !== undefined) onPoint(place === SITE ? null : { kind: 'place', place });
      else onPoint(found && { kind: 'line', links: found.line.links.map(link => link.key), t: found.t });
      return;
    }
    drag.pointers.set(event.pointerId, point);
    const grip = gripOf(drag.pointers);
    if (!grip.pinch) {
      drag.trail = drag.trail.filter(({ at }) => event.timeStamp - at < RECENT);
      drag.trail.push({ at: event.timeStamp, x: grip.x, y: grip.y });
    }
    if (!drag.pinch && !drag.moved && Math.hypot(grip.x - drag.x, grip.y - drag.y) < 4) return;
    grab(box, drag);
    // What two fingers took hold of stays between them, and past a limit waits there for them to come back.
    if (drag.pin && grip.pinch) engine.pinch(drag.pin.ground, drag.pin.scale * grip.pinch, grip.x, grip.y);
    else engine.pan(grip.x - drag.x, grip.y - drag.y);
    Object.assign(drag, grip);
  };

  const pointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag?.pointers.delete(event.pointerId)) return;
    if (drag.pointers.size > 0) {
      regrip(drag);
      return;
    }
    letGo(event.currentTarget);
    if (!drag.moved) return;
    eatRef.current = true;
    const speed = event.type === 'pointerup' ? throwOf(drag.trail, event.timeStamp) : null;
    if (speed) engine.drift(speed);
    else engine.ask();
  };

  // A click opens the mark or the line it hits, or closes what is open; twice where neither is, it zooms in there.
  // Neither the click that ends a pan nor the second of a double click opens anything; a key's always counts.
  const click = (event: ReactMouseEvent<HTMLDivElement>) => {
    const pressed = event.detail > 0 ? pressRef.current : undefined;
    const missed = missRef.current;
    pressRef.current = undefined;
    missRef.current = null;
    if ((event.detail > 0 && eatRef.current) || floats(event)) return;
    // The press that stopped the map on its way did what it was for.
    const halted = event.detail > 0 && haltRef.current;
    const id = pressed === undefined ? markAt(event)?.dataset.place : pressed;
    const [x, y] = pointIn(event.currentTarget, event);
    const found = id ? null : engine.lineAt([x, y]);
    if (!id && !found) {
      const near = missed && Math.hypot(x - missed.x, y - missed.y) < TWICE.apart;
      if (near && event.timeStamp - missed.at < TWICE.time) {
        engine.wheelAt(2, x, y);
        return;
      }
      missRef.current = { at: event.timeStamp, x, y };
      if (event.detail < 2 && !halted) onClear();
      return;
    }
    if (event.detail > 1 || halted) return;
    if (found) {
      onLine({ kind: 'line', links: found.line.links.map(link => link.key), t: found.t });
      return;
    }
    // A mark that was taken in while it was pressed stands for the one that took it.
    const mark = marks.find(each => each.places.some(place => place.id === id));
    if (mark) onMark(mark, event.detail === 0);
  };

  // The marks are one stop: the arrow keys move along them from west to east, and round the world.
  const markKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    // Held down, Enter would close what it opened.
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    // With a modifier they are the browser's, as for going back.
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const { reached } = engine;
    const index = reached.indexOf((event.target as HTMLElement).dataset.place ?? '');
    if (index < 0) return;
    event.preventDefault();
    let next = (index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) + reached.length) % reached.length;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = reached.length - 1;
    marksRef.current.get(reached[next]!)?.focus({ preventScroll: true });
  };

  const lit = scene?.places ?? null;

  return (
    <div
      // Clipped, not hidden: a mark over the edge that takes the keyboard would scroll a hidden overflow into view.
      className='absolute inset-0 cursor-grab touch-none overflow-clip bg-[var(--color-map-floor)] select-none data-moving:cursor-grabbing'
      onClick={click}
      onPointerCancel={pointerUp}
      onPointerDown={pointerDown}
      onPointerLeave={() => {
        engine.hover(null);
        onPoint(null);
      }}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      ref={boxRef}
    >
      <canvas aria-hidden='true' className='absolute inset-0 size-full' ref={canvasRef} />
      <div aria-hidden='true' className='pointer-events-none absolute inset-0 overflow-hidden' ref={lightsRef} />
      <div
        aria-label={t('network.map.marks')}
        className='pointer-events-none absolute inset-0'
        onBlur={({ relatedTarget }) => {
          if (!engine.quiet && !(relatedTarget instanceof Element && relatedTarget.closest('[data-place], [data-float]'))) onReach(null);
        }}
        onFocus={({ target }) => {
          const { place } = target.dataset;
          if (place === undefined) return;
          engine.remember(place);
          if (engine.quiet || !target.matches(':focus-visible')) return;
          onReach(place);
          engine.show(place);
        }}
        onKeyDown={markKeys}
        role='group'
      >
        {places.map((place) => {
          const mark = marks.find(each => each.id === place.id);
          return (
            <PlaceMark
              chosen={place.id === chosen}
              focused={focused}
              key={place.id}
              listed={mark !== undefined && list?.mark === mark}
              lit={lit}
              mark={mark}
              place={place}
              register={register}
            />
          );
        })}
        {site && <SiteMark mark={site} register={register} />}
      </div>
      {children}
    </div>
  );
}

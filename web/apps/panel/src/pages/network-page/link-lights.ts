import { getReducedMotionSnapshot } from '@/hooks/use-prefers-reduced-motion';

import type { Point } from './map-lines';
import type { NetModel } from './network-model';

import { lengthsOf } from './map-lines';

/** One reading's light on a link: toward the exit for upload, back for download. */
export interface Light {
  key: string;
  upload: boolean;
  download: boolean;
}

/** A light's run, its tail and how often lights may start. */
const RUN = 600;
const TAIL = 30;
const BIG_TAIL = 44;
const REST = 1300;

/**
 * The links that brought a new reading with traffic since seen was last
 * updated, of those that have a line to light: up to four in a focus, else
 * the two busiest. A link reads once per reading, so nothing lights without
 * data.
 */
export function newLights(
  model: NetModel, seen: Map<string, string>, lined: ReadonlySet<string>, focus: boolean,
): Light[] {
  const fresh: { light: Light; load: number }[] = [];
  for (const link of model.links) {
    const rate = link.rate;
    if (!rate || seen.get(link.key) === rate.at) continue;
    seen.set(link.key, rate.at);
    if (link.broken || !lined.has(link.key) || rate.upload + rate.download <= 0) continue;
    const light = { download: rate.download > 0, key: link.key, upload: rate.upload > 0 };
    fresh.push({ light, load: rate.upload + rate.download });
  }
  fresh.sort((a, b) => b.load - a.load);
  return fresh.slice(0, focus ? 4 : 2).map(each => each.light);
}

/** The width a line of the topology takes for its traffic, added to its resting width. */
export function loadWidth(rate: { upload: number; download: number } | undefined): number {
  if (!rate) return 0;
  const megabits = ((rate.upload + rate.download) * 8) / 1e6;
  return Math.min(1.2, Math.sqrt(megabits) * 0.25);
}

/** Lights in flight on a layer, and when the last ones started. */
const flying = new WeakMap<HTMLElement, { at: number; lights: Set<Element> }>();

/** Whether lights may start now: the page shows, motion is allowed and the last ones have rested. */
export function mayLight(layer: HTMLElement | null): layer is HTMLElement {
  if (!layer || document.hidden || getReducedMotionSnapshot()) return false;
  if (typeof layer.animate !== 'function') return false;
  return performance.now() - (flying.get(layer)?.at ?? -REST) >= REST;
}

/** Removes the lights in flight, for a view that moved under them. */
export function land(layer: HTMLElement | null) {
  const state = layer ? flying.get(layer) : undefined;
  if (!state) return;
  for (const light of state.lights) light.remove();
  state.lights.clear();
}

/**
 * Sends one light along points, in the layer's coordinates: magenta toward
 * the exit, then cyan back, each once and moved by the compositor.
 */
export function fly(layer: HTMLElement, points: readonly Point[], light: Light, big: boolean, loop = false) {
  const state = flying.get(layer) ?? { at: 0, lights: new Set<Element>() };
  flying.set(layer, state);
  state.at = performance.now();
  const middle = Math.floor(points.length / 2);
  if (light.upload) run(layer, state.lights, loop ? points.slice(0, middle + 1) : points, 'upload', 0, big);
  if (light.download) {
    const back = loop ? points.slice(middle) : [...points].reverse();
    run(layer, state.lights, back, 'download', light.upload ? RUN : 0, big);
  }
}

function run(layer: HTMLElement, lights: Set<Element>, points: readonly Point[], direction: 'download' | 'upload', delay: number, big: boolean) {
  const along = lengthsOf(points);
  const length = along.at(-1)!;
  if (length < 4) return;
  const tail = big ? BIG_TAIL : TAIL;
  let angle = 0;
  const frames = points.map(([x, y], index) => {
    const next = points[Math.min(index + 1, points.length - 1)]!;
    const before = points[Math.max(index - 1, 0)]!;
    if (next !== before) angle = Math.atan2(next[1] - before[1], next[0] - before[0]);
    const at = along[index]! / length;
    // The tail shortens near the start, so it never reaches back past the line's end.
    const reach = Math.max(4, Math.min(tail, along[index]!)) / tail;
    return {
      offset: at,
      opacity: at < 0.04 || at > 0.97 ? 0 : 1,
      transform: `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) rotate(${angle.toFixed(3)}rad) scaleX(${reach.toFixed(3)})`,
    };
  });
  const element = document.createElement('i');
  const color = direction === 'upload' ? 'var(--color-highlight-magenta)' : 'var(--color-highlight-cyan)';
  const height = big ? 3 : 2;
  Object.assign(element.style, {
    background: `linear-gradient(90deg, transparent, ${color})`,
    borderRadius: `${height / 2}px`,
    height: `${height}px`,
    left: `${-tail}px`,
    pointerEvents: 'none',
    position: 'absolute',
    top: `${-height / 2}px`,
    transformOrigin: '100% 50%',
    width: `${tail}px`,
    willChange: 'transform, opacity',
  });
  layer.append(element);
  lights.add(element);
  const done = () => {
    element.remove();
    lights.delete(element);
  };
  element.animate(frames, { delay, duration: RUN, easing: 'linear', fill: 'both' }).onfinish = done;
  // A page that draws no frames never finishes the run, so the light leaves when it would have.
  setTimeout(done, delay + RUN + 200);
}

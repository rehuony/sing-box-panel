import { clamp } from './map-projection';

/** A cubic Bézier timing curve, as CSS draws one. */
function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const x = (t: number) => ((ax * t + bx) * t + cx) * t;
  const slope = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (progress: number) => {
    if (progress <= 0 || progress >= 1) return clamp(0, progress, 1);
    let t = progress;
    for (let round = 0; round < 8; round++) {
      const error = x(t) - progress;
      const tilt = slope(t);
      if (Math.abs(error) < 1e-6 || Math.abs(tilt) < 1e-6) break;
      t = clamp(0, t - error / tilt, 1);
    }
    return ((ay * t + by) * t + cy) * t;
  };
}

/** The tokens' curves: the view travels as a symmetric transition, and what changes in place takes the quick one. */
export const travel = cubicBezier(0.65, 0, 0.35, 1);
export const easeOut = cubicBezier(0.16, 1, 0.3, 1);
/** `--dur-short`, the time that takes. */
export const SHORT = 220;
/** How much a view zooms out on the way between two: van Wijk and Nuij's ρ. */
const RHO = Math.SQRT2;

/**
 * The smooth path between two views, each its middle on the sheet and the
 * width it shows: it zooms out on the way as far as the distance asks, so
 * the eye never loses the ground (van Wijk and Nuij, 2003). Its length is
 * in widths shown, for timing.
 */
export function zoomPath(from: readonly [number, number, number], to: readonly [number, number, number]) {
  const [x0, y0, w0] = from;
  const [x1, y1, w1] = to;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const d2 = dx * dx + dy * dy;
  if (d2 < 1e-12) {
    const length = Math.log(w1 / w0) / RHO;
    const at = (t: number) => [x0 + t * dx, y0 + t * dy, w0 * Math.exp(RHO * t * length)] as const;
    return { at, length: Math.abs(length) };
  }
  const d1 = Math.sqrt(d2);
  const b0 = (w1 * w1 - w0 * w0 + RHO ** 4 * d2) / (2 * w0 * RHO ** 2 * d1);
  const b1 = (w1 * w1 - w0 * w0 - RHO ** 4 * d2) / (2 * w1 * RHO ** 2 * d1);
  const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0);
  const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
  const length = (r1 - r0) / RHO;
  return {
    at: (t: number) => {
      const u = (w0 / (RHO ** 2 * d1)) * (Math.cosh(r0) * Math.tanh(RHO * t * length + r0) - Math.sinh(r0));
      return [x0 + u * dx, y0 + u * dy, (w0 * Math.cosh(r0)) / Math.cosh(RHO * t * length + r0)] as const;
    },
    length,
  };
}

/** Where a pointer was, and when. */
export interface Track {
  x: number;
  y: number;
  at: number;
}

/** How far back a throw looks for its speed, and how long the hand may rest before it lets go, in milliseconds. */
export const RECENT = 100;
const STILL = 50;
/** The slowest that is a throw and the fastest that one goes on, in pixels a millisecond. */
const SLOWEST = 0.3;
const FASTEST = 6;
/** How long a map goes on once it is thrown: as far as it would have gone at its first speed in this time. */
export const THROW = 160;
/** One that goes on slower than this looks at rest. */
export const CALM = 0.05;

/** The speed the map goes on at as the hand lets go of it, or none where that had come to rest or hardly moved. */
export function throwOf(trail: readonly Track[], now: number): readonly [number, number] | null {
  const [first, last] = [trail[0], trail.at(-1)];
  if (!first || !last || now - last.at > STILL || last.at - first.at < STILL / 2) return null;
  const time = last.at - first.at;
  const [x, y] = [(last.x - first.x) / time, (last.y - first.y) / time];
  const speed = Math.hypot(x, y);
  if (speed < SLOWEST) return null;
  const share = Math.min(1, FASTEST / speed);
  return [x * share, y * share];
}

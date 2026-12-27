import type { Camera, Grid, Sheet } from './map-projection';

import { clamp, landCell, miller, NORTH, TAU } from './map-projection';

type Color = readonly [number, number, number];

/** The colours the canvas draws in, read from the tokens. */
export interface Ink {
  bad: Color;
  lit: Color;
  land: Color;
  line: Color;
  floor: Color;
  label: Color;
  dark: boolean;
  upload: Color;
  download: Color;
}

/** A light on the ground around a mark, this strong. */
export interface Lamp {
  r: number;
  v: number;
  x: number;
  y: number;
}

export const inked = (color: Color, alpha = 1) => `rgba(${color.map(Math.round).join()},${alpha})`;
function mixed(from: Color, to: Color, share: number): Color {
  return [
    from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share, from[2] + (to[2] - from[2]) * share,
  ];
}

export function readInk(dark: boolean): Ink {
  const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const style = getComputedStyle(document.documentElement);
  // The canvas turns whatever a token is written in into its red, green and blue.
  const token = (name: string): Color => {
    if (!probe) return [0, 0, 0];
    probe.fillStyle = style.getPropertyValue(name).trim();
    probe.fillRect(0, 0, 1, 1);
    const [red = 0, green = 0, blue = 0] = probe.getImageData(0, 0, 1, 1).data;
    return [red, green, blue];
  };
  return {
    bad: token('--color-map-broken'), dark, floor: token('--color-map-floor'), label: token('--color-map-label'),
    land: token('--color-map-land'), line: token('--color-map-line'), lit: token('--color-map-lit'),
    download: token('--color-highlight-cyan'), upload: token('--color-highlight-magenta'),
  };
}

/** The brightnesses a dot of land comes in, from land no mark is near to the ground under one. */
const LEVELS = 12;
function dotInk(ink: Ink, level: number) {
  const [low, high] = ink.dark ? [0.34, 0.94] : [0.4, 1];
  const color = ink.dark ? ink.land : mixed(ink.land, ink.line, (level / LEVELS) * 0.35);
  return inked(color, low + ((high - low) * level) / LEVELS);
}

const sprites = new Map<string, HTMLCanvasElement>();
const strips = new Map<string, HTMLCanvasElement>();
const cellOf = (radius: number, dpr: number) => Math.ceil((radius * 2 + 2) * dpr);

/** One dot at each brightness, drawn once for a size and kept. */
function sprite(radius: number, ink: Ink, dpr: number) {
  const key = `${radius}:${dpr}:${ink.land}:${ink.line}`;
  let canvas = sprites.get(key);
  if (!canvas) {
    if (sprites.size > 12) sprites.clear();
    const cell = cellOf(radius, dpr);
    canvas = document.createElement('canvas');
    canvas.width = cell * (LEVELS + 1);
    canvas.height = cell;
    const painter = canvas.getContext('2d')!;
    for (let level = 0; level <= LEVELS; level++) {
      painter.fillStyle = dotInk(ink, level);
      painter.beginPath();
      painter.arc(cell * (level + 0.5), cell / 2, radius * dpr, 0, TAU);
      painter.fill();
    }
    sprites.set(key, canvas);
  }
  return canvas;
}

/** Where a grid's column stands from its first, and a row from the top one, in whole canvas pixels this far apart. */
const columnAt = (column: number, pitch: number) => Math.round((column + 0.5) * pitch);
const rowAt = (row: number, pitch: number) => Math.round(row * pitch);

/** How many columns a strip's ends are rounded out to, so that a pan finds it made more often than not. */
const BLOCK = 64;

/** A row of the faintest dots for these columns and a few more, so a stretch of land is one copy. */
function strip(radius: number, pitch: number, [left, right]: readonly [number, number], ink: Ink, dpr: number) {
  const first = Math.floor(left / BLOCK) * BLOCK;
  const last = Math.ceil((right + 1) / BLOCK) * BLOCK - 1;
  const start = columnAt(first, pitch);
  const key = `${radius}:${pitch}:${first}:${last}:${dpr}:${ink.land}:${ink.line}`;
  let canvas = strips.get(key);
  if (!canvas) {
    if (strips.size > 12) strips.clear();
    const cell = cellOf(radius, dpr);
    canvas = document.createElement('canvas');
    canvas.width = columnAt(last, pitch) - start + cell;
    canvas.height = cell;
    const painter = canvas.getContext('2d')!;
    painter.fillStyle = dotInk(ink, 0);
    painter.beginPath();
    for (let column = first; column <= last; column++) {
      const x = columnAt(column, pitch) - start + cell / 2;
      painter.moveTo(x + radius * dpr, cell / 2);
      painter.arc(x, cell / 2, radius * dpr, 0, TAU);
    }
    painter.fill();
    strips.set(key, canvas);
  }
  return { row: canvas, start };
}

/** A light's strength from its middle out, on a dark floor; a light one shows it in the dots alone. */
const GLOW: readonly (readonly [number, number])[] = [[0, 1], [0.3, 0.5], [0.65, 0.13], [1, 0]];
const GLOW_STRENGTH = 0.16;

/** The land ends at 78 degrees north, short of its own shores: it fades out from 71 on instead of stopping dead. */
const FADE = NORTH - miller(71);

/** What a window shows of the land: from where, on which grids, each how strong, and under which lights. */
export interface Ground {
  ink: Ink;
  sheet: Sheet;
  camera: Camera;
  lamps: readonly Lamp[];
  grids: readonly (readonly [Grid, number])[];
}

/** Where on the canvas the land begins, in its pixels: at 180 degrees west, and at its top. */
type Corner = readonly [number, number];
/** A part of the canvas: its left and top, its width and height. */
type Part = readonly [number, number, number, number];

/**
 * Draws the floor and the land on it for one part of the canvas, as often
 * round the world as that shows. Land near a mark is brighter, neighbours
 * sharing their light instead of adding it up. A stretch of land no light
 * reaches is copied from a strip, so only the dots around marks are drawn one
 * by one. Every dot stands a whole number of pixels from the others.
 */
function drawPart(context: CanvasRenderingContext2D, [x, y, w, h]: Part, [west, north]: Corner, ground: Ground) {
  const { camera: { k }, grids, ink, sheet: { dpr } } = ground;
  const round = TAU * k * dpr;
  context.save();
  context.beginPath();
  context.rect(x, y, w, h);
  context.clip();
  context.fillStyle = inked(ink.floor);
  context.fillRect(x, y, w, h);
  // The light of a mark past one edge shows there while the mark waits at the other.
  const lights = ground.lamps.flatMap((lamp) => {
    const [across, down, r] = [lamp.x * dpr, lamp.y * dpr, lamp.r * dpr];
    return [across - round, across, across + round]
      .filter(each => each > x - r && each < x + w + r && down > y - r && down < y + h + r)
      .map(each => ({ r, v: lamp.v, x: each, y: down }));
  });
  if (ink.dark) {
    context.globalCompositeOperation = 'lighten';
    for (const light of lights) {
      const glow = context.createRadialGradient(light.x, light.y, 0, light.x, light.y, light.r);
      for (const [at, share] of GLOW) {
        glow.addColorStop(at, inked(mixed(ink.floor, ink.lit, GLOW_STRENGTH * light.v * share)));
      }
      context.fillStyle = glow;
      context.fillRect(light.x - light.r, light.y - light.r, 2 * light.r, 2 * light.r);
    }
    context.globalCompositeOperation = 'source-over';
  }
  for (const [grid, alpha] of grids) {
    const pitch = grid.step * k * dpr;
    const radius = Math.round(clamp(0.7, (pitch / dpr) * 0.16, 1.4) * 20) / 20;
    const cell = cellOf(radius, dpr);
    const half = Math.floor(cell / 2);
    const dots = sprite(radius, ink, dpr);
    // A dot over the part's edge counts, or half of it would be missing.
    const top = Math.max(0, Math.floor((y - cell - north) / pitch));
    const bottom = Math.min(grid.rows - 1, Math.ceil((y + h + cell - north) / pitch));
    for (let lap = Math.floor((x - cell - west) / round); west + lap * round < x + w + cell; lap++) {
      const from = west + Math.round(lap * round);
      const left = Math.max(0, Math.floor((x - cell - from) / pitch - 1));
      const right = Math.min(grid.columns - 1, Math.ceil((x + w + cell - from) / pitch));
      if (left > right) continue;
      const { row, start } = strip(radius, pitch, [left, right], ink, dpr);
      for (let line = top; line <= bottom; line++) {
        const down = north + rowAt(line, pitch);
        const near = lights.filter(light => Math.abs(light.y - down) < light.r);
        context.globalAlpha = alpha * Math.min(1, ((line + 0.5) * grid.step) / FADE);
        // The first column of a stretch of land that no light reaches, until that ends.
        let plain = -1;
        const copy = (end: number) => {
          const [begin, width] = [columnAt(plain, pitch), columnAt(end, pitch) - columnAt(plain, pitch) + cell];
          context.drawImage(row, begin - start, 0, width, cell, from + begin - half, down - half, width, cell);
          plain = -1;
        };
        for (let column = left; column <= right; column++) {
          let level = -1;
          if (landCell(grid, line, column)) {
            const across = from + columnAt(column, pitch);
            let bright = 0;
            for (const light of near) {
              const [dx, dy] = [light.x - across, light.y - down];
              const far = Math.sqrt(dx * dx + dy * dy) / light.r;
              if (far < 1) bright = Math.max(bright, light.v * (1 - far) ** 1.2);
            }
            level = Math.round(bright * LEVELS);
            if (level > 0) context.drawImage(dots, cell * level, 0, cell, cell, across - half, down - half, cell, cell);
          }
          if (level === 0 && plain < 0) plain = column;
          else if (level !== 0 && plain >= 0) copy(column - 1);
        }
        if (plain >= 0) copy(right);
      }
    }
  }
  context.restore();
}

/**
 * Draws the land under all else on a canvas. A zoom draws it anew each time.
 * As long as the scale stays it keeps what it drew and moves that along with
 * the view, so a pan only draws what comes in at the edges.
 */
export function createLand() {
  // Dots drawn before may be gone, as after the graphics process went down.
  sprites.clear();
  strips.clear();
  let painter: CanvasRenderingContext2D | null = null;
  /** What it was drawn for, and where it lies on its canvas. */
  let kept: { at: Corner; ink: Ink; look: string } | null = null;
  return (context: CanvasRenderingContext2D, ground: Ground, zooming: boolean) => {
    const { camera, grids, ink, lamps, sheet: { dpr, h, w } } = ground;
    const { height, width } = context.canvas;
    const [west, north] = [
      Math.round((w / 2 - (Math.PI + camera.x) * camera.k) * dpr),
      Math.round((h / 2 - (NORTH - camera.y) * camera.k) * dpr),
    ];
    context.setTransform(1, 0, 0, 1, 0, 0);
    if (zooming) {
      kept = null;
      drawPart(context, [0, 0, width, height], [west, north], ground);
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      return;
    }
    // Where the lights are on the land tells more than where they are in the window, which each pan changes.
    const round = TAU * camera.k * dpr;
    const look = [
      camera.k, width, height, dpr, ...grids.map(([grid, alpha]) => `${grid.columns}*${alpha}`),
      ...lamps.map(({ v, x, y }) => {
        const along = (((x * dpr - west) % round) + round) % round;
        return `${along.toFixed(0)}/${(y * dpr - north).toFixed(0)}*${v}`;
      }),
    ].join();
    painter ??= document.createElement('canvas').getContext('2d')!;
    const { canvas } = painter;
    const [dx, dy] = kept ? [west - kept.at[0], north - kept.at[1]] : [0, 0];
    if (kept?.look === look && kept.ink === ink && Math.abs(dx) < width && Math.abs(dy) < height) {
      if (dx || dy) painter.drawImage(canvas, dx, dy);
      const beside = dx > 0 ? 0 : width + dx;
      if (dx) drawPart(painter, [beside, 0, Math.abs(dx), height], [west, north], ground);
      if (dy) drawPart(painter, [0, dy > 0 ? 0 : height + dy, width, Math.abs(dy)], [west, north], ground);
      kept.at = [west, north];
    } else {
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { height, width });
      drawPart(painter, [0, 0, width, height], [west, north], ground);
      kept = { at: [west, north], ink, look };
    }
    context.drawImage(canvas, 0, 0);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
}

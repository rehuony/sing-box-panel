import { landAt } from './land-mask';

export const TAU = 2 * Math.PI;
export const RAD = Math.PI / 180;

export const clamp = (low: number, value: number, high: number) => Math.min(high, Math.max(low, value));

/** An angle brought into -π to π. */
export const turn = (angle: number) => ((((angle + Math.PI) % TAU) + TAU) % TAU) - Math.PI;

/** Miller's projection: the north takes less room than in Mercator, so the whole world suits a wide window. */
export const miller = (latitude: number) => 1.25 * Math.log(Math.tan(Math.PI / 4 + 0.4 * latitude * RAD));
const latitudeAt = (y: number) => (2.5 * (Math.atan(Math.exp(0.8 * y)) - Math.PI / 4)) / RAD;

export const NORTH = miller(78);
export const SOUTH = miller(-56);
/** At this scale a quarter degree of longitude spans 52px, enough for two large markers. */
export const MAX_SCALE = 12000;

/**
 * Where the window looks on a sheet that goes on from east to west without
 * an end: x is its middle, in radians east of Greenwich however often round,
 * y how far up the sheet that is, and k pixels per radian.
 */
export interface Camera {
  k: number;
  x: number;
  y: number;
}

/** The window, and how many canvas pixels there are to one of its own. */
export interface Sheet {
  h: number;
  w: number;
  dpr: number;
}

/** How far east of a meridian, in radians, a longitude in degrees is, the shorter way round. */
export const eastOf = (longitude: number, meridian: number) => turn(longitude * RAD - meridian);

/** A view moved by less than a pixel onto whole ones of the canvas, so that no dot of it shimmers in a pan. */
export function snapped({ k, x, y }: Camera, { dpr, h, w }: Sheet): Camera {
  const [left, top] = [(w / 2 - (Math.PI + x) * k) * dpr, (h / 2 - (NORTH - y) * k) * dpr];
  return { k, x: x + (left - Math.round(left)) / dpr / k, y: y - (top - Math.round(top)) / dpr / k };
}

/** Points of an even grid around the world that are land, worked out when first seen. */
export interface Grid {
  rows: number;
  step: number;
  columns: number;
  tiles: Uint8Array[];
}

const grids = new Map<number, Grid>();
/** The grid densities the map steps through as it zooms. */
const DENSITIES = [
  75, 95, 120, 150, 190, 240, 300, 375, 470, 590, 740, 925, 1150, 1440,
  1800, 2250, 2800, 3500, 4300, 5300, 6500, 8000, 9800, 12000,
];
// At city scales a full grid would allocate tens of millions of cells. Cache only visited tiles.
const TILE = 64;
/** How far apart, in pixels, a grid's dots may stand before the next finer grid takes over. */
const PITCH = 6.8;

function gridOf(columns: number): Grid {
  let grid = grids.get(columns);
  if (!grid) {
    const step = TAU / columns;
    const rows = Math.floor((NORTH - SOUTH) / step) + 1;
    grid = { columns, rows, step, tiles: [] };
    grids.set(columns, grid);
  }
  return grid;
}

/**
 * The grid whose dots stand about seven pixels apart at this zoom, and the
 * next finer one with how far it has faded in: it takes over across the last
 * third of the coarser grid's range of zoom, so zooming never swaps one field
 * of dots for another at once.
 */
export function gridsFor(k: number): { fade: number; grid: Grid; next: Grid | null } {
  const found = DENSITIES.findIndex(each => (k * TAU) / each < PITCH);
  const index = found < 0 ? DENSITIES.length - 1 : found;
  const finer = DENSITIES[index + 1];
  const pitch = (k * TAU) / DENSITIES[index]!;
  const from = finer === undefined ? PITCH : PITCH / (finer / DENSITIES[index]!) ** 0.35;
  const fade = finer === undefined ? 0 : clamp(0, Math.log(pitch / from) / Math.log(PITCH / from), 1);
  const next = finer !== undefined && fade > 0 ? gridOf(finer) : null;
  return { fade, grid: gridOf(DENSITIES[index]!), next };
}

/** Whether a grid point is land. */
export function landCell(grid: Grid, row: number, column: number): boolean {
  const tile = Math.floor(row / TILE) * Math.ceil(grid.columns / TILE) + Math.floor(column / TILE);
  const cells = grid.tiles[tile] ??= new Uint8Array(TILE * TILE);
  const index = (row % TILE) * TILE + column % TILE;
  // 2 is land, 1 water.
  let value = cells[index]!;
  if (!value) {
    const latitude = latitudeAt(NORTH - row * grid.step);
    const longitude = ((column + 0.5) * grid.step - Math.PI) / RAD;
    value = landAt(latitude, longitude) >= 0.5 ? 2 : 1;
    cells[index] = value;
  }
  return value === 2;
}

/**
 * The meridian, in radians, in the middle of the stretch that holds all of
 * these longitudes: what it leaves out is the widest gap between them, or a
 * narrower one that fewer links cross.
 */
export function middleOf(longitudes: readonly number[], links: readonly (readonly [number, number])[]): number {
  const sorted = [...longitudes].sort((a, b) => a - b);
  let best = { middle: 0, worth: Number.NEGATIVE_INFINITY };
  for (const [index, west] of sorted.entries()) {
    const along = (longitude: number) => (longitude - west + 360) % 360;
    const span = along(sorted.at(index - 1)!);
    const crossed = links.filter(([from, to]) => Math.abs(along(from) - along(to)) > 180).length;
    const worth = 360 - span - (500 * crossed) / Math.max(1, links.length);
    if (worth > best.worth) best = { middle: west + span / 2, worth };
  }
  return turn(best.middle * RAD);
}

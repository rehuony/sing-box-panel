import { landAt } from './land-mask';

export const TAU = 2 * Math.PI;
const RD = Math.PI / 180;

export const clamp = (low: number, value: number, high: number) => Math.min(high, Math.max(low, value));

/** An angle brought into -π to π. */
export const turn = (angle: number) => ((((angle + Math.PI) % TAU) + TAU) % TAU) - Math.PI;

/** Miller's projection: the north takes less room than in Mercator, so the whole world suits a wide window. */
export const mercator = (latitude: number) => 1.25 * Math.log(Math.tan(Math.PI / 4 + 0.4 * latitude * RD));
const unmercator = (y: number) => (2.5 * (Math.atan(Math.exp(0.8 * y)) - Math.PI / 4)) / RD;

export const NORTH = mercator(78);
export const SOUTH = mercator(-56);
export const MIDDLE = (NORTH + SOUTH) / 2;

/**
 * Where the window looks: x and y are its middle on the sheet, k pixels per
 * radian, and cut the longitude in the middle of the sheet, in radians.
 */
export interface Camera {
  k: number;
  x: number;
  y: number;
  cut: number;
}

/** A longitude, in degrees, as radians east of the sheet's middle. */
export const eastOf = (camera: Camera, longitude: number) => turn(longitude * RD - camera.cut);

/** Points of an even grid over the sheet that are land, worked out when first seen. */
interface Grid {
  cut: number;
  rows: number;
  step: number;
  columns: number;
  cells: Uint8Array;
}

const grids = new Map<number, Grid>();
/** The grid densities the map steps through as it zooms. */
const DENSITIES = [120, 150, 190, 240, 300, 375, 470, 590, 740, 925, 1150, 1440, 1800, 2250];

/** The grid whose dots stand about seven pixels apart at this zoom. */
export function gridFor(camera: Camera): Grid {
  const columns = DENSITIES.find(each => (camera.k * TAU) / each < 6.8) ?? DENSITIES.at(-1)!;
  let grid = grids.get(columns);
  if (!grid) {
    if (grids.size > 8) grids.clear();
    const step = TAU / columns;
    const rows = Math.floor((NORTH - SOUTH) / step) + 1;
    grid = { cells: new Uint8Array(rows * columns), columns, cut: camera.cut, rows, step };
    grids.set(columns, grid);
  }
  if (grid.cut !== camera.cut) {
    grid.cut = camera.cut;
    grid.cells.fill(0);
  }
  return grid;
}

/** Whether a grid point is land: 2 land, 1 water. */
export function landCell(grid: Grid, row: number, column: number): boolean {
  const index = row * grid.columns + column;
  let value = grid.cells[index]!;
  if (!value) {
    const latitude = unmercator(NORTH - row * grid.step);
    const longitude = turn((column + 0.5) * grid.step - Math.PI + grid.cut) / RD;
    value = landAt(latitude, longitude) >= 0.5 ? 2 : 1;
    grid.cells[index] = value;
  }
  return value === 2;
}

/** Land along each meridian, a degree apart from 180° west. */
const dryness = Array.from({ length: 360 }, (_, index) => {
  let count = 0;
  for (let latitude = -54; latitude < 72; latitude += 2) {
    if (landAt(latitude, index - 180) >= 0.5) count++;
  }
  return count;
});

/**
 * Where to cut the world: in a wide gap between places, over as much water
 * as possible, so that the links drawn have the least way to go.
 */
export function cutFor(longitudes: readonly number[], links: readonly (readonly [number, number])[]): number {
  if (longitudes.length === 0) return 0;
  let best = { cost: Number.POSITIVE_INFINITY, seam: -180 };
  for (let seam = -180; seam < 180; seam += 2) {
    const gap = Math.min(...longitudes.map(each => Math.abs(turn((each - seam) * RD)) / RD));
    const along = (longitude: number) => (longitude - seam + 720) % 360;
    const crossed = links.filter(([from, to]) => Math.abs(along(from) - along(to)) > 180).length;
    const crossing = crossed / Math.max(1, links.length);
    const cost = dryness[(seam + 180) % 360]! * 2 + crossing * 400 + (gap < 5 ? 40 : 0) - Math.min(gap, 14);
    if (cost < best.cost) best = { cost, seam };
  }
  return turn((best.seam + 180) * RD);
}

/** A link bends a little, the further the more. */
export function bend(from: readonly [number, number], to: readonly [number, number]): [number, number] {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const distance = Math.hypot(dx, dy) || 1;
  const height = Math.min(120, distance * 0.2);
  const side = Math.abs(dx) < Math.abs(dy) * 0.25 ? -1 : Math.sign(dx);
  return [
    (from[0] + to[0]) / 2 + (dy / distance) * height * side,
    (from[1] + to[1]) / 2 - (dx / distance) * height * side,
  ];
}

/** A point along a quadratic curve. */
type Point = readonly [number, number];

export function along(from: Point, middle: Point, to: Point, t: number) {
  const u = 1 - t;
  const at = (index: 0 | 1) => u * u * from[index] + 2 * u * t * middle[index] + t * t * to[index];
  return [at(0), at(1)] as const;
}

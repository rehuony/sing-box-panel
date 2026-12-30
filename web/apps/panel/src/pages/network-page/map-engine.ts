import type { RefObject } from 'react';

import { flushSync } from 'react-dom';

import { getReducedMotionSnapshot as reducedMotion } from '@/hooks/use-prefers-reduced-motion';

import type { Track } from './map-motion';
import type { Ink, Lamp } from './map-land';
import type { Scene } from './network-model';
import type { Line, Point } from './map-lines';
import type { Mark, Place } from './map-marks';
import type { Camera, Grid, Sheet } from './map-projection';
import type { Box, ListSeat, NameSeat, Size, Stay } from './map-seats';

import { land } from './link-lights';
import { SITE } from './network-model';
import { createLand, inked, readInk } from './map-land';
import { gather, signatureOf, TONES } from './map-marks';
import { CALM, easeOut, SHORT, THROW, travel, zoomPath } from './map-motion';
import { CENTRED, centredAt, grow, meets, NAME_SIDES, seatList, seatNames } from './map-seats';
import { bendFor, BENDS, curve, lengthsOf, LOOP_ROOM, loopAt, nearer, nearest, shareOf, wayOf } from './map-lines';
import { clamp, eastOf, gridsFor, MAX_SCALE, middleOf, miller, NORTH, RAD, snapped, SOUTH, TAU, turn } from './map-projection';

/**
 * What a list is about: a mark, by a place it stands for; a line, by its links
 * and where on it the list opened; or what has no place.
 */
export type ListTopic
  = | { kind: 'line'; links: readonly string[]; t: number }
    | { kind: 'place'; place: string }
    | { kind: 'unplaced' };

/** A list that is open: beside its mark or line, or over the legend; one that was only pointed at does not stay. */
export interface OpenList {
  line?: Line;
  mark?: Mark;
  kept: boolean;
  topic: ListTopic;
}

/** What has to be in sight: the part that was chosen, what else is lit while that is in the window, or all of it. */
export interface Aim {
  whole: boolean;
  lit: ReadonlySet<string>;
  own: ReadonlySet<string>;
}

/** What the map shows, as React last drew it. */
export interface MapView {
  dark: boolean;
  /** Names of what is lit show whatever they hide: a trace's or a link's. */
  named: boolean;
  /** Names show beside every mark there is room for one. */
  names: boolean;
  phone: boolean;
  aim: Aim | null;
  pending: boolean;
  /** Where a traced address is. */
  site: Mark | null;
  /** The view moves under what is pointed at. */
  onMove: () => void;
  scene: Scene | null;
  /** The mark that holds what is chosen. */
  chosen: string | null;
  list: OpenList | null;
  lines: readonly Line[];
  marks: readonly Mark[];
  places: readonly Place[];
  /** Marks are to share or part at this scale. */
  onScale: (k: number) => void;
  /** The camera scale relative to the whole network fitted into this window. */
  onZoom: (zoom: number) => void;
  /** A panel is open; one whose content comes later counts as tall as it may get. */
  panel: 'growing' | 'open' | null;
  /** Where each link starts and ends, as longitudes. */
  links: readonly (readonly [number, number])[];
}

export interface MapParts {
  box: RefObject<HTMLElement | null>;
  /** The row of bars under the map. */
  foot: RefObject<HTMLElement | null>;
  list: RefObject<HTMLElement | null>;
  panel: RefObject<HTMLElement | null>;
  lights: RefObject<HTMLElement | null>;
  /** Every place's mark, by its id. */
  marks: RefObject<Map<string, HTMLElement>>;
  canvas: RefObject<HTMLCanvasElement | null>;
}

/** Fingers or a mouse held down on the map, and where they last moved it from. */
export interface Drag {
  x: number;
  y: number;
  moved: boolean;
  /** How far apart two fingers stand, and the place between them with the scale to a pixel of that. */
  pinch?: number;
  /** Where the one pointer that holds it was a moment ago and since. */
  trail: Track[];
  pin?: { ground: Point; scale: number };
  pointers: Map<number, [number, number]>;
}

/** The view on its way from one camera to another. */
interface Flight {
  to: Camera;
  /** It goes back to where the view was before something opened. */
  home: boolean;
  start: number;
  duration: number;
  at: (progress: number) => Camera;
}

/** A place of the sheet that a zoom keeps under a point of the window, and the view as that zoom last left it. */
interface Pin {
  x: number;
  y: number;
  view: Camera;
  ground: Point;
}

/** The wheel's zoom on its way to the scale last asked for, about what is under the pointer. */
interface WheelZoom {
  pin: Pin;
  k: number;
  last: number;
}

/** Something on its way from one value to another. */
interface Ease {
  to: number;
  from: number;
  start: number;
}

/** A side a name took, at which scale. */
interface NameStand extends Stay {
  scale: string;
}

/** A mark's name: its size, and where it is or was last. */
interface Name {
  key: string;
  on: boolean;
  /** How far its mark's middle is from the corner it is placed from. */
  half: number;
  tall: number;
  wide: number;
  offset: Point;
  /** It has faded out by then, and shows on its new side. */
  until: number;
  /** Where it stands with nothing open, and goes back to. */
  home?: NameStand;
  stand?: NameStand;
}

/** The room a panel takes at the end, and the share of the height a phone's sheet takes at the bottom. */
const PANEL = 332;
const SHEET = 0.46;
/** How far past the window's edge a mark is gone, and may come in at the other. */
const RIM = 24;
/** The time marks take to share or part, and a line to bend another way. */
const JOIN = 260;
/** How strong a line is, on a light and on a dark floor. */
const STRENGTH = { dark: { casing: 0.55, dim: 0.3, rest: 0.5 }, light: { casing: 0.8, dim: 0.34, rest: 0.6 } };
const LIT = 0.86;
const BROKEN = 0.95;

/** Those of the places that stand for the most within a stretch this long, by how far along one is from another. */
function fullest(all: readonly Place[], along: (from: Place, to: Place) => number, length: number): readonly Place[] {
  let [held, most]: [readonly Place[], number] = [[], 0];
  for (const from of all) {
    const within = all.filter(to => along(from, to) >= 0 && along(from, to) <= length);
    const count = within.reduce((sum, { spots }) => sum + spots.length, 0);
    if (count > most) [held, most] = [within, count];
  }
  return held;
}
/** Two scales that differ by no more than their last digits. */
const same = (a: number, b: number) => Math.abs(a / b - 1) < 1e-6;
const eastward = (from: Place, to: Place) => ((to.longitude - from.longitude + 360) % 360) * RAD;
const upward = (from: Place, to: Place) => to.height - from.height;

function eased({ from, start, to }: Ease, now: number, time: number) {
  return from + (to - from) * (reducedMotion() ? 1 : easeOut(clamp(0, (now - start) / time, 1)));
}
const running = ({ start }: Ease, now: number, time: number) => !reducedMotion() && now - start < time;

/**
 * Everything of the map that moves: the view, the land and the lines on the
 * canvas, and where React's marks, their names and an open list stand. It
 * draws only when something changes, once a frame.
 */
export function createMapEngine(live: RefObject<MapView>, parts: MapParts, drag: RefObject<Drag | null>) {
  const camera: Camera = { k: 200, x: 0, y: 0 };
  /** The view as it is drawn: on whole pixels of the canvas, unless it zooms. */
  let lens: Camera = camera;
  const size: Sheet = { dpr: 1, h: 0, w: 0 };
  let drawLand = createLand();
  let frame = 0;
  let painted = 0;
  let ink: Ink | null = null;
  let flight: Flight | null = null;
  let wheel: WheelZoom | null = null;
  /** What the last turn of the wheel was about. */
  let pin: Pin | null = null;
  /** The map goes on after the hand has let go of it, this fast in pixels a millisecond. */
  let drift: { last: number; speed: Point } | null = null;
  /** How far out the reader may zoom, and the meridian in the middle of the network, as it was last framed. */
  let least = 200;
  let middle = 0;
  /** Users can have a place before the first node does. */
  const hasNodes = () => live.current.places.some(place => place.spots.some(spot => spot.tone !== 'user'));
  let framedNodes = false;
  let locating = false;
  /** The scale of the whole network, past which the reader has zoomed in. */
  let first = 200;
  /** The scale lines take their bends for: the network's as it was last framed, so none leaps once it has grown. */
  let bentAt = 200;
  /** The view that what is open goes back to when it closes: the reader's own, or the whole network as it is then. */
  let back: Camera | 'home' | null = null;
  /** How the lines bent there, which they go back to with it. */
  let bent = new Map<string, number>();
  /** The reader has moved the view since it last went to what is chosen. */
  let steered = false;
  /** The reader has moved the view since it last was the whole network. */
  let moved = false;
  let layout: boolean | null = null;
  /** The camera the lights in flight were placed for. */
  let litAt: Camera | null = null;
  let blend: { columns: number; value: number } | null = null;

  /** Which mark holds each place, and the places on their way into one or out of it: how far off they set out. */
  let heads = new Map<string, string>();
  const joins = new Map<string, { from: Point; start: number; with: string }>();
  let followed: readonly Mark[] | null = null;
  let grouped: { k: string; marks: readonly Mark[]; places: readonly Place[] } | null = null;
  /** The marks and their numbers, which lines keep clear of. */
  let standing = '';
  /** Where each place is, and where its mark stands on its way, with the world this wide. */
  const places = new Map<string, Point>();
  const stands = new Map<string, Point>();
  let wide = TAU * camera.k;

  const glows = new Map<string, Ease>();
  let strengths = new Map<string, number>();
  /** Each line's bend, and which marks and what scale it was last looked at for. */
  const bends = new Map<string, Ease & { scale: string; standing: string }>();
  /** Some are still on their way to another bend. */
  let bending = false;
  /** Each line's way, and as often as the window shows that, round the world. */
  let drawn: { line: Line; spans: Point[][]; way: Point[] }[] = [];
  let hovered: string | null = null;
  const angles = new Map<string, number>();
  /** Where a traced destination stands off its place, clear of its host, and where it comes from as that changes. */
  let berth: { from: Point; host: string; place: string; shift: Point; start: number } | null = null;

  const names = new Map<string, Name>();
  let seated = '';
  let swap = 0;
  let sliding = false;
  /** Where the open list stands, and where the name of its mark stood as it opened. */
  let seat: {
    key: string;
    name?: { box: Box; side: typeof NAME_SIDES[number]; tall: number };
    stand?: ListSeat;
    /** Where what it is about was. */
    x?: number;
  } = { key: '' };
  /** What lies over the map, read again after React has drawn: a panel or a sheet, and the room it may grow into. */
  let over: { bars: Box[]; cover: Box | null; list: Size | null; shown: Box | null; unplaced: Box } | null = null;
  /** The marks the keyboard reaches, from west to east, and the one it reached last. */
  let reached: string[] = [];
  let stop = '';

  const phone = () => live.current.phone;
  const beside = () => (live.current.panel && !phone() ? PANEL : 0);
  const covered = () => live.current.panel !== null || (phone() && live.current.list?.kept === true);
  // What the bars at the bottom take of the height.
  const foot = () => (phone() ? 104 : 64);
  // What is chosen may take the view further out than the reader does, until the world fits beside what is open. A list
  // that stays keeps the room of the panel it may have replaced, or the view would zoom in and its marks would part.
  const widest = () => {
    const side = live.current.list?.kept && !phone() ? PANEL : beside();
    const [across, down] = phone()
      ? [size.w - 16, size.h - 112]
      : [size.w - 48 - side, size.h - Math.min(96, size.h * 0.4)];
    return Math.max(16, Math.min(least, across / TAU, down / (NORTH - SOUTH)));
  };
  // From a view that far out the reader zooms no further out.
  const scaled = (k: number, from: Camera | null = null) => clamp(Math.min(least, from?.k ?? least), k, MAX_SCALE);
  const ask = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };

  /** How far down and up a view of this scale goes: until the land ends over the bars, and at the window's top. */
  function limits(k: number): [number, number] {
    const { places: all, site } = live.current;
    let [south, north] = [SOUTH, NORTH];
    // A place past the land, as at a pole, is still in reach.
    for (const { height } of [...all, ...site?.places ?? []]) {
      south = Math.min(south, height - 2 * RIM / k);
      north = Math.max(north, height + 2 * RIM / k);
    }
    let [low, high] = [south + (size.h / 2 - foot()) / k, north - size.h / 2 / k];
    // Land that is less high than the room stands in the middle of it.
    if (low > high) low = high = (low + high) / 2;
    // What a sheet covers may come up from under it.
    if (phone() && covered()) low -= (size.h * SHEET + 64) / k;
    return [low, high];
  }

  /**
   * Keeps a view on the land: it ends at the top and at the bottom, and goes
   * round and round to the sides. The view there is now may be past an end,
   * as once a sheet has closed; what comes next is no further past it.
   */
  function hold(view: Camera, now: Camera | null = null): Camera {
    const [low, high] = limits(view.k);
    let [under, over] = [0, 0];
    if (now) {
      const [bottom, top] = limits(now.k);
      under = Math.max(0, (bottom - now.y) * now.k);
      over = Math.max(0, (now.y - top) * now.k);
    }
    view.y = clamp(low - under / view.k, view.y, high + over / view.k);
    return view;
  }

  /**
   * The whole network, as large as the window allows, or where that is too
   * wide or too high the part of it that holds the most. It also sets how far
   * out the reader zooms: until the land fills the height or, where that takes
   * more, the whole network shows, which a phone has no room for, and never
   * until the world comes round again within the window.
   */
  function home(): Camera {
    const { links, places: all } = live.current;
    const [side, top, bottom] = phone() ? [40, 48, 132] : [56, 56, 100];
    const [across, down] = [size.w - side * 2, size.h - top - bottom];
    const fill = (size.h - foot()) / (NORTH - SOUTH);
    least = Math.max(16, (size.w + 2 * RIM) / TAU, phone() ? fill * 0.75 : 0);
    if (!hasNodes()) {
      // Frame mainland China (73–135° E, up to 54° N). On tall screens keep the centre below the map's northern limit.
      middle = 104 * RAD;
      const y = miller(35);
      const fit = Math.min(across / (62 * RAD), down / (2 * (miller(54) - y)));
      return { k: scaled(Math.max(fit, size.h / (2 * (NORTH - y)))), x: middle, y };
    }
    middle = middleOf(all.map(place => place.longitude), links);
    const easts = all.map(place => eastOf(place.longitude, middle));
    const span = (list: readonly number[]) => Math.max(...list) - Math.min(...list);
    const [width, height] = [span(easts), span(all.map(place => place.height))];
    const fit = Math.min(across / Math.max(0.01, width), down / Math.max(0.01, height), 700);
    least = Math.max(least, Math.min(fit, fill));
    const k = scaled(fit);
    const room = size.w - 2 * RIM;
    const wide = width * k > room ? fullest(all, eastward, room / k) : all;
    const held = height * k > down + 1 ? fullest(wide, upward, down / k) : wide;
    const heights = held.map(place => place.height);
    return hold({
      k,
      x: wide === all ? middle : middleOf(wide.map(place => place.longitude), []),
      y: (Math.min(...heights) + Math.max(...heights)) / 2 + (top - bottom) / 2 / k,
    });
  }

  /** The place of the sheet, by its meridian and its height, that is under a point of the window. */
  const groundAt = (x: number, y: number, view = camera): Point =>
    [view.x + (x - size.w / 2) / view.k, view.y - (y - size.h / 2) / view.k];

  /**
   * A view at this scale that has a place of the sheet under a point of the
   * window. Where an end of the land holds it off that point, it comes back
   * there as soon as a larger scale has the room.
   */
  function pinned([east, up]: Point, scale: number, x: number, y: number, from = camera): Camera {
    const k = scaled(scale, from);
    return hold({ k, x: east - (x - size.w / 2) / k, y: up + (y - size.h / 2) / k }, from);
  }
  // A view on its way counts as where it is going: what the reader does next starts from there.
  const bound = (): Camera =>
    (wheel ? pinned(wheel.pin.ground, wheel.k, wheel.pin.x, wheel.pin.y) : { ...(flight?.to ?? camera) });
  /** The scale may change with every frame. */
  const zooming = () => flight !== null || wheel !== null || drag.current?.pinch !== undefined;
  // The reader moves the view, which then stays when what is open closes, and no place found later frames it again.
  const own = () => {
    back = null;
    moved = true;
    steered = true;
  };
  // The hand or the wheel stops a flight, or a map that goes on, where it is.
  const takeOver = () => {
    own();
    flight = null;
    drift = null;
  };

  /**
   * The view flies along the smooth path in the symmetric curve, the shorter
   * way round: from 360ms for a nudge to 720ms across the world.
   */
  function glideTo(goal: Camera, home = false) {
    wheel = null;
    drift = null;
    const from = { ...camera };
    const to = { ...goal, x: from.x + turn(goal.x - from.x) };
    const far = Math.hypot(to.x - from.x, to.y - from.y) * from.k + Math.abs(Math.log(to.k / from.k)) * 300;
    if (far < 1 || reducedMotion()) {
      Object.assign(camera, to);
      flight = null;
      ask();
      return;
    }
    const span = Math.max(size.w, size.h);
    const path = zoomPath([from.x, from.y, span / from.k], [to.x, to.y, span / to.k]);
    // On the way it goes no further out than the reader may.
    const floor = Math.min(least, from.k, to.k);
    flight = {
      at: (progress) => {
        const [x, y, width] = path.at(progress);
        return { k: Math.max(floor, span / width), x, y };
      },
      duration: clamp(360, 360 + path.length * 200, 720),
      home,
      start: performance.now(),
      to,
    };
    ask();
  }

  /** The view goes along with the hand, this far. */
  function carry(dx: number, dy: number) {
    const now = { ...camera };
    camera.x -= dx / camera.k;
    camera.y += dy / camera.k;
    hold(camera, now);
  }

  /** A flight, the wheel's zoom or a throw moves the camera a step each frame. */
  function step(now: number) {
    if (flight) {
      const progress = clamp(0, (now - flight.start) / flight.duration, 1);
      Object.assign(camera, progress < 1 ? hold(flight.at(travel(progress)), camera) : flight.to);
      if (progress === 1) flight = null;
      ask();
    } else if (wheel) {
      // Each frame closes most of the way to the scale asked for, so a wheel's notches zoom in one glide.
      const share = 1 - Math.exp(-(now - wheel.last) / 70);
      wheel.last = now;
      const k = scaled(wheel.k, camera);
      const close = Math.abs(Math.log(k / camera.k)) < 0.002;
      const { ground, x, y } = wheel.pin;
      Object.assign(camera, pinned(ground, close ? k : camera.k * (k / camera.k) ** share, x, y));
      wheel.pin.view = { ...camera };
      if (close) wheel = null;
      ask();
    } else if (drift) {
      const { speed: [across, down] } = drift;
      const left = Math.exp((drift.last - now) / THROW);
      const { y } = camera;
      carry(across * THROW * (1 - left), down * THROW * (1 - left));
      // An end of the land stops it on its way up or down.
      const speed: Point = [across * left, camera.y === y ? 0 : down * left];
      drift = Math.hypot(...speed) * THROW < 0.5 ? null : { last: now, speed };
      ask();
    }
  }

  /** Marks that would touch at this zoom share one. React draws them so at once, before their names are measured. */
  function regroup() {
    const { marks, places: all } = live.current;
    const k = camera.k.toFixed(1);
    if (grouped?.k === k && grouped.marks === marks && grouped.places === all) return;
    if (signatureOf(gather(all, camera.k)) !== signatureOf(marks.map(mark => mark.places))) {
      // eslint-disable-next-line react/dom-no-flush-sync -- this frame measures and places what React draws here.
      flushSync(() => live.current.onScale(camera.k));
      over = null;
    }
    grouped = { k, marks: live.current.marks, places: all };
  }

  /** A place that a mark took in moves to it, and out of it again as they part, each time from where it was drawn. */
  function follow(now: number) {
    const { marks } = live.current;
    if (marks === followed) return;
    followed = marks;
    const before = heads;
    heads = new Map(marks.flatMap(mark => mark.places.map(place => [place.id, mark.id] as const)));
    for (const [id, head] of heads) {
      const was = before.get(id);
      if (was === head) continue;
      const [x, y] = places.get(id) ?? [0, 0];
      const [sx, sy] = stands.get(id) ?? [x, y];
      const start = was === undefined ? Number.NEGATIVE_INFINITY : now;
      joins.set(id, { from: [nearer(sx - x, wide), sy - y], start, with: head });
    }
    for (const id of joins.keys()) {
      if (!heads.has(id)) joins.delete(id);
    }
    standing = marks.map(mark => `${mark.id}:${mark.spots.length}`).join('|');
  }

  const inWindow = ([x, y]: Point) => x > 0 && x < size.w && y > 0 && y < size.h;
  // Every place comes round again and again, and its mark stands at the one nearest the window's middle: it goes out at
  // one edge before it comes in at the other. A world that is narrower than the window begins at the start of that.
  const around = (x: number, k: number) => {
    const centre = Math.min(size.w / 2, Math.PI * k - RIM);
    return centre + nearer(x - centre, TAU * k);
  };
  const at = (longitude: number, height: number, view = lens): Point =>
    [around(size.w / 2 + (longitude * RAD - view.x) * view.k, view.k), size.h / 2 - (height - view.y) * view.k];
  const labelOf = (id: string) => parts.marks.current.get(id)?.querySelector<HTMLElement>('[data-name]');
  const allMarks = () => (live.current.site ? [...live.current.marks, live.current.site] : live.current.marks);

  /** Where every place's mark stands now, those that share or part on their way. */
  function stand(now: number) {
    const { places: all, site } = live.current;
    const before = new Map(places);
    places.clear();
    stands.clear();
    wide = TAU * lens.k;
    for (const { height, id, longitude } of all) {
      const point = at(longitude, height);
      places.set(id, point);
      const [last] = before.get(id) ?? point;
      // A name still on its way out as its mark went round is not seen at the other edge.
      if (Math.abs(point[0] - last) > wide / 2) {
        for (const fade of labelOf(id)?.getAnimations?.() ?? []) fade.finish();
      }
    }
    for (const [id, [x, y]] of places) {
      const join = joins.get(id);
      const to = join && places.get(join.with);
      if (!join || !to) {
        stands.set(id, [x, y]);
        continue;
      }
      const way = { from: 0, start: join.start, to: 1 };
      const share = eased(way, now, JOIN);
      const [dx, dy] = join.from;
      const far = to[0] - x;
      stands.set(id, [
        x + dx * (1 - share) + (share < 1 ? nearer(far, wide) : far) * share,
        y + dy * (1 - share) + (to[1] - y) * share,
      ]);
      if (running(way, now, JOIN)) ask();
      else if (join.with === id) joins.delete(id);
    }
    if (!site) {
      berth = null;
      return;
    }
    const [{ height, id, longitude }] = site.places as [Place];
    const [x, y] = at(longitude, height);
    const { host, shift } = siteIn(lens.k);
    const last = berth?.place === id ? berth : null;
    let { from, start } = last ?? { from: shift, start: Number.NEGATIVE_INFINITY };
    // Clear of another mark, or on another side of it, it goes there as marks do that share or part.
    if (last && last.host !== host) [from, start] = [last.shift, now];
    const way = { from: 0, start, to: 1 };
    const share = eased(way, now, JOIN);
    if (running(way, now, JOIN)) ask();
    const [dx, dy] = [from[0] + (shift[0] - from[0]) * share, from[1] + (shift[1] - from[1]) * share];
    berth = { from, host, place: id, shift: [dx, dy], start };
    places.set(SITE, [x + shift[0], y + shift[1]]);
    stands.set(SITE, [x + dx, y + dy]);
  }

  /** A destination stands clear of the mark at its place, and further from one that traffic leaves at. */
  function siteIn(k: number): { host: string; shift: Point } {
    const { lines, marks, site } = live.current;
    const none = { host: '', shift: [0, 0] as const };
    const place = site?.places[0];
    if (!place) return none;
    // How far each is from there, the shorter way round.
    const spot = ({ height, longitude }: Place): Point => [eastOf(longitude, place.longitude * RAD) * k, -height * k];
    const [x, y] = spot(place);
    let [host, close]: [Mark | null, number] = [null, 12];
    for (const mark of marks) {
      const [hx, hy] = spot(mark.places[0]!);
      const apart = Math.hypot(hx - x, hy - y) - mark.radius;
      if (apart < close) [host, close] = [mark, apart];
    }
    if (!host) return none;
    const byID = new Map(marks.map(mark => [mark.id, mark]));
    const exits = lines.filter(line => line.to === SITE).map(line => line.from);
    const leaves = exits.includes(host.id);
    const reach = host.radius + (leaves ? 42 : 16);
    const [hx, hy] = spot(host.places[0]!);
    const key = `${place.id}:${host.id}:${host.radius}:${exits.join('+')}`;
    let angle = angles.get(key);
    if (angle === undefined) {
      const off = (a: number, b: number) => Math.abs(turn(a - b));
      const toward = (mark: Mark | undefined) => {
        if (!mark) return null;
        const [ox, oy] = spot(mark.places[0]!);
        return Math.atan2(oy - hy, ox - hx);
      };
      const far = Math.hypot(x - hx, y - hy);
      const outward = Math.atan2(y - hy, x - hx);
      const last = leaves ? null : toward(byID.get(exits[0] ?? ''));
      const between = lines.filter(line => line.from !== line.to && line.to !== SITE);
      const ways = between.filter(line => line.path && (line.from === host.id || line.to === host.id))
        .map(line => toward(byID.get(line.from === host.id ? line.to : line.from)));
      const passing = between.flatMap(({ from, id, to }) => {
        const [a, b] = [byID.get(from), byID.get(to)];
        if (!a || !b) return [];
        const way = wayOf(spot(a.places[0]!), spot(b.places[0]!), TAU * k, x);
        return [curve(...way, (bends.get(id)?.to ?? BENDS[0]) * shareAt(...way, k))];
      });
      const cost = (each: number) => {
        const [sx, sy] = [hx + Math.cos(each) * reach, hy + Math.sin(each) * reach];
        let sum = Math.abs(Math.sin(each)) * 0.4;
        if (far > 4) sum += off(each, outward) * 1.2;
        if (leaves && Math.cos(each) < 0) sum += 0.3;
        if (last !== null) sum += off(each, last) * 0.5;
        for (const way of ways) {
          if (way !== null) sum += Math.max(0, 1 - off(each, way) / 1.2) * 4;
        }
        // On another line it would seem to be where that one leads.
        for (const points of passing) {
          if (nearest([sx, sy], points).distance < 11) sum += 2;
        }
        for (const mark of marks) {
          if (mark === host) continue;
          const [ox, oy] = spot(mark.places[0]!);
          sum += Math.max(0, 1 - (Math.hypot(ox - sx, oy - sy) - mark.radius) / 34) * 3;
        }
        return sum;
      };
      const round = Array.from({ length: 16 }, (_, index) => (index / 16) * TAU);
      angle = round.reduce((a, b) => (cost(b) < cost(a) ? b : a));
      if (angles.size > 40) angles.clear();
      angles.set(key, angle);
    }
    return { host: key, shift: [hx + Math.cos(angle) * reach - x, hy + Math.sin(angle) * reach - y] };
  }

  // Where a mark will stand once the view has arrived, and where a point of the window goes with it.
  const ahead = () => flight?.to ?? lens;
  function goal(mark: Mark): Point {
    const view = ahead();
    const [{ height, longitude }] = mark.places as [Place];
    const [x, y] = at(longitude, height, view);
    if (mark.id !== SITE) return [x, y];
    const { shift: [dx, dy] } = siteIn(view.k);
    return [x + dx, y + dy];
  }
  function goalOf([x, y]: Point): Point {
    const view = ahead();
    return [
      around(size.w / 2 + ((x - size.w / 2) / lens.k + lens.x - view.x) * view.k, view.k),
      size.h / 2 + ((y - size.h / 2) / lens.k - lens.y + view.y) * view.k,
    ];
  }

  /** The light around every mark that is not offline as a whole, and in a focus only around what that lights. */
  function lamps(now: number): Lamp[] {
    const { scene } = live.current;
    const radius = clamp(40, lens.k * 0.26, 110);
    const found: Lamp[] = [];
    const marks = allMarks();
    for (const mark of marks) {
      const to = mark.spots.some(spot => spot.tone !== 'off' && (!scene || scene.places.has(spot.id))) ? 1 : 0;
      let glow = glows.get(mark.id) ?? { from: to, start: Number.NEGATIVE_INFINITY, to };
      if (glow.to !== to) glow = { from: eased(glow, now, SHORT), start: now, to };
      glows.set(mark.id, glow);
      if (running(glow, now, SHORT)) ask();
      const [x, y] = stands.get(mark.id) ?? [0, 0];
      const v = eased(glow, now, SHORT);
      if (v > 0.02) found.push({ r: radius, v, x, y });
    }
    for (const id of glows.keys()) {
      if (!marks.some(mark => mark.id === id)) glows.delete(id);
    }
    return found;
  }

  /** Land stands on one grid while the view rests; two share the way from one to the next as it zooms. */
  function gridsNow(now: number): (readonly [Grid, number])[] {
    const { fade, grid, next } = gridsFor(lens.k);
    if (!next) {
      blend = null;
      return [[grid, 1]];
    }
    const aim = zooming() ? fade : Math.round(fade);
    if (blend?.columns !== grid.columns) blend = { columns: grid.columns, value: blend ? fade : aim };
    const gap = aim - blend.value;
    if (Math.abs(gap) < 0.02 || reducedMotion()) {
      blend.value = aim;
    } else {
      blend.value += gap * (1 - Math.exp(-clamp(8, now - painted, 40) / 70));
      ask();
    }
    return ([[grid, 1 - blend.value], [next, blend.value]] as const).filter(([, share]) => share > 0.01);
  }

  // How much of its bend a line takes for the length it had when the whole network was framed.
  function shareAt([x0, y0]: Point, [x1, y1]: Point, k: number) {
    return shareOf(Math.hypot(x1 - x0, y1 - y0) * (bentAt / k));
  }

  /**
   * How far a line bends to keep clear of the marks it does not serve. It is
   * looked at again when marks part or merge and, once the view rests, at
   * another scale, where marks take more or less of the map: it stays while
   * it is clear, and eases over to another bend when it is not.
   */
  function bendOf(line: Line, scale: string | null, now: number): number {
    const out = line.to === SITE;
    const way = wayOf(places.get(line.from)!, places.get(line.to)!, wide, size.w / 2);
    const share = shareAt(...way, lens.k);
    const around = out ? `${standing}:${berth?.host}` : standing;
    let bend = bends.get(line.id);
    // On the way back it already has the bend it had there.
    const stays = flight?.home && bent.has(line.id);
    if (!bend || (!stays && (bend.standing !== around || (scale !== null && bend.scale !== scale)))) {
      // Every other mark counts where it is nearest the line, whichever time round the window shows it.
      const centre = (way[0][0] + way[1][0]) / 2;
      const beside = ([x, y]: Point): Point => [centre + nearer(x - centre, wide), y];
      const others: [Point, number][] = live.current.marks.filter(mark => mark.id !== line.from && mark.id !== line.to)
        .map(mark => [beside(places.get(mark.id)!), mark.radius]);
      if (out) {
        // The way on from a last node lies neither on the way there nor across it.
        for (const { line: { path }, way: points } of drawn) {
          for (const [index, point] of path ? points.entries() : []) {
            const t = index / (points.length - 1);
            const room = Math.min(22, 88 * t * (1 - t));
            if (room > 6) others.push([beside(point), room]);
          }
        }
      }
      const to = bendFor(way, share, others, bend?.to);
      const seen = { scale: scale ?? '', standing: around };
      if (!bend) bend = { ...seen, from: to, start: Number.NEGATIVE_INFINITY, to };
      else if (bend.to === to) bend = { ...bend, ...seen };
      else bend = { ...seen, from: eased(bend, now, JOIN), start: now, to };
      bends.set(line.id, bend);
    }
    if (bend.from !== bend.to && running(bend, now, JOIN)) {
      bending = true;
      ask();
    }
    return eased(bend, now, JOIN) * share;
  }

  /** A line once for every time round the world that some of it is in the window. */
  function lapsOf(way: Point[]): Point[][] {
    const xs = way.map(([x]) => x);
    const [start, end] = [Math.min(...xs) - 8, Math.max(...xs) + 8];
    const laps: Point[][] = [];
    for (let lap = Math.ceil(-end / wide); start + lap * wide < size.w; lap++) {
      laps.push(lap === 0 ? way : way.map(([x, y]) => [x + lap * wide, y]));
    }
    return laps;
  }

  /** The lines, those in focus over the others, a line under the pointer over them all. */
  function drawLines(context: CanvasRenderingContext2D, colors: Ink, now: number) {
    const look = STRENGTH[colors.dark ? 'dark' : 'light'];
    const { lines } = live.current;
    const scale = zooming() ? null : `${lens.k.toFixed(0)}:${bentAt.toFixed(0)}`;
    drawn = [];
    bending = false;
    // The way on from a trace's last node bends clear of the way there, so that is laid first.
    for (const line of [...lines].sort((a, b) => Number(a.to === SITE) - Number(b.to === SITE))) {
      const [from, to] = [stands.get(line.from), stands.get(line.to)];
      if (!from || !to) continue;
      const way = line.from === line.to
        ? loopAt(from, size.h - foot())
        : curve(...wayOf(from, to, wide, size.w / 2), bendOf(line, scale, now));
      drawn.push({ line, spans: lapsOf(way), way });
    }
    // A line that marks took in keeps its bend for when they part; what piles up beyond that is let go.
    if (bends.size > lines.length + 400) {
      const ids = new Set(lines.map(line => line.id));
      for (const id of bends.keys()) {
        if (!ids.has(id)) bends.delete(id);
      }
    }
    const layer = (line: Line) => (line.id === hovered ? 4 : 0) + (line.lit ? 2 : 0) + (line.bad ? 1 : 0);
    const faded = strengths;
    strengths = new Map();
    context.lineCap = 'round';
    context.lineJoin = 'round';
    for (const { line, spans } of [...drawn].sort((a, b) => layer(a.line) - layer(b.line))) {
      const strong = line.lit || line.id === hovered;
      const width = 1.3 + line.load + (strong ? 0.5 : 0) + (line.path ? 0.3 : 0);
      let aim = line.bad ? BROKEN : look.rest;
      if (line.path) aim = 1;
      else if (line.dim && line.id !== hovered) aim = look.dim;
      else if (strong) aim = LIT;
      const was = line.path || reducedMotion() ? aim : faded.get(line.id) ?? aim;
      const share = 1 - Math.exp(-clamp(8, now - painted, 40) / 55);
      const alpha = Math.abs(aim - was) < 0.01 ? aim : was + (aim - was) * share;
      strengths.set(line.id, alpha);
      if (alpha !== aim) ask();
      const color = line.path ? colors.label : line.bad ? colors.bad : colors.line;
      for (const points of spans) {
        const trail = new Path2D();
        for (const [index, [x, y]] of points.entries()) trail[index ? 'lineTo' : 'moveTo'](x, y);
        context.setLineDash([]);
        // The floor beside a line sets it off from the land and from the lines it crosses. It fades out towards the
        // marks, where it would hide the ends of the lines that meet there.
        if (!line.dim && line.from !== line.to) {
          const [[x0, y0], [x1, y1]] = [points[0]!, points.at(-1)!];
          const floor = context.createLinearGradient(x0, y0, x1, y1);
          const at = (far: number) => Math.min(0.5, far / Math.hypot(x1 - x0, y1 - y0));
          floor.addColorStop(at(40), inked(colors.floor, 0));
          floor.addColorStop(at(80), inked(colors.floor, look.casing));
          floor.addColorStop(1 - at(80), inked(colors.floor, look.casing));
          floor.addColorStop(1 - at(40), inked(colors.floor, 0));
          context.strokeStyle = floor;
          context.lineWidth = width + 3;
          context.stroke(trail);
        }
        if (line.preview) context.setLineDash([2, 5]);
        else if (line.cut) context.setLineDash([5, 5]);
        context.strokeStyle = inked(color, alpha);
        context.lineWidth = width;
        context.stroke(trail);
        if (line.path || line.arrows) drawHeads(context, points, colors, line, line.dim ? alpha : 1);
      }
    }
    context.setLineDash([]);
  }

  /** Traces follow the chosen route. Traffic arrows persist between samples and with reduced motion. */
  function drawHeads(
    context: CanvasRenderingContext2D, points: readonly Point[], colors: Ink, line: Line, alpha: number,
  ) {
    const { arrows, from, path, to } = line;
    const along = lengthsOf(points);
    // Between the marks' rims, where the line shows.
    const rim = (id: string) => allMarks().find(mark => mark.id === id)!.radius;
    const start = rim(from);
    const length = along.at(-1)! - start - rim(to);
    const count = Math.max(arrows?.length ?? (path === 'both' ? 2 : 1), Math.round(length / 170));
    for (let each = 0; each < count; each++) {
      const arrow = arrows?.[each % arrows.length];
      // On a loop one side carries traffic away from the mark and the other brings it back.
      const loop = from === to && arrow;
      const reverse = !loop && (arrow?.reverse ?? (path === 'both' && each % 2 === 1));
      context.fillStyle = inked(arrow ? colors[arrow.direction] : colors.label, alpha);
      const share = loop ? (arrow.direction === 'upload' ? 0.25 : 0.75) : (each + 0.5) / count;
      const reach = start + length * share;
      const index = Math.max(1, along.findIndex(value => value >= reach));
      const [[x0, y0], [x1, y1]] = [points[index - 1]!, points[index]!];
      const t = (reach - along[index - 1]!) / (along[index]! - along[index - 1]! || 1);
      context.save();
      context.translate(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
      context.rotate(Math.atan2(y1 - y0, x1 - x0) + (reverse ? Math.PI : 0));
      context.beginPath();
      context.moveTo(6.5, 0);
      context.lineTo(-4.5, -5.2);
      context.lineTo(-2.2, 0);
      context.lineTo(-4.5, 5.2);
      context.closePath();
      context.fill();
      context.restore();
    }
  }

  /** What lies over the map, and how large every name is, read before anything is written so the page lays out once. */
  function measure() {
    const box = parts.box.current;
    if (!box) return;
    if (!over) {
      const base = box.getBoundingClientRect();
      const boxOf = (element: Element): Box => {
        const { bottom, left, right, top } = element.getBoundingClientRect();
        return [left - base.left, top - base.top, right - base.left, bottom - base.top];
      };
      const { list, panel } = live.current;
      const sheet = phone() && list?.kept;
      const found = panel ? parts.panel.current : sheet ? parts.list.current : null;
      const shown = found && boxOf(found);
      let cover = shown;
      if (shown && panel === 'growing') {
        const [left, top, right, bottom] = shown;
        const foot = parts.foot.current ? boxOf(parts.foot.current)[1] : size.h;
        cover = phone()
          ? [left, Math.min(top, bottom - size.h * SHEET), right, bottom]
          : [left, top, right, Math.max(bottom, foot - 12)];
      }
      const card = list && !sheet ? parts.list.current : null;
      const button = parts.foot.current?.querySelector('[data-unplaced]');
      // A bar that has given way covers nothing.
      const bars = [...parts.foot.current?.querySelectorAll<HTMLElement>('[data-bar]') ?? []]
        .filter(bar => getComputedStyle(bar).visibility !== 'hidden');
      over = {
        bars: bars.map(boxOf),
        cover,
        list: card && { height: card.offsetHeight, width: card.offsetWidth },
        shown,
        unplaced: button ? boxOf(button) : [0, size.h, 0, size.h],
      };
    }
    for (const mark of allMarks()) {
      const label = labelOf(mark.id);
      if (!label) continue;
      const name = names.get(mark.id) ?? { half: 0, key: '', offset: [0, 0], on: false, tall: 0, until: 0, wide: 0 };
      const key = label.textContent ?? '';
      if (name.key !== key) Object.assign(name, { key, tall: label.offsetHeight, wide: label.offsetWidth });
      names.set(mark.id, name);
    }
  }

  /** An open list stands beside its mark or its line and goes along with it; on a phone it is a sheet. */
  function placeList(): Box | null {
    const { lines, list, scene } = live.current;
    const card = parts.list.current;
    const stay = list && !(phone() && list.kept);
    if (!list || !card || !over?.list || !stay) {
      if (!list) seat = { key: '' };
      return null;
    }
    const { height, width } = over.list;
    let box: Box | undefined;
    if (list.topic.kind === 'unplaced') {
      const [start, top] = over.unplaced;
      const left = clamp(8, start, Math.max(8, size.w - width - 8));
      box = [left, top - 12 - height, left + width, top - 12];
    } else {
      const { line, mark } = list;
      const way = drawn.find(each => each.line.id === line?.id)?.way;
      const key = mark?.id ?? line?.id ?? '';
      if (seat.key !== key) {
        // Where the name stands as the list opens; from then on the name gives way to the list.
        const name = mark && names.get(mark.id);
        seat = { key };
        if (name?.on && name.stand) {
          const { offset: [x, y], stand: { side }, tall, wide } = name;
          seat.name = { box: [x, y, x + wide, y + tall], side: NAME_SIDES[side]!, tall };
        }
      }
      // It covers what its links lead to last of all, then what is in focus or nothing is, then what has faded.
      const near = new Set(line
        ? [line.from, line.to]
        : lines.filter(each => mark && [each.from, each.to].includes(mark.id)).flatMap(each => [each.from, each.to]));
      const faded = (each: Mark) => scene !== null && !each.spots.some(spot => scene.places.has(spot.id));
      const others = live.current.marks.filter(each => each !== mark)
        .map(each => ({ at: goal(each), cost: near.has(each.id) ? 25 : faded(each) ? 1 : 3, radius: each.radius }));
      const surroundings = {
        bars: over.bars, marks: others, panel: over.cover, window: { height: size.h, width: size.w },
      };
      const side = seat.stand?.side;
      let stood = mark && stands.get(mark.id);
      if (mark && stood) {
        const anchor = { kind: 'mark', name: seat.name, radius: mark.radius } as const;
        seat.stand = seatList(anchor, { at: stood, there: goal(mark) }, over.list, surroundings, side);
      } else if (way && list.topic.kind === 'line') {
        const spot = way[Math.round(list.topic.t * (way.length - 1))]!;
        const anchor = { kind: 'line', points: way.map(goalOf) } as const;
        stood = [around(spot[0], lens.k), spot[1]];
        seat.stand = seatList(anchor, { at: stood, there: goalOf(spot) }, over.list, surroundings, side);
      }
      // What it is about went round, from one edge to the other, and it shows anew there.
      if (stood && Math.abs(stood[0] - (seat.x ?? stood[0])) > wide / 2 && !reducedMotion()) {
        card.animate([{ opacity: 0 }, { opacity: 1 }], SHORT);
      }
      seat.x = stood?.[0];
      box = seat.stand?.box;
    }
    if (!box) return null;
    card.style.transform = `translate(${box[0].toFixed(1)}px,${box[1].toFixed(1)}px)`;
    return box;
  }

  /**
   * Seats the names for where the view is going as it sets out, and once more
   * when the lines have come to rest at another scale, so none changes sides
   * later on its own. One that does fades out where it was before it shows
   * there. What is in focus moves none: a name that its panel or list covers
   * hides until that closes, or, in focus itself, stands elsewhere until then.
   */
  function placeNames(now: number, list: Box | null) {
    const { chosen, named, names: all, panel, scene } = live.current;
    const moving = wheel !== null || drift !== null || drag.current?.moved === true;
    const view = ahead();
    const kept = live.current.list?.kept === true;
    const scale = view.k.toFixed(1);
    const where = [scale, view.x.toFixed(3), view.y.toFixed(3)].join();
    const early = bending || lens.k.toFixed(1) !== scale;
    const key = moving ? '' : [where, list?.map(Math.round), kept, early].join();
    if (key && key === seated && over) return;
    seated = key;
    const open = panel !== null || scene !== null || kept;
    const taken = [...over?.bars ?? [], ...over?.shown ? [over.shown] : []].map(box => grow(box, 4));
    if (list && kept) taken.push(grow(list, 4));
    // A name whose mark is covered would stand alone.
    const seen = (point: Point) => inWindow(point) && !taken.some(box => meets(box, [...point, ...point]));
    const marks = allMarks().flatMap((mark) => {
      const name = names.get(mark.id);
      const stood = stands.get(mark.id);
      if (!name || !stood) return [];
      const spot = moving ? stood : goal(mark);
      const lit = scene !== null && mark.spots.some(spot => scene.places.has(spot.id));
      const picked = mark.id === chosen;
      const dim = scene !== null && !lit;
      const must = picked || mark.id === SITE || (named && lit);
      // Which names give way first: those beside what is in focus, then of fewer nodes and of what is well.
      let rank = mark.spots.length + (TONES.indexOf(mark.spots[0]!.tone) < 3 ? 20 : 0);
      if (dim) rank -= 500;
      if (picked) rank += 400;
      if (mark.id === SITE) rank += 300;
      if (lit) rank += 200;
      const { home, stand } = name;
      const stays = [
        ...home?.scale === scale ? [home] : [],
        ...name.on && stand ? [stand.scale === scale ? stand : { side: stand.side }] : [],
      ];
      return [{
        at: spot, dim, mark, must, name, on: name.on, radius: mark.radius, rank, side: stand?.side, stays,
        tall: name.tall, waits: open && !must, want: must ? inWindow(spot) : (all || lit) && seen(spot),
        wide: name.wide,
      }];
    });
    const passed = drawn.filter(({ line }) => !line.dim);
    const strokes = passed.flatMap(({ spans, way }) => (moving ? spans.flat() : way.map(goalOf)));
    const surroundings = { early, moving, strokes, taken, window: { height: size.h, width: size.w } };
    const seats: Map<typeof marks[number], NameSeat> = seatNames(marks, surroundings);
    for (const mark of marks) {
      const { name } = mark;
      const label = labelOf(mark.mark.id)!;
      const found = seats.get(mark);
      if (!found) {
        name.on = false;
        label.removeAttribute('data-shown');
        continue;
      }
      // What a list that does not stay covers hides whole, and comes back where it was.
      label.toggleAttribute('data-under', list !== null && !kept && meets(found.box, list));
      const swaps = name.on && name.stand?.side !== found.side && !reducedMotion();
      // Under the hand no scale stays, so it is looked at again once the hand lets go.
      if (found.crossed !== undefined) {
        name.stand = { crossed: found.crossed, scale: moving ? '' : scale, side: found.side };
      }
      if (!open && !moving) name.home = name.stand;
      if (swaps) {
        name.on = false;
        name.until = now + 150;
        label.removeAttribute('data-shown');
      }
      if (name.until > now) {
        swap ||= window.setTimeout(() => {
          swap = 0;
          seated = '';
          ask();
        }, name.until - now + 10);
        continue;
      }
      Object.assign(name, { half: label.parentElement!.offsetWidth / 2, offset: found.offset, on: true });
      put(label, name, found.offset[0]);
      label.toggleAttribute('data-shown', true);
    }
    for (const [id, name] of names) {
      if (marks.some(({ mark }) => mark.id === id)) continue;
      labelOf(id)?.removeAttribute('data-shown');
      if (parts.marks.current.has(id)) Object.assign(name, { on: false });
      else names.delete(id);
    }
  }

  function put(label: HTMLElement, { half, offset }: Name, left: number) {
    label.style.transform = `translate(${(half + left).toFixed(1)}px,${(half + offset[1]).toFixed(1)}px)`;
  }

  /** On a flight a name over or under its mark slides along it, to stay in the window from the start to the end. */
  function slideNames() {
    if (!flight && !sliding) return;
    sliding = flight !== null;
    for (const [id, name] of names) {
      if (!name.on || !name.stand || !CENTRED.includes(name.stand.side)) continue;
      const at = stands.get(id);
      const label = labelOf(id);
      if (at && label) put(label, name, centredAt(at[0], name.wide, size.w));
    }
  }

  /**
   * Tab reaches one mark, of those that can be seen: the one it is on, else
   * what is chosen, else the one reached last, else the westmost. A mark that
   * left the view hands the keyboard to that one, once the view rests. From
   * there the arrow keys go on to all others, eastwards and round again, which
   * the view follows, but for those under a list that stays.
   */
  function reach(list: Box | null) {
    const { chosen, marks } = live.current;
    const under = (id: string, box: Box) => {
      const [x, y] = stands.get(id) ?? [-1, -1];
      return meets(box, [x, y, x, y]);
    };
    const covers = [...over?.bars ?? [], ...over?.shown ? [over.shown] : []];
    const listed = live.current.list?.kept ? list : null;
    const east = ({ places: [place] }: Mark) => eastOf(place!.longitude, middle);
    const eastwards = [...marks].sort((a, b) => east(a) - east(b)).map(mark => mark.id);
    reached = eastwards.filter(id => !listed || !under(id, listed));
    const seen = reached.filter(id => inWindow(stands.get(id)!) && !covers.some(box => under(id, box)))
      .sort((a, b) => stands.get(a)![0] - stands.get(b)![0]);
    const active = document.activeElement;
    const held = live.current.places.find(({ id }) => parts.marks.current.get(id) === active)?.id;
    // A mark that was taken in stands for the one that took it.
    const best = [held && heads.get(held), chosen, heads.get(stop)];
    const next = [...best, ...seen].find(id => id && seen.includes(id));
    // With none in view Tab still reaches one, and the view goes there.
    const tab = next ?? [...best, ...reached].find(id => id && reached.includes(id));
    for (const { id } of live.current.places) {
      const mark = parts.marks.current.get(id);
      const index = id === tab ? 0 : -1;
      if (mark && mark.tabIndex !== index) mark.tabIndex = index;
    }
    const moving = flight || wheel || drift || drag.current;
    if (held && next && next !== held && !moving) focusOn(next);
  }

  /** Gives a mark the keyboard without opening its list, as reaching it from another does. */
  let quiet = false;
  function focusOn(id: string | undefined) {
    quiet = true;
    (id === undefined ? undefined : parts.marks.current.get(id))?.focus({ preventScroll: true });
    quiet = false;
  }

  function paint() {
    frame = 0;
    const canvas = parts.canvas.current;
    const context = canvas?.getContext('2d', { alpha: false });
    if (!canvas || !context || size.w === 0) return;
    const now = performance.now();
    // A window that moves to a display of another density keeps its size, so the density is read each time.
    size.dpr = Math.min(2, window.devicePixelRatio || 1);
    const [across, down] = [Math.round(size.w * size.dpr), Math.round(size.h * size.dpr)];
    if (canvas.width !== across || canvas.height !== down) Object.assign(canvas, { height: down, width: across });
    step(now);
    // What was open may have taken the view past the reader's limits: once that has closed and the hand is off, it goes
    // back within them.
    if (!live.current.aim && !flight && !wheel && !drift && !drag.current?.moved) {
      const to = hold({ ...camera, k: scaled(camera.k) });
      if (Math.abs(to.k - camera.k) + Math.abs(to.y - camera.y) * camera.k > 0.5) glideTo(to);
    }
    live.current.onZoom(camera.k / first);
    lens = zooming() ? { ...camera } : snapped(camera, size);
    // Lights are placed on the screen, so a view that moved lands them.
    if (litAt && (litAt.k !== camera.k || litAt.x !== camera.x || litAt.y !== camera.y)) {
      land(parts.lights.current);
      litAt = null;
    }
    regroup();
    follow(now);
    stand(now);
    measure();
    if (ink?.dark !== live.current.dark) ink = readInk(live.current.dark);
    drawLand(context, { camera: lens, grids: gridsNow(now), ink, lamps: lamps(now), sheet: size }, zooming());
    drawLines(context, ink, now);
    painted = now;
    for (const [id, [x, y]] of stands) {
      const mark = parts.marks.current.get(id);
      if (mark) mark.style.transform = `translate(${x.toFixed(2)}px,${y.toFixed(2)}px)`;
    }
    const list = placeList();
    placeNames(now, list);
    slideNames();
    reach(list);
  }

  /** What React drew or what lies over the map has changed: it is read again and everything finds its place. */
  function refresh() {
    over = null;
    seated = '';
    ask();
  }

  /** A pan follows the hand from wherever the view is, and ends its flight there; the wheel's zoom goes on under it. */
  function pan(dx: number, dy: number) {
    takeOver();
    carry(dx, dy);
    ask();
  }

  /** Two fingers have this place of the sheet between them, at the scale their spread asks for. */
  function pinch(ground: Point, scale: number, x: number, y: number) {
    takeOver();
    wheel = null;
    Object.assign(camera, pinned(ground, scale, x, y));
    ask();
  }

  /**
   * The wheel asks for a scale and the loop eases there; under reduced motion
   * it goes at once. At a limit it does nothing. A pointer that rests between
   * two turns still points at what it did, wherever that has been held off to.
   */
  function wheelAt(factor: number, x: number, y: number) {
    const last = wheel?.k ?? camera.k;
    const k = scaled(last * factor, camera);
    if (same(k, last) && !flight && !drift) return;
    live.current.onMove();
    const { view } = pin ?? {};
    const rests = pin?.x === x && pin.y === y && view?.k === camera.k && view.x === camera.x && view.y === camera.y;
    if (!pin || !rests) pin = { ground: groundAt(x, y), view: { ...camera }, x, y };
    takeOver();
    if (reducedMotion()) {
      Object.assign(camera, pinned(pin.ground, k, x, y));
      pin.view = { ...camera };
    } else {
      wheel = { k, last: wheel?.last ?? performance.now() - 16, pin };
    }
    ask();
  }

  /** A tool's step is about the middle of the free room, from where the last one leads, so quick ones add up. */
  function zoomBy(factor: number) {
    const now = bound();
    const [x, y] = [(size.w - beside()) / 2, (size.h - foot()) / 2];
    const to = pinned(groundAt(x, y, now), now.k * factor, x, y, now);
    if (same(to.k, now.k)) return;
    own();
    glideTo(to);
  }

  /** The whole network again, with what is open clear of the panel. */
  function goHome() {
    const to = home();
    const { aim } = live.current;
    first = to.k;
    back = aim ? 'home' : null;
    framedNodes = hasNodes();
    steered = false;
    moved = false;
    const wanted = aim ? wantedNow(aim, true) : [];
    glideTo(wanted.length > 0 ? hold(sight(to, wanted)) : to);
  }

  /** The marks that have to be in sight for what is chosen. */
  function wantedNow({ lit, own: chosen, whole }: Aim, all = whole): Mark[] {
    const marks = allMarks().filter(mark => mark.spots.some(spot => lit.has(spot.id)));
    if (all) return marks;
    const mine = marks.filter(mark => mark.spots.some(spot => chosen.has(spot.id)));
    // Zoomed in, only what was chosen; else whatever was in the window stays there too.
    if (mine.length > 0 && camera.k > first * 1.15) return mine;
    return marks.filter(mark => mine.includes(mark) || inWindow(stands.get(mark.id) ?? [-1, -1]));
  }

  /**
   * The meridian that marks are laid out about: the view's own or, for a link
   * or a trace that would leave there at one edge and come in at the other,
   * the middle of the stretch that has it whole.
   */
  function layOut({ x }: Camera, wanted: readonly Mark[]): number {
    if (wanted.length < 2 || !live.current.named) return x;
    const where = new Map(allMarks().map(mark => [mark.id, mark.places[0]!.longitude]));
    const ends = live.current.lines.filter(line => line.lit)
      .map(({ from, to }) => [where.get(from)!, where.get(to)!] as const);
    const parts = (about: number) => ends.some(([a, b]) => Math.abs(eastOf(a, about) - eastOf(b, about)) > Math.PI);
    if (!parts(x)) return x;
    const about = middleOf(wanted.map(mark => mark.places[0]!.longitude), ends);
    return parts(about) ? x : x + turn(about - x);
  }

  /** The nearest view to one that has these marks clear of the edges and of what covers the map. */
  function sight(from: Camera, wanted: readonly Mark[]): Camera {
    if (wanted.length === 0) return from;
    measure();
    const about = layOut(from, wanted);
    const east = ({ longitude }: Place) => about + eastOf(longitude, about);
    const box = over?.cover ?? null;
    const shift = (low: number, high: number, start: number, end: number) =>
      (low < start ? low - start : high > end ? high - end : 0);
    const span = (list: number[]) => Math.max(0.02, Math.max(...list) - Math.min(...list));
    const site = wanted.find(mark => mark.id === SITE)?.places[0];
    // A destination that stands aside of its place needs that much more room.
    const aside = site ? 48 : 0;
    const ids = new Set(wanted.flatMap(mark => (mark.id === SITE ? [] : mark.places.map(place => place.id))));
    // Where they stand at a scale: there others may join them, and their mark then stands at another place.
    const headsAt = (k: number) => {
      const groups = gather(live.current.places, k).filter(group => group.some(place => ids.has(place.id)));
      return [...groups.map(([head]) => head!), ...site ? [site] : []];
    };
    const seats = (view: Camera, stood = headsAt(view.k)) => stood.map((place): Point => {
      const [dx, dy] = place === site ? siteIn(view.k).shift : [0, 0];
      return [size.w / 2 + (east(place) - view.x) * view.k + dx, size.h / 2 - (place.height - view.y) * view.k + dy];
    });
    // The destination is the last of them, and may need more room than its mark at its end.
    const aim = (left: number, right: number, top: number, bottom: number, tail = 0): Camera => {
      let view = from;
      // Each round is for where they stand at the scale of the one before, which settles at once.
      for (let round = 0; round < 3; round++) {
        const stood = headsAt(view.k);
        const easts = stood.map(east);
        const room = right - left - aside;
        const across = Math.min(room / span(easts), (room - tail) / span([Math.min(...easts), easts.at(-1)!]));
        const down = (bottom - top - aside) / span(stood.map(place => place.height));
        const k = clamp(widest(), Math.min(across, down), from.k);
        const spots = seats({ ...from, k }, stood);
        const [xs, ys] = [spots.map(([x]) => x), spots.map(([, y]) => y)];
        view = {
          ...from, k,
          x: from.x + shift(Math.min(...xs), Math.max(...xs, xs.at(-1)! + tail), left, right) / k,
          y: from.y - shift(Math.min(...ys), Math.max(...ys), top, bottom) / k,
        };
      }
      return view;
    };
    // Its name stands at that end, past the mark.
    const name = site ? 20 + (names.get(SITE)?.wide ?? 0) : 0;
    // Leave room for the name or the selected loop above a phone's sheet.
    const loop = live.current.lines.some(line => line.lit && line.from === line.to);
    const above = phone() ? (loop ? LOOP_ROOM : 50) : 26;
    const under = (view: Camera) => box !== null && seats(view).some(([x, y], index, { length }) => {
      const wide = index === length - 1 ? Math.max(30, name) : 30;
      return x > box[0] - wide && x < box[2] + 30 && y > box[1] - above && y < box[3] + 26;
    });
    const side = phone() ? 26 : 40;
    const low = size.h - (phone() ? 108 : 72);
    const to = aim(side, size.w - side, 34, low);
    if (!box || !under(to)) return to;
    if (phone()) return aim(side, size.w - side, 34, Math.max(60, box[1] - above - 1));
    // What the panel covers clears its foot where that is a short way down, and the view keeps its scale.
    const hidden = seats(to).filter(([x, y]) => x > box[0] - 30 && y < box[3] + 26);
    const dip = Math.max(0, ...hidden.map(([, y]) => box[3] + 27 - y));
    const lower = hold({ ...to, y: to.y + dip / to.k });
    const clears = aside === 0 && dip < size.h * 0.25 && seats(lower).every(([, y]) => y < low) && !under(lower);
    if (clears) return lower;
    // The name clears the panel too, unless that would push something else out at the start.
    const roomy = hold(aim(side, box[0] - 44, 34, low, Math.max(0, name - 44)));
    return seats(roomy).every(([x]) => x > side - 1) ? roomy : aim(side, box[0] - 44, 34, low);
  }

  /**
   * The view moves only when something chosen is out of sight or covered, and
   * goes back when what is open closes. For what finds its place later it
   * moves again, unless the reader has moved it since.
   */
  function look(later = false) {
    if (size.w === 0 || (later && steered)) return;
    steered = false;
    over = null;
    const { aim } = live.current;
    if (!aim) {
      const to = back === 'home' ? home() : back ?? bound();
      const start = performance.now();
      for (const [id, was] of back ? bent : []) {
        const bend = bends.get(id);
        if (bend && bend.to !== was) bends.set(id, { ...bend, from: eased(bend, start, JOIN), start, to: was });
      }
      glideTo(hold({ ...to, k: scaled(to.k) }), back !== null);
      back = null;
      return;
    }
    const wanted = wantedNow(aim);
    if (wanted.length === 0) return;
    const now = bound();
    // What was open before may have taken the view further out than this needs.
    moveTo(hold(sight({ ...now, k: scaled(now.k) }, wanted), now), now);
  }

  function moveTo(to: Camera, now: Camera) {
    if (to.k === now.k && Math.hypot(to.x - now.x, to.y - now.y) * now.k < 1) return;
    if (!back) {
      back = now;
      bent = new Map([...bends].map(([id, bend]) => [id, bend.to]));
    }
    glideTo(to);
  }

  /** A mark the keyboard reaches comes clear of the edges; the reader moves the view, so it stays there. */
  function show(id: string) {
    const mark = live.current.marks.find(each => each.id === id);
    if (!mark || size.w === 0) return;
    const now = bound();
    const to = hold(sight(now, [mark]), now);
    if (Math.hypot(to.x - now.x, to.y - now.y) * now.k <= 1) return;
    own();
    glideTo(to);
  }

  /** The view is the whole network, whatever moves it later. */
  function frameNetwork() {
    flight = null;
    wheel = null;
    pin = null;
    drift = null;
    Object.assign(camera, home());
    first = camera.k;
    bentAt = first;
    blend = null;
    framedNodes = hasNodes();
  }

  /** Fit the first node, the completed batch and the empty map. Leave a chosen view alone. */
  function start() {
    const { aim, pending } = live.current;
    const finished = locating && !pending;
    locating = pending;
    if (moved || aim || size.w === 0 || (!finished && framedNodes === hasNodes())) return;
    back = null;
    frameNetwork();
  }

  /**
   * Whatever the window's size, the view is the whole network until the reader
   * moves it. From then on it keeps its place, and its scale too where that is
   * closer than the network's.
   */
  function resize(width: number, height: number) {
    Object.assign(size, { h: height, w: width });
    over = null;
    seated = '';
    const kept = layout === phone();
    layout = phone();
    // A view on its way lands: where it goes was found for the window as it was.
    const now = bound();
    const close = first * 1.02;
    const mine = kept && moved;
    if (!mine) moved = false;
    frameNetwork();
    const refit = (view: Camera) => hold({ ...view, k: view.k > close ? scaled(view.k) : camera.k });
    if (!kept) back = null;
    else if (back && back !== 'home') back = mine || back.k > close ? refit(back) : 'home';
    if (mine) Object.assign(camera, refit(now));
    if (!kept) {
      heads = new Map();
      joins.clear();
    }
    lens = snapped(camera, size);
    // What is chosen stays in sight, unless the reader has moved on. Until it is drawn the old picture is stretched,
    // so it is drawn now.
    followed = null;
    regroup();
    follow(performance.now());
    stand(performance.now());
    if (live.current.aim) look(mine);
    cancelAnimationFrame(frame);
    paint();
  }

  /** The line under a point and where on it that is; one in focus before one that has faded. */
  function lineAt(point: Point): { line: Line; t: number } | null {
    for (const dim of [false, true]) {
      let best: { distance: number; line: Line; t: number } | null = null;
      for (const { line, spans } of drawn) {
        if (line.dim !== dim || line.links.length === 0) continue;
        for (const points of spans) {
          const { distance, t } = nearest(point, points);
          if (distance < (best?.distance ?? 9)) best = { distance, line, t };
        }
      }
      if (best) return best;
    }
    return null;
  }

  return {
    ask,
    /** The marks the arrow keys go through, from west to east. */
    get reached() {
      return reached;
    },
    /** A mark takes the keyboard from the program, not from the reader. */
    get quiet() {
      return quiet;
    },
    /** Lets go of the frame, the flight and the names' sizes: the map leaves. */
    dispose() {
      cancelAnimationFrame(frame);
      clearTimeout(swap);
      frame = 0;
      swap = 0;
      flight = null;
      wheel = null;
      drift = null;
    },
    /** The map goes on as it was thrown, and slows down. */
    drift(speed: Point) {
      if (!reducedMotion()) drift = { last: performance.now(), speed };
      ask();
    },
    get drifting() {
      return drift !== null;
    },
    /** What two fingers this far apart take hold of, between them. */
    grip: (x: number, y: number, spread: number) => ({ ground: groundAt(x, y), scale: camera.k / spread }),
    /** A press stops a map that goes on, and says whether that was still to be seen. */
    halt(): boolean {
      const speed = drift ? Math.hypot(...drift.speed) : 0;
      if (drift) ask();
      drift = null;
      return speed > CALM;
    },
    /** Gives the keyboard to the mark Tab reaches. Where that one has just gone, the next frame picks from the rest. */
    focusStop() {
      const here = live.current.places.map(place => place.id);
      focusOn(here.find(id => parts.marks.current.get(id)?.tabIndex === 0) ?? here[0]);
    },
    goHome,
    /** The canvas came back empty, as after the graphics process went down, and so did the land kept beside it. */
    restore() {
      drawLand = createLand();
      ask();
    },
    /** Names are measured again, as once the fonts have loaded. */
    remeasure() {
      for (const name of names.values()) name.key = '';
      refresh();
    },
    hover(line: string | null) {
      if (hovered === line) return;
      hovered = line;
      ask();
    },
    /** The mark a point of the window is nearest to, by its rim. */
    markNear([x, y]: Point): string | undefined {
      let best: { apart: number; id?: string } = { apart: Number.POSITIVE_INFINITY };
      for (const { id, radius } of allMarks()) {
        const [mx, my] = stands.get(id) ?? [Number.POSITIVE_INFINITY, 0];
        const apart = Math.hypot(x - mx, y - my) - radius;
        if (apart < best.apart) best = { apart, id };
      }
      return best.id;
    },
    /** Where a line runs on the window while the view rests, for a light along it. */
    routes(id: string): readonly Point[][] {
      if (drag.current || flight || wheel || drift) return [];
      return drawn.find(each => each.line.id === id)?.spans ?? [];
    },
    /** The view the lights now in flight were placed for. */
    lit() {
      litAt = { ...camera };
    },
    /** The mark the keyboard is on, which Tab comes back to. */
    remember(id: string) {
      stop = id;
      ask();
    },
    lineAt,
    look,
    pan,
    pinch,
    refresh,
    resize,
    show,
    start,
    wheelAt,
    zoomBy,
  };
}

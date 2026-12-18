import type { KeyboardEvent, PointerEvent as ReactPointerEvent, Ref } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { useEffect, useImperativeHandle, useMemo, useRef } from 'react';

import type { NetworkTrace } from '@/api/api-client';

import type { Camera } from './map-projection';
import type { Focus, NetModel, Scene } from './network-model';

import { cityOf, SITE } from './network-model';
import { fly, land, loadWidth, mayLight, newLights } from './link-lights';
import { along, bend, clamp, cutFor, eastOf, gridFor, landCell, mercator, MIDDLE, NORTH, SOUTH, TAU } from './map-projection';

/** The view tools' handle on the map. */
export interface ViewControls {
  home: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
}

type SpotKind = 'node' | 'offline' | 'site' | 'user';

interface Spot {
  id: string;
  city: string;
  name: string;
  /** An entry, an exit or a user: where traffic enters or leaves. */
  used: boolean;
  kind: SpotKind;
  latitude: number;
  longitude: number;
}

interface Drawn {
  to: string;
  key: string;
  from: string;
  /** The width its traffic adds. */
  load: number;
  broken: boolean;
}

interface Ink {
  bad: string;
  lit: string;
  land: string;
  line: string;
  dark: boolean;
  floor: string;
  label: string;
  trace: string;
}

const spotColor: Record<SpotKind, string> = {
  node: 'bg-[var(--color-success)]',
  offline: 'bg-[var(--color-danger)]',
  site: 'bg-foreground',
  user: 'bg-[var(--color-network-user)]',
};

interface Lamp {
  r: number;
  v: number;
  x: number;
  y: number;
}

interface Drag {
  x: number;
  y: number;
  camera: Camera;
  moved: boolean;
  pinch?: number;
  pointers: Map<number, [number, number]>;
}

/** The light on the ground around a lamp, from its middle out, on a dark and a light floor. */
const DARK_GLOW: [number, number][] = [[0, 0.2], [0.3, 0.1], [0.65, 0.025], [1, 0]];
const LIGHT_GLOW: [number, number][] = [[0, 0.9], [0.4, 0.5], [1, 0]];

const SPREAD = 17;
const LABEL_GAP = 10;

/** A colour the canvas accepts, as its red, green and blue. */
function rgbOf(color: string): string {
  const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!probe) return '0,0,0';
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const [red, green, blue] = probe.getImageData(0, 0, 1, 1).data;
  return `${red},${green},${blue}`;
}

function readInk(dark: boolean): Ink {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string) => rgbOf(style.getPropertyValue(name).trim());
  return {
    bad: token('--color-warning'), dark, floor: token('--color-map-floor'), label: token('--color-map-label'), land: token('--color-map-land'),
    line: token('--color-map-line'), lit: token('--color-map-lit'), trace: token('--color-highlight-magenta'),
  };
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = (t: number) => 1 - (1 - t) ** 3;

/**
 * The network on a flat map of dots: users, nodes and the destination of a
 * trace as marks, links bending between them. Land is drawn for the view,
 * not for every frame; marks are buttons placed over it. Dragging moves the
 * map, the wheel and pinching zoom it, and what is in focus stays lit while
 * the rest fades.
 */
export function WorldMap({ controls, dark, focusID, labels, model, onFocus, panelOpen, scene, trace }: {
  controls: Ref<ViewControls>;
  dark: boolean;
  focusID: string | null;
  /** Shows every mark's name, not only where traffic enters and leaves. */
  labels: boolean;
  model: NetModel;
  onFocus: (focus: Focus | null) => void;
  panelOpen: boolean;
  scene: Scene | null;
  trace: NetworkTrace | null;
}) {
  const { i18n, t } = useTranslation();
  const language = i18n.language;
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lightsRef = useRef<HTMLDivElement>(null);
  const seenRef = useRef(new Map<string, string>());
  const marksRef = useRef(new Map<string, HTMLDivElement>());
  const stateRef = useRef({
    arcs: [] as { key: string; points: number[] }[],
    camera: { cut: 0, k: 200, x: 0, y: MIDDLE } as Camera,
    drag: null as null | Drag,
    frame: 0,
    glide: 0,
    glow: new Map<string, number>(),
    glowAt: 0,
    ink: null as Ink | null,
    inkKey: '',
    /** The camera the lights in flight were placed for. */
    litAt: null as Camera | null,
    offsets: { key: '', shift: new Map<string, [number, number]>() },
    placed: false,
    positions: new Map<string, [number, number]>(),
    restore: null as Camera | null,
    sides: new Map<string, number>(),
    size: { dpr: 1, h: 0, w: 0 },
  });

  const spots = useMemo<Spot[]>(() => {
    const list: Spot[] = [];
    for (const user of model.users) {
      if (!user.place) continue;
      list.push({
        city: cityOf(user.place, language), id: user.id, kind: 'user', latitude: user.place.latitude, longitude: user.place.longitude,
        name: user.key.label, used: true,
      });
    }
    for (const id of model.order) {
      const node = model.nodes.get(id)!;
      if (!node.place) continue;
      list.push({
        city: cityOf(node.place, language), id, kind: node.online ? 'node' : 'offline', latitude: node.place.latitude,
        longitude: node.place.longitude, name: node.name, used: node.entry || node.exitSets.length > 0,
      });
    }
    if (trace?.place) {
      list.push({
        city: cityOf(trace.place, language), id: SITE, kind: 'site', latitude: trace.place.latitude, longitude: trace.place.longitude,
        name: trace.target, used: true,
      });
    }
    return list;
  }, [language, model, trace]);

  const drawn = useMemo<Drawn[]>(() => {
    const list: Drawn[] = model.links.map(link => ({
      broken: link.broken, from: link.from, key: link.key, load: loadWidth(link.rate), to: link.to,
    }));
    for (const key of scene?.links ?? []) {
      const [from, to] = key.split('>');
      if (to === SITE && from) list.push({ broken: false, from, key, load: 0, to });
    }
    return list;
  }, [model, scene]);

  // What paint reads, kept current without restarting the effects that draw.
  const tracing = trace !== null;
  const liveRef = useRef({ dark, drawn, focusID, labels, panelOpen, scene, spots, tracing });
  liveRef.current = { dark, drawn, focusID, labels, panelOpen, scene, spots, tracing };

  const view = useMemo(() => {
    const s = stateRef.current;
    const phone = () => s.size.w < 640;
    const fitK = () => {
      const { h, w } = s.size;
      const [across, down] = phone() ? [w - 16, h - 112] : [w - 48, h - 96];
      return Math.min(across / TAU, down / (NORTH - SOUTH));
    };
    const kMin = () => fitK() * (phone() ? 1 : 0.6);
    const kMax = () => Math.max(fitK() * 10, 1600);
    // The middle of the part nothing covers, as an offset from the middle of the window.
    const middle = (): [number, number] => {
      const open = liveRef.current.panelOpen;
      return phone() ? [0, open ? -s.size.h * 0.25 : -24] : [open ? -186 : 0, -20];
    };
    const room = () => {
      const { h, w } = s.size;
      const open = liveRef.current.panelOpen;
      return phone()
        // The sheet takes 46% of the height and stops 64px above the bottom.
        ? { bottom: open ? h * 0.54 - 80 : h - 64, left: 16, right: w - 16, top: 16 }
        : { bottom: h - 64, left: 24, right: w - (open ? 372 : 0) - 24, top: 24 };
    };
    // Zooming keeps the world in the middle until it outgrows the window; dragging may push it a little further,
    // and an open panel lets it move as far again as the panel covers, so what is in focus can clear it.
    const hold = (camera: Camera, tight = false): Camera => {
      const { h, w } = s.size;
      camera.k = clamp(kMin(), camera.k, kMax());
      const [dx, dy] = middle();
      const open = liveRef.current.panelOpen;
      const right = open && !phone() ? 372 : 0;
      const bottom = open && phone() ? h * 0.46 + 64 : 0;
      const spareX = (Math.max(0, TAU * camera.k - w) / 2 + (tight ? 0 : w * 0.2)) / camera.k;
      const spareY = (Math.max(0, (NORTH - SOUTH) * camera.k - h + 96) / 2 + (tight ? 0 : h * 0.2)) / camera.k;
      const x = -dx / camera.k;
      const y = MIDDLE + dy / camera.k;
      camera.x = clamp(x - spareX, camera.x, x + spareX + right / camera.k);
      camera.y = clamp(y - spareY - bottom / camera.k, camera.y, y + spareY);
      return camera;
    };
    const toX = (u: number) => s.size.w / 2 + (u - s.camera.x) * s.camera.k;
    const toY = (y: number) => s.size.h / 2 - (y - s.camera.y) * s.camera.k;
    const ask = () => {
      if (!s.frame) s.frame = requestAnimationFrame(paint);
    };

    // Near neighbours step aside; how far depends on the zoom only, so panning moves nothing apart.
    function settle() {
      const list = liveRef.current.spots;
      const key = `${s.camera.k.toFixed(1)}:${s.camera.cut.toFixed(3)}:${list.map(spot => spot.id).join()}`;
      if (s.offsets.key !== key) {
        const points = list.map(spot => ({
          id: spot.id, ox: 0, oy: 0,
          x: eastOf(s.camera, spot.longitude) * s.camera.k, y: -mercator(spot.latitude) * s.camera.k,
        }));
        for (const point of points) {
          point.ox = point.x;
          point.oy = point.y;
        }
        for (let round = 0; round < 80; round++) {
          let moved = false;
          for (let i = 0; i < points.length; i++) {
            for (let j = i + 1; j < points.length; j++) {
              const a = points[i]!;
              const b = points[j]!;
              let dx = b.x - a.x;
              let dy = b.y - a.y;
              if (Math.abs(dx) > SPREAD || Math.abs(dy) > SPREAD) continue;
              let distance = Math.hypot(dx, dy);
              if (distance >= SPREAD) continue;
              if (distance < 0.1) {
                const angle = (((i * 7 + j * 13) % 12) / 12) * TAU;
                dx = Math.cos(angle);
                dy = Math.sin(angle);
                distance = 1;
              }
              moved = true;
              const push = (SPREAD - distance) / 2 / distance;
              a.x -= dx * push;
              a.y -= dy * push;
              b.x += dx * push;
              b.y += dy * push;
            }
          }
          if (!moved) break;
        }
        s.offsets = { key, shift: new Map(points.map(point => [point.id, [point.x - point.ox, point.y - point.oy]])) };
      }
      s.positions = new Map(list.map((spot) => {
        const [dx, dy] = s.offsets.shift.get(spot.id) ?? [0, 0];
        return [spot.id, [toX(eastOf(s.camera, spot.longitude)) + dx, toY(mercator(spot.latitude)) + dy]];
      }));
    }

    // A link shorter across the edge of the sheet leaves on one side and comes in on the other.
    function runs(from: string, to: string): [[number, number], [number, number]][] {
      const p = s.positions.get(from);
      const q = s.positions.get(to);
      if (!p || !q) return [];
      const sheet = TAU * s.camera.k;
      const far = q[0] - p[0];
      if (Math.abs(far) <= sheet / 2) return [[p, q]];
      const side = Math.sign(far) * sheet;
      return [[p, [q[0] - side, q[1]]], [[p[0] + side, p[1]], q]];
    }

    function lamps(): Lamp[] {
      const { scene: lit } = liveRef.current;
      const target = new Map<string, number>();
      for (const spot of liveRef.current.spots) {
        let value = spot.kind === 'site' ? 0.8 : spot.kind === 'user' ? 0.6 : spot.used && spot.kind === 'node' ? 0.8 : 0;
        if (lit) value = lit.places.has(spot.id) ? 1 : 0;
        target.set(spot.id, value);
      }
      // The light fades to its new place over 180ms.
      const now = performance.now();
      const step = reducedMotion() ? 1 : Math.min(1, (now - (s.glowAt || now)) / 180);
      s.glowAt = now;
      let settling = false;
      for (const [id, value] of target) {
        const from = s.glow.get(id) ?? 0;
        const next = from + (value - from) * (step || 0.0001);
        s.glow.set(id, Math.abs(next - value) < 0.02 ? value : next);
        if (Math.abs(next - value) >= 0.02) settling = true;
      }
      for (const id of s.glow.keys()) {
        if (!target.has(id)) s.glow.delete(id);
      }
      if (settling) ask();
      else s.glowAt = 0;
      const radius = clamp(44, s.camera.k * 0.3, 120);
      return [...s.glow].filter(([id, value]) => value > 0.02 && s.positions.has(id)).map(([id, value]) => {
        const [x, y] = s.positions.get(id)!;
        return { r: radius, v: value, x, y };
      });
    }

    function dots(context: CanvasRenderingContext2D, ink: Ink, light: Lamp[]) {
      const { camera } = s;
      const { dpr, h, w } = s.size;
      const grid = gridFor(camera);
      const pitch = grid.step * camera.k;
      const radius = clamp(0.65, pitch * 0.155, 1.2);
      const levels = 12;
      const cell = Math.ceil((radius * 2 + 2) * dpr);
      const sprite = document.createElement('canvas');
      sprite.width = cell * (levels + 1);
      sprite.height = cell;
      const painter = sprite.getContext('2d')!;
      for (let level = 0; level <= levels; level++) {
        const alpha = (ink.dark ? 0.34 : 0.42) + ((ink.dark ? 0.6 : 0.46) * level) / levels;
        painter.fillStyle = `rgba(${ink.land},${alpha})`;
        painter.beginPath();
        painter.arc(cell * (level + 0.5), cell / 2, radius * dpr, 0, TAU);
        painter.fill();
      }
      const first = Math.max(0, Math.floor((NORTH - camera.y - h / 2 / camera.k) / grid.step));
      const last = Math.min(grid.rows - 1, Math.ceil((NORTH - camera.y + h / 2 / camera.k) / grid.step));
      const left = Math.max(0, Math.floor((camera.x - w / 2 / camera.k + Math.PI) / grid.step - 0.5));
      const right = Math.min(grid.columns - 1, Math.ceil((camera.x + w / 2 / camera.k + Math.PI) / grid.step - 0.5));
      context.setTransform(1, 0, 0, 1, 0, 0);
      for (let row = first; row <= last; row++) {
        const y = toY(NORTH - row * grid.step);
        const near = light.filter(lamp => Math.abs(lamp.y - y) < lamp.r);
        const top = Math.round(y * dpr - cell / 2);
        for (let column = left; column <= right; column++) {
          if (!landCell(grid, row, column)) continue;
          const x = toX((column + 0.5) * grid.step - Math.PI);
          let bright = 0;
          for (const lamp of near) {
            const distance = Math.hypot(lamp.x - x, lamp.y - y);
            if (distance < lamp.r) bright = Math.max(bright, lamp.v * (1 - distance / lamp.r) ** 1.4);
          }
          const level = Math.round(bright * levels);
          context.drawImage(sprite, cell * level, 0, cell, cell, Math.round(x * dpr - cell / 2), top, cell, cell);
        }
      }
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    // A label takes the first side that hides no other label or mark.
    function place() {
      const { focusID: me, labels: all, scene: lit, spots: list } = liveRef.current;
      // Labels keep clear of the panel and the bars below the view.
      const area = room();
      const sheet = phone() && liveRef.current.panelOpen;
      const bounds = { bottom: area.bottom + (sheet ? 16 : 40), right: area.right + 20 };
      const taken: [number, number, number, number][] = [];
      const shown = list.filter(spot => s.positions.has(spot.id));
      for (const spot of shown) {
        const [x, y] = s.positions.get(spot.id)!;
        if (!lit || lit.places.has(spot.id)) taken.push([x - 7, y - 7, x + 7, y + 7]);
      }
      const rank = (spot: Spot) =>
        (spot.id === me ? 400 : 0) + (lit?.places.has(spot.id) ? 200 : 0) + (spot.used ? 30 : 0);
      for (const spot of [...shown].sort((a, b) => rank(b) - rank(a))) {
        const mark = marksRef.current.get(spot.id);
        const label = mark?.lastElementChild as HTMLElement | null;
        if (!mark || !label) continue;
        const [x, y] = s.positions.get(spot.id)!;
        const visible = x > -16 && x < s.size.w + 16 && y > -16 && y < s.size.h + 16;
        mark.style.visibility = visible ? '' : 'hidden';
        mark.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
        const want = lit ? lit.places.has(spot.id) : all || spot.used || s.camera.k > 900;
        const must = rank(spot) >= 400;
        let side = -1;
        if (want && visible) {
          const width = label.offsetWidth;
          const height = label.offsetHeight;
          const options: [number, number][] = [
            [LABEL_GAP, -height / 2],
            [-LABEL_GAP - width, -height / 2],
            [-width / 2, LABEL_GAP],
            [-width / 2, -LABEL_GAP - height],
          ];
          const previous = s.sides.get(spot.id);
          const order = [0, 1, 2, 3];
          if (previous !== undefined) order.sort((a, b) => Number(b === previous) - Number(a === previous));
          let inside = -1;
          for (const index of order) {
            const [dx, dy] = options[index]!;
            const box: [number, number, number, number] = [x + dx, y + dy, x + dx + width, y + dy + height];
            const outside = box[0] < 4 || box[2] > bounds.right || box[1] < 4 || box[3] > bounds.bottom;
            const hit = taken.some(other =>
              box[0] < other[2] && box[2] > other[0] && box[1] < other[3] && box[3] > other[1]);
            if (!outside && inside < 0) inside = index;
            if (!outside && !hit) {
              side = index;
              break;
            }
          }
          // What is in focus keeps its name, over a neighbour's if it must, but never under the panel.
          if (side < 0 && must) side = inside < 0 ? order[0]! : inside;
          if (side >= 0) {
            const [dx, dy] = options[side]!;
            label.style.transform = `translate(${dx.toFixed(1)}px,${dy.toFixed(1)}px)`;
            taken.push([x + dx, y + dy, x + dx + width, y + dy + height]);
            s.sides.set(spot.id, side);
          }
        }
        label.style.opacity = side >= 0 ? '1' : '0';
      }
    }

    function paint() {
      s.frame = 0;
      const element = canvasRef.current;
      const context = element?.getContext('2d', { alpha: false });
      if (!element || !context || s.size.w === 0) return;
      // Lights are placed on the screen, so a view that moved lands them.
      const { camera, litAt } = s;
      if (litAt && (litAt.k !== camera.k || litAt.x !== camera.x || litAt.y !== camera.y || litAt.cut !== camera.cut)) {
        land(lightsRef.current);
        s.litAt = null;
      }
      const inkKey = String(liveRef.current.dark);
      if (!s.ink || s.inkKey !== inkKey) {
        s.ink = readInk(liveRef.current.dark);
        s.inkKey = inkKey;
      }
      const ink = s.ink;
      const { dpr, h, w } = s.size;
      if (!s.drag?.moved && !s.glide) hold(s.camera);
      settle();
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.fillStyle = `rgb(${ink.floor})`;
      context.fillRect(0, 0, w, h);
      // Light on the ground where traffic enters or leaves; neighbours share it instead of adding up.
      const light = lamps();
      for (const lamp of light) {
        if (lamp.x < -lamp.r || lamp.x > w + lamp.r || lamp.y < -lamp.r || lamp.y > h + lamp.r) continue;
        const crowd = light.reduce((sum, other) =>
          sum + other.v * Math.max(0, 1 - Math.hypot(other.x - lamp.x, other.y - lamp.y) / lamp.r), 0);
        const share = lamp.v / Math.max(1, crowd * 0.8);
        const gradient = context.createRadialGradient(lamp.x, lamp.y, 0, lamp.x, lamp.y, lamp.r);
        const stops = ink.dark ? DARK_GLOW : LIGHT_GLOW;
        for (const [at, alpha] of stops) gradient.addColorStop(at, `rgba(${ink.lit},${alpha * share})`);
        context.fillStyle = gradient;
        context.fillRect(lamp.x - lamp.r, lamp.y - lamp.r, 2 * lamp.r, 2 * lamp.r);
      }
      dots(context, ink, light.map(lamp => ({ ...lamp, r: lamp.r * 1.15 })));
      const { drawn: links, scene: lit, tracing } = liveRef.current;
      s.arcs = [];
      context.save();
      context.beginPath();
      context.rect(toX(-Math.PI), 0, TAU * s.camera.k, h);
      context.clip();
      context.lineCap = 'round';
      for (const pass of [false, true]) {
        for (const link of links) {
          const on = lit?.links.has(link.key) ?? false;
          if (on !== pass) continue;
          for (const [from, to] of runs(link.from, link.to)) {
            const middle = bend(from, to);
            const points: number[] = [];
            for (let step = 0; step <= 20; step++) points.push(...along(from, middle, to, step / 20));
            s.arcs.push({ key: link.key, points });
            let color = ink.line;
            let alpha = ink.dark ? 0.34 : 0.4;
            let width = 1.2 + link.load;
            if (on) {
              color = link.broken ? ink.bad : tracing ? ink.trace : ink.label;
              alpha = link.broken || tracing ? 0.95 : ink.dark ? 0.62 : 0.45;
              width = tracing ? 2 : 1.6 + link.load;
            } else if (lit) {
              alpha = 0.07;
            } else if (link.broken) {
              color = ink.bad;
              alpha = 0.75;
            }
            context.strokeStyle = `rgba(${color},${alpha})`;
            context.lineWidth = width;
            context.setLineDash(link.broken ? [3, 5] : []);
            context.beginPath();
            context.moveTo(...from);
            context.quadraticCurveTo(...middle, ...to);
            context.stroke();
          }
        }
      }
      context.setLineDash([]);
      context.restore();
      place();
    }

    function glideTo(target: Partial<Camera>) {
      cancelAnimationFrame(s.glide);
      const from = { ...s.camera };
      const to = hold({ ...s.camera, ...target });
      const far = Math.hypot(to.x - from.x, to.y - from.y) * from.k + Math.abs(Math.log(to.k / from.k)) * 300;
      if (far < 1 || reducedMotion()) {
        Object.assign(s.camera, to);
        s.glide = 0;
        ask();
        return;
      }
      const duration = clamp(200, 200 + far * 0.25, 400);
      const start = performance.now();
      const step = (now: number) => {
        const progress = ease(clamp(0, (now - start) / duration, 1));
        s.camera.k = from.k * (to.k / from.k) ** progress;
        s.camera.x = from.x + (to.x - from.x) * progress;
        s.camera.y = from.y + (to.y - from.y) * progress;
        s.camera.cut = to.cut;
        paint();
        s.glide = progress < 1 ? requestAnimationFrame(step) : 0;
        if (!s.glide) ask();
      };
      s.glide = requestAnimationFrame(step);
    }

    function zoomed(factor: number, x: number, y: number): Camera {
      const { camera } = s;
      const k = clamp(kMin(), camera.k * factor, kMax());
      const next = {
        ...camera, k,
        x: camera.x + (x - s.size.w / 2) * (1 / camera.k - 1 / k),
        y: camera.y - (y - s.size.h / 2) * (1 / camera.k - 1 / k),
      };
      return factor < 1 ? hold(next, true) : next;
    }

    function zoomAt(factor: number, x?: number, y?: number) {
      const area = room();
      const camera = zoomed(factor, x ?? (area.left + area.right) / 2, y ?? (area.top + area.bottom) / 2);
      if (x === undefined) {
        s.restore = null;
        glideTo(camera);
        return;
      }
      cancelAnimationFrame(s.glide);
      s.glide = 0;
      Object.assign(s.camera, camera);
      s.restore = null;
      ask();
    }

    // The whole world, cut where the network leaves the most room; a phone starts where most of it is.
    function whole(): Camera {
      const list = liveRef.current.spots.filter(spot => spot.kind !== 'site');
      const where = new Map(list.map(spot => [spot.id, spot.longitude]));
      const cut = cutFor(list.map(spot => spot.longitude), liveRef.current.drawn.flatMap((link) => {
        const from = where.get(link.from);
        const to = where.get(link.to);
        return from === undefined || to === undefined ? [] : [[from, to] as const];
      }));
      const fit = fitK();
      const [, dy] = middle();
      if (!phone() || list.length === 0) return { cut, k: fit, x: 0, y: MIDDLE + dy / fit };
      const k = Math.max(fit, ((s.size.h - 112) * 0.8) / (NORTH - SOUTH));
      const easts = list.map(spot => eastOf({ ...s.camera, cut }, spot.longitude));
      return { cut, k, x: easts.reduce((sum, each) => sum + each, 0) / easts.length, y: MIDDLE + dy / k };
    }

    // Move only when something in focus is out of sight, and no further than it takes; closing goes back.
    function look() {
      if (s.size.w === 0) return;
      const lit = liveRef.current.scene;
      if (!lit) {
        const back = s.restore;
        s.restore = null;
        glideTo(back ?? {});
        return;
      }
      const list = liveRef.current.spots.filter(spot => lit.places.has(spot.id));
      if (list.length === 0) return;
      // Room for the names beside the marks, and for marks spread apart around a shared place.
      const free = room();
      const area = { bottom: free.bottom - 24, left: free.left + 96, right: free.right - 96, top: free.top + 24 };
      const xs = list.map(spot => eastOf(s.camera, spot.longitude));
      const ys = list.map(spot => mercator(spot.latitude));
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const across = (area.right - area.left) / Math.max(0.02, x1 - x0);
      const k = clamp(kMin(), Math.min(across, (area.bottom - area.top) / Math.max(0.02, y1 - y0)), s.camera.k);
      const px = (u: number) => s.size.w / 2 + (u - s.camera.x) * k;
      const py = (y: number) => s.size.h / 2 - (y - s.camera.y) * k;
      const shift = (low: number, high: number, start: number, end: number) => {
        if (low < start) return low - start;
        return high > end ? high - end : 0;
      };
      const dx = shift(px(x0), px(x1), area.left, area.right);
      const dy = shift(py(y1), py(y0), area.top, area.bottom);
      if (!dx && !dy && k === s.camera.k) return;
      s.restore ??= { ...s.camera };
      glideTo({ k, x: s.camera.x + dx / k, y: s.camera.y - dy / k });
    }

    function resize(width: number, height: number) {
      const element = canvasRef.current;
      if (!element) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      s.size = { dpr, h: height, w: width };
      element.width = Math.round(width * dpr);
      element.height = Math.round(height * dpr);
      if (!s.placed && width > 0) {
        s.placed = true;
        Object.assign(s.camera, whole());
        // A focus that was there before the map had a size comes into sight now.
        look();
      }
      paint();
    }

    function nearArc(x: number, y: number): string | null {
      const lit = liveRef.current.scene;
      let best: string | null = null;
      let closest = 9;
      for (const arc of s.arcs) {
        if (arc.key.endsWith(`>${SITE}`) || (lit && !lit.links.has(arc.key))) continue;
        const points = arc.points;
        for (let index = 2; index < points.length; index += 2) {
          const x0 = points[index - 2]!;
          const y0 = points[index - 1]!;
          const dx = points[index]! - x0;
          const dy = points[index + 1]! - y0;
          const length = dx * dx + dy * dy;
          if (!length) continue;
          const t = clamp(0, ((x - x0) * dx + (y - y0) * dy) / length, 1);
          const distance = Math.hypot(x - x0 - dx * t, y - y0 - dy * t);
          if (distance < closest) {
            closest = distance;
            best = arc.key;
          }
        }
      }
      return best;
    }

    return { ask, glideTo, hold, look, nearArc, paint, resize, whole, zoomAt };
  }, []);

  useImperativeHandle(controls, () => ({
    home: () => {
      stateRef.current.restore = null;
      view.glideTo(view.whole());
    },
    zoomIn: () => view.zoomAt(1.6),
    zoomOut: () => view.zoomAt(1 / 1.6),
  }), [view]);

  useEffect(() => {
    const element = boxRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) view.resize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(element);
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const bounds = element.getBoundingClientRect();
      const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.002));
      view.zoomAt(factor, event.clientX - bounds.left, event.clientY - bounds.top);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    const s = stateRef.current;
    return () => {
      observer.disconnect();
      element.removeEventListener('wheel', wheel);
      cancelAnimationFrame(s.frame);
      cancelAnimationFrame(s.glide);
      s.frame = 0;
      s.glide = 0;
    };
  }, [view]);

  // A new layout of marks, theme or focus is drawn on the next frame; a new focus also brings it into sight.
  useEffect(() => view.ask(), [view, dark, drawn, labels, spots]);
  // Each reading with traffic sends its light along the line it was drawn on.
  useEffect(() => {
    const s = stateRef.current;
    const lights = newLights(model, seenRef.current, scene?.links ?? null);
    const layer = lightsRef.current;
    if (lights.length === 0 || s.drag || s.glide || !mayLight(layer)) return;
    for (const light of lights) {
      for (const arc of s.arcs) {
        if (arc.key !== light.key) continue;
        const points: [number, number][] = [];
        for (let index = 0; index < arc.points.length; index += 2) {
          points.push([arc.points[index]!, arc.points[index + 1]!]);
        }
        fly(layer, points, light, scene !== null);
      }
    }
    s.litAt = { ...s.camera };
  }, [model, scene]);
  useEffect(() => view.look(), [view, scene, panelOpen]);

  const pointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest('[data-spot]')) return;
    const s = stateRef.current;
    const bounds = event.currentTarget.getBoundingClientRect();
    const point: [number, number] = [event.clientX - bounds.left, event.clientY - bounds.top];
    if (s.drag) {
      s.drag.pointers.set(event.pointerId, point);
      const [a, b] = [...s.drag.pointers.values()];
      if (a && b) s.drag.pinch = Math.hypot(a[0] - b[0], a[1] - b[1]);
    } else {
      cancelAnimationFrame(s.glide);
      s.glide = 0;
      const pointers = new Map([[event.pointerId, point]]);
      s.drag = { camera: { ...s.camera }, moved: false, pointers, x: point[0], y: point[1] };
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const pointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const s = stateRef.current;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    const drag = s.drag;
    if (!drag) {
      if (!(event.target as Element).closest('[data-spot]')) event.currentTarget.style.cursor = view.nearArc(x, y) ? 'pointer' : '';
      return;
    }
    drag.pointers.set(event.pointerId, [x, y]);
    const [a, b] = [...drag.pointers.values()];
    if (a && b && drag.pinch) {
      const distance = Math.hypot(a[0] - b[0], a[1] - b[1]);
      view.zoomAt(distance / drag.pinch, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      drag.pinch = distance;
      drag.moved = true;
      return;
    }
    if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < 4) return;
    if (!drag.moved) event.currentTarget.style.cursor = 'grabbing';
    drag.moved = true;
    s.restore = null;
    s.camera.x = drag.camera.x - (x - drag.x) / s.camera.k;
    s.camera.y = drag.camera.y + (y - drag.y) / s.camera.k;
    s.camera = view.hold(s.camera);
    view.ask();
  };

  const pointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const s = stateRef.current;
    const drag = s.drag;
    if (!drag) return;
    drag.pointers.delete(event.pointerId);
    if (drag.pointers.size > 0) {
      drag.pinch = undefined;
      return;
    }
    s.drag = null;
    event.currentTarget.style.cursor = '';
    if (drag.moved) {
      view.ask();
      return;
    }
    const link = view.nearArc(drag.x, drag.y);
    onFocus(link ? { key: link, kind: 'link' } : null);
  };

  // The marks are one stop: the arrow keys move along them from west to east.
  const markKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-spot]')]
      .filter(button => button.closest<HTMLElement>('[data-mark]')?.style.visibility !== 'hidden')
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0 || buttons.length === 0) return;
    event.preventDefault();
    let next = index;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    else next = (index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
    buttons[next]!.focus();
  };

  const kindName = (kind: SpotKind) => t(`network.legend.${kind === 'offline' ? 'offline' : kind === 'user' ? 'users' : kind === 'site' ? 'destination' : 'nodes'}`);
  const current = focusID ?? spots[0]?.id;

  return (
    <div
      className='absolute inset-0 cursor-grab touch-none overflow-hidden bg-[var(--color-map-floor)] select-none'
      onPointerCancel={pointerUp}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      ref={boxRef}
    >
      <canvas aria-hidden='true' className='absolute inset-0 size-full' ref={canvasRef} />
      <div aria-hidden='true' className='pointer-events-none absolute inset-0 overflow-hidden' ref={lightsRef} />
      <div aria-label={t('network.map.marks')} className='pointer-events-none absolute inset-0' onKeyDown={markKeys} role='group'>
        {spots.map((spot) => {
          const lit = scene?.places.has(spot.id) ?? false;
          const dim = scene !== null && !lit;
          const me = spot.id === focusID;
          return (
            <div
              className={cn('absolute top-0 left-0 size-0 transition-opacity duration-200 ease-out', dim && 'opacity-20', (lit || me) && 'z-[2]')}
              data-mark=''
              key={spot.id}
              ref={(element) => {
                if (element) marksRef.current.set(spot.id, element);
                else marksRef.current.delete(spot.id);
              }}
            >
              <button
                aria-label={[spot.name, spot.city, kindName(spot.kind)].filter(Boolean).join(', ')}
                aria-pressed={me}
                className='group pointer-events-auto absolute -top-[13px] -left-[13px] grid size-[26px] cursor-pointer place-items-center rounded-full outline-none'
                data-spot={spot.id}
                onClick={() => {
                  if (spot.kind === 'site') return;
                  onFocus(me ? null : spot.kind === 'user' ? { id: spot.id, kind: 'user' } : { id: spot.id, kind: 'node' });
                }}
                tabIndex={spot.id === current ? 0 : -1}
                type='button'
              >
                <span
                  className={cn(
                    'block size-[9px] rounded-full shadow-[0_0_0_2.5px_var(--color-map-floor)] transition-transform duration-200 group-hover:scale-125',
                    'group-focus-visible:shadow-[0_0_0_2px_var(--color-map-floor),0_0_0_4px_var(--ring)]',
                    me && 'shadow-[0_0_0_2px_var(--color-map-floor),0_0_0_4px_var(--ring)]',
                    spot.kind === 'user' && 'size-[10px]',
                    spotColor[spot.kind],
                  )}
                />
              </button>
              <span
                className={cn(
                  'absolute top-0 left-0 flex h-[22px] items-center gap-2 rounded-full border px-2 text-xs whitespace-nowrap opacity-0 transition-opacity duration-150',
                  'border-[color-mix(in_oklab,var(--color-map-label)_13%,transparent)] bg-[color-mix(in_oklab,var(--color-map-floor)_84%,transparent)]',
                  'text-[color-mix(in_oklab,var(--color-map-label)_84%,transparent)]',
                  (lit || me) && 'border-[color-mix(in_oklab,var(--color-map-label)_30%,transparent)] text-[var(--color-map-label)]',
                )}
              >
                <b className={cn('max-w-48 truncate font-medium', spot.kind === 'site' && 'font-[family-name:var(--font-data)]')}>{spot.name}</b>
                {spot.city && (lit || me) ? <span className='text-muted-foreground'>{spot.city}</span> : null}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

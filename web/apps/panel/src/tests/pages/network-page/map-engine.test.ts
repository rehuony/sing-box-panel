import { expect, it, vi } from 'vitest';

import type { MapView } from '@/pages/network-page/map-engine';

import { placesOf } from '@/pages/network-page/map-marks';
import { createMapEngine } from '@/pages/network-page/map-engine';
import { miller, RAD } from '@/pages/network-page/map-projection';

it('centres mainland China until a node is located, keeping the map navigable', () => {
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const view: MapView = {
    aim: null, chosen: null, dark: false, lines: [], links: [], list: null, marks: [], named: false, names: true,
    onMove: vi.fn(), onScale: vi.fn(), onZoom: vi.fn(), panel: null, phone: false, places: [], scene: null, site: null,
  };
  const absent = { current: null };
  const map = createMapEngine({ current: view }, {
    box: absent, canvas: absent, foot: absent, lights: absent, list: absent, panel: absent,
    marks: { current: new Map() },
  }, absent);
  map.resize(1200, 700);
  const centre = () => map.grip(600, 350, 1);
  const home = centre();
  expect(home.ground).toEqual([104 * RAD, miller(35)]);
  const user = {
    city: 'London', latitude: 51.5, longitude: 0, spot: { id: 'phone', name: 'Phone', state: '', tone: 'user' as const },
  };
  const [site] = placesOf([{ ...user, spot: { id: 'site', name: 'site', state: '', tone: 'site' } }]);
  view.site = { id: 'site', places: [site!], radius: 7, spots: site!.spots, title: site!.city };
  view.aim = { lit: new Set(['site']), own: new Set(), whole: true };
  map.look();
  expect(centre().ground[0]).not.toBeCloseTo(home.ground[0]);
  view.site = null;
  view.aim = null;
  map.look();
  expect(centre().ground[0]).toBeCloseTo(home.ground[0]);
  view.places = placesOf([user]);
  map.start();
  expect(centre().ground[0]).toBeCloseTo(home.ground[0]);
  view.places = placesOf([user, { ...user, spot: { id: 'exit', name: 'Exit', state: '', tone: 'imported' } }]);
  map.start();
  expect(centre().ground[0]).toBeCloseTo(0);
  view.places = placesOf([user]);
  map.start();
  expect(centre()).toEqual(home);

  map.pan(100, 0);
  map.zoomBy(0.5);
  expect(centre().ground[0]).not.toBeCloseTo(home.ground[0]);
  expect(centre().scale).toBeLessThan(home.scale);
  map.goHome();
  expect(centre().ground[0]).toBeCloseTo(home.ground[0]);
  expect(centre().scale).toBeCloseTo(home.scale);

  view.phone = true;
  map.resize(350, 680);
  const phone = map.grip(175, 340, 1);
  expect(phone.ground).toEqual(home.ground);
  expect(phone.scale).toBeLessThan(home.scale);
});

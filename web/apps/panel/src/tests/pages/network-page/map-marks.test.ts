import { describe, expect, it } from 'vitest';

import type { Tone } from '@/pages/network-page/map-marks';

import { MAX_SCALE } from '@/pages/network-page/map-projection';
import { gather, placesOf } from '@/pages/network-page/map-marks';

function standing(id: string, tone: Tone, city: string, latitude: number, longitude: number) {
  return { city, latitude, longitude, spot: { id, name: id, state: '', tone } };
}

describe('marks of the map', () => {
  it('can separate Hong Kong and Shenzhen while keeping coincident nodes together', () => {
    const places = placesOf([
      standing('hk-1', 'ok', 'Hong Kong', 22.32, 114.17),
      standing('hk-2', 'off', 'Hong Kong', 22.32, 114.17),
      standing('laptop', 'user', 'Shenzhen', 22.54, 114.06),
    ]);
    expect(gather(places, 700)).toHaveLength(1);
    expect(gather(places, MAX_SCALE).map(group => group.map(place => place.city)))
      .toEqual([['Hong Kong'], ['Shenzhen']]);
  });

  it('shares one mark at a place and among places that would touch, and parts those up close', () => {
    const places = placesOf([
      standing('fiji', 'ok', 'Suva', -18.1, 178.4), standing('osaka', 'ok', 'Osaka', 34.7, 135.5),
      standing('phone', 'user', 'Tokyo', 35.7, 139.7), standing('tokyo-1', 'ok', 'Tokyo', 35.7, 139.7),
      standing('samoa', 'ok', 'Apia', -13.8, -171.8), standing('tokyo-2', 'off', 'Tokyo', 35.7, 139.7),
    ]);
    const cities = (k: number) => gather(places, k).map(group => group.map(place => place.city));

    expect(places.find(place => place.city === 'Tokyo')!.spots.map(spot => spot.id)).toEqual(['tokyo-2', 'tokyo-1', 'phone']);
    // The place with the most nodes leads, and the sheet's edge at the date line keeps nothing apart.
    expect(cities(100)).toEqual([['Tokyo', 'Osaka'], ['Apia', 'Suva']]);
    expect(cities(800)).toEqual([['Tokyo'], ['Apia'], ['Suva'], ['Osaka']]);
  });
});

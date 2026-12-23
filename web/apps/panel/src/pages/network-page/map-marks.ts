import { miller, RAD, turn } from './map-projection';

/**
 * What a mark says of what it stands for, the worst first. An offline node
 * and an imported one tell the panel nothing of themselves, so they are hollow.
 */
export const TONES = ['down', 'off', 'warn', 'ok', 'imported', 'user', 'site'] as const;
export type Tone = typeof TONES[number];
export const isHollow = (tone: Tone) => tone === 'off' || tone === 'imported';

/** The word the legend has for each. */
export const TONE_WORD: Record<Tone, string> = {
  down: 'network.legend.failed',
  imported: 'network.legend.imported',
  off: 'network.legend.offline',
  ok: 'network.legend.healthy',
  site: 'network.legend.destination',
  user: 'network.legend.users',
  warn: 'network.legend.attention',
};

/** A node, a user, or where a traced address is. */
export interface Spot {
  id: string;
  tone: Tone;
  name: string;
  /** Its state in a few words; empty for a node that is well. */
  state: string;
}

/** All that stands at one point of the map. */
export interface Place {
  id: string;
  /** The city, or the country; empty where neither is known. */
  city: string;
  /** The worst first. */
  spots: Spot[];
  /** How far up the sheet it lies. */
  height: number;
  longitude: number;
}

/** What the map draws: one place, or several that would touch at this zoom, standing at the first of them. */
export interface Mark {
  /** Its first place's. */
  id: string;
  /** The worst first. */
  spots: Spot[];
  title: string;
  radius: number;
  places: readonly Place[];
}

export const worstFirst = (a: Spot, b: Spot) => TONES.indexOf(a.tone) - TONES.indexOf(b.tone);

/** The places of what is known to stand somewhere, those at one point together. */
export function placesOf(
  located: readonly { city: string; latitude: number; longitude: number; spot: Spot }[],
): Place[] {
  const places = new Map<string, Place>();
  for (const { city, latitude, longitude, spot } of located) {
    const id = `${latitude},${longitude}`;
    const place = places.get(id);
    if (place) place.spots.push(spot);
    else places.set(id, { city, height: miller(latitude), id, longitude, spots: [spot] });
  }
  for (const place of places.values()) place.spots.sort(worstFirst);
  return [...places.values()];
}

/** How far a mark reaches from its middle: a dot on its plate for one, a ring that grows with its number for more. */
export const reachOf = (count: number) => (count === 1 ? 7 : Math.min(22, 10 + 2 * Math.sqrt(count)));

/** The least two marks stand apart, and the most that two of the widest may ask for. */
const LEAST = 26;
const MOST = 2 * reachOf(Number.POSITIVE_INFINITY) + 3;

const nodesAt = (place: Place) => place.spots.filter(spot => spot.tone !== 'user').length;
/** The place with the most nodes first, so what is merged stands where most of it is. */
function heavier(a: Place, b: Place) {
  return nodesAt(b) - nodesAt(a) || b.spots.length - a.spots.length || (a.id < b.id ? -1 : 1);
}

/**
 * The places that share a mark at a scale of k pixels a radian, each group
 * with the place it stands at first. The pair that overlaps most merges
 * first, until no two touch; without a scale every place stands alone.
 */
export function gather(places: readonly Place[], k: number | null): Place[][] {
  const groups = [...places].sort(heavier).map(place => [place]);
  if (k === null) return groups;
  const counts = groups.map(([head]) => head!.spots.length);
  // A group stands at its first place whatever joins it, so how far apart two are never changes.
  const pairs: { apart: number; from: number; into: number }[] = [];
  for (let into = 0; into < groups.length; into++) {
    for (let from = into + 1; from < groups.length; from++) {
      const [a, b] = [groups[into]![0]!, groups[from]![0]!];
      const apart = Math.hypot(turn((a.longitude - b.longitude) * RAD), a.height - b.height) * k;
      if (apart < MOST) pairs.push({ apart, from, into });
    }
  }
  for (;;) {
    let next: typeof pairs[number] | undefined;
    let over = 0;
    for (const pair of pairs) {
      if (groups[pair.into]!.length === 0 || groups[pair.from]!.length === 0) continue;
      const room = pair.apart - Math.max(LEAST, reachOf(counts[pair.into]!) + reachOf(counts[pair.from]!) + 3);
      if (room >= over) continue;
      over = room;
      next = pair;
    }
    if (!next) break;
    groups[next.into]!.push(...groups[next.from]!);
    counts[next.into]! += counts[next.from]!;
    groups[next.from] = [];
  }
  return groups.filter(group => group.length > 0).map(group => group.sort(heavier));
}

/** Which places are together, to tell whether a zoom changed that. */
export function signatureOf(groups: readonly (readonly Place[])[]) {
  return groups.map(group => group.map(place => place.id).join('+')).join('|');
}

/** The cities a mark stands for, each once. */
export const citiesOf = (places: readonly Place[]) => [...new Set(places.map(place => place.city).filter(Boolean))];

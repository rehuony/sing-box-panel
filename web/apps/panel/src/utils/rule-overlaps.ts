import type { RuleLine } from '@/api/api-client';

/** A match a set holds, with where it came from: its own lines, or a list it names. */
export interface Entry {
  value: string;
  /** The list it came from; its own lines have none. */
  source: string;
  kind: Exclude<RuleLine['kind'], 'list'>;
}

/** Where a set's own lines come from, as a source. */
export const OWN = '';

/** An address range as a family, a start and a prefix length. */
interface Net {
  v6: boolean;
  bits: number;
  start: bigint;
}

function parseV4(text: string): bigint | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    value = (value << 8n) | BigInt(part);
  }
  return value;
}

function parseV6(text: string): bigint | null {
  if (!/^[0-9a-f:.]+$/i.test(text)) return null;
  let head = text;
  let tail = '';
  const split = text.indexOf('::');
  if (split >= 0) {
    head = text.slice(0, split);
    tail = text.slice(split + 2);
    if (tail.includes('::')) return null;
  }
  const words = (part: string): number[] | null => {
    if (!part) return [];
    const out: number[] = [];
    const pieces = part.split(':');
    for (let index = 0; index < pieces.length; index++) {
      const piece = pieces[index]!;
      if (piece.includes('.')) {
        const v4 = index === pieces.length - 1 ? parseV4(piece) : null;
        if (v4 === null) return null;
        out.push(Number(v4 >> 16n), Number(v4 & 0xFFFFn));
      } else if (/^[0-9a-f]{1,4}$/i.test(piece)) {
        out.push(Number.parseInt(piece, 16));
      } else {
        return null;
      }
    }
    return out;
  };
  const front = words(head);
  const back = words(tail);
  if (!front || !back) return null;
  const missing = 8 - front.length - back.length;
  if (split >= 0 ? missing < 1 : missing !== 0) return null;
  let value = 0n;
  for (const word of [...front, ...Array.from<number>({ length: missing }).fill(0), ...back]) {
    value = (value << 16n) | BigInt(word);
  }
  return value;
}

/** A range as written, an address alone being its own range; null when it reads as neither. */
export function readNet(text: string): Net | null {
  const [address = '', length] = text.split('/');
  const v4 = parseV4(address);
  const value = v4 ?? parseV6(address);
  if (value === null) return null;
  const v6 = v4 === null;
  const width = v6 ? 128 : 32;
  const bits = length === undefined ? width : Number(length);
  if (!Number.isInteger(bits) || bits < 0 || bits > width) return null;
  return { v6, start: masked(value, bits, width), bits };
}

function masked(value: bigint, bits: number, width: number): bigint {
  const host = BigInt(width - bits);
  return (value >> host) << host;
}

function containsNet(outer: Net, inner: Net): boolean {
  return outer.v6 === inner.v6 && outer.bits <= inner.bits
    && masked(inner.start, outer.bits, outer.v6 ? 128 : 32) === outer.start;
}

/** The domain itself and every parent that a suffix could match. */
function parents(domain: string): string[] {
  const names = [domain];
  for (let at = domain.indexOf('.'); at >= 0; at = domain.indexOf('.', at + 1)) names.push(domain.slice(at + 1));
  return names;
}

/** Compute the search keys once for all the sources compared with this entry. */
function lookup(entry: Entry, source?: Bucket) {
  const names = entry.kind === 'domain' || entry.kind === 'domain_suffix' ? parents(entry.value) : [];
  const net = entry.kind === 'ip_cidr' ? source?.addresses.get(entry) ?? readNet(entry.value) : null;
  return { entry, names, net };
}

type Lookup = ReturnType<typeof lookup>;

/**
 * The matches of one source, indexed so a match can ask what in it covers
 * it, and what it covers, without reading every match.
 */
export class Bucket {
  readonly entries: Entry[];
  private readonly domains = new Set<string>();
  private readonly suffixes = new Set<string>();
  private readonly keywords: string[] = [];
  /** Every name a domain or suffix match stands under. */
  private readonly under = new Set<string>();
  /** Address entries in source order, for search and comparison. */
  readonly addresses = new Map<Entry, Net>();
  /** Only the prefix lengths present in each family can cover another range. */
  private readonly prefixes = { v4: new Map<number, Set<bigint>>(), v6: new Map<number, Set<bigint>>() };
  private readonly nets: { v4: Net[]; v6: Net[] } = { v4: [], v6: [] };

  constructor(entries: Entry[]) {
    this.entries = entries;
    for (const entry of entries) {
      switch (entry.kind) {
        case 'domain':
        case 'domain_suffix':
          (entry.kind === 'domain' ? this.domains : this.suffixes).add(entry.value);
          for (const name of parents(entry.value)) this.under.add(name);
          break;
        case 'domain_keyword':
          this.keywords.push(entry.value);
          break;
        case 'ip_cidr': {
          const net = readNet(entry.value);
          if (!net) break;
          this.addresses.set(entry, net);
          const prefixes = net.v6 ? this.prefixes.v6 : this.prefixes.v4;
          let starts = prefixes.get(net.bits);
          if (!starts) {
            starts = new Set();
            prefixes.set(net.bits, starts);
          }
          starts.add(net.start);
          (net.v6 ? this.nets.v6 : this.nets.v4).push(net);
          break;
        }
      }
    }
    const order = (a: Net, b: Net) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.bits - b.bits);
    this.nets.v4.sort(order);
    this.nets.v6.sort(order);
  }

  /** A whole list can be skipped when it holds only unrelated kinds of matches. */
  canOverlap(other: Bucket): boolean {
    return (!!(this.under.size || this.keywords.length) && !!(other.under.size || other.keywords.length))
      || (this.nets.v4.length > 0 && other.nets.v4.length > 0)
      || (this.nets.v6.length > 0 && other.nets.v6.length > 0);
  }

  /** Whether a match here takes all that this entry does. */
  covers({ entry, names, net }: Lookup): boolean {
    if (entry.kind === 'ip_cidr') {
      if (!net) return false;
      const prefixes = net.v6 ? this.prefixes.v6 : this.prefixes.v4;
      const width = net.v6 ? 128 : 32;
      for (const [bits, starts] of prefixes) {
        if (bits <= net.bits && starts.has(masked(net.start, bits, width))) return true;
      }
      return false;
    }
    for (const word of this.keywords) {
      if (entry.value.includes(word)) return true;
    }
    if (entry.kind === 'domain' && this.domains.has(entry.value)) return true;
    if (this.suffixes.size === 0) return false;
    for (const name of names) {
      if (this.suffixes.has(name)) return true;
    }
    return false;
  }

  /** Whether this entry takes something a match here does. */
  takesFrom({ entry, net }: Lookup): boolean {
    switch (entry.kind) {
      case 'domain':
        return this.domains.has(entry.value);
      case 'domain_suffix':
        return this.under.has(entry.value);
      case 'domain_keyword':
        return this.entries.some(each => each.kind !== 'ip_cidr' && each.value.includes(entry.value));
      case 'ip_cidr': {
        if (!net) return false;
        const nets = net.v6 ? this.nets.v6 : this.nets.v4;
        if (!nets.length) return false;
        const end = net.start + (1n << BigInt((net.v6 ? 128 : 32) - net.bits));
        let low = 0;
        let high = nets.length;
        while (low < high) {
          const middle = (low + high) >> 1;
          if (nets[middle]!.start < net.start) low = middle + 1;
          else high = middle;
        }
        for (let index = low; index < nets.length && nets[index]!.start < end; index++) {
          if (nets[index]!.bits >= net.bits) return true;
        }
        return false;
      }
    }
  }

  /** Yield in source order, even when only the first few results will be displayed. */
  * hits(target: ReturnType<typeof readTarget>, word: string): Iterable<Entry> {
    if (target?.address) {
      for (const [entry, net] of this.addresses) {
        if (containsNet(net, target.address)) yield entry;
      }
      return;
    }
    for (const entry of this.entries) {
      if (!target) {
        if (entry.value.includes(word)) yield entry;
        continue;
      }
      const domain = target.domain!;
      if ((entry.kind === 'domain' && entry.value === domain)
        || (entry.kind === 'domain_suffix' && (domain === entry.value || domain.endsWith(`.${entry.value}`)))
        || (entry.kind === 'domain_keyword' && domain.includes(entry.value))) {
        yield entry;
      }
    }
  }
}

/** A set's matches, from its own lines and the lists it names in order. */
export interface SetMatches {
  key: string;
  /** The set's own lines, then each list it names. */
  buckets: { source: string; bucket: Bucket }[];
}

/** Resolve a shared row only on navigation. Prefer an exact match even in a later source. */
export function findOverlap(row: Entry, other: SetMatches): Entry | undefined {
  const query = lookup(row);
  let first: Bucket | undefined;
  for (const { bucket } of other.buckets) {
    if (!bucket.covers(query) && !bucket.takesFrom(query)) continue;
    const exact = bucket.entries.find(entry => entry.kind === row.kind && entry.value === row.value);
    if (exact) return exact;
    first ??= bucket;
  }
  if (!first) return;
  if (row.kind === 'ip_cidr') {
    // The bucket matched this range. Compare each candidate once, without walking all its parent prefixes.
    const net = query.net!;
    for (const [entry, candidate] of first.addresses) {
      if (containsNet(net, candidate) || containsNet(candidate, net)) return entry;
    }
    return;
  }
  const single = new Bucket([row]);
  return first.entries.find((entry) => {
    if (entry.kind === 'ip_cidr') return false;
    const candidate = lookup(entry);
    return single.covers(candidate) || single.takesFrom(candidate);
  });
}

/**
 * One match of a set as the set's view shows it: which other sets share it,
 * and whether another of its sources repeats it.
 */
export interface EntryRow extends Entry {
  /** The other sets that cover it or that it covers, by key. */
  also?: string[];
  /** Another source of the same set that covers it. */
  repeat?: string;
}

export interface SetAnalysis {
  rows: EntryRow[];
  /** For each other set, how many of these matches it shares. */
  shared: Map<string, number>;
}

/** Compares one set's matches with its own other sources and with every other set. */
function analyse(set: SetMatches, others: readonly SetMatches[]): SetAnalysis {
  const shared = new Map<string, number>();
  const rows: EntryRow[] = [];
  for (const { bucket, source } of set.buckets) {
    const compared = others.map(({ key, buckets }) => ({
      key, buckets: buckets.filter(each => bucket.canOverlap(each.bucket)),
    })).filter(other => other.buckets.length);
    const siblings = set.buckets.filter(each => each.source !== source && bucket.canOverlap(each.bucket));
    for (const entry of bucket.entries) {
      const query = lookup(entry, bucket);
      let also: string[] | undefined;
      for (const { key, buckets } of compared) {
        for (const each of buckets) {
          if (!each.bucket.covers(query) && !each.bucket.takesFrom(query)) continue;
          (also ??= []).push(key);
          shared.set(key, (shared.get(key) ?? 0) + 1);
          break;
        }
      }
      const repeat = siblings.find(each => each.bucket.covers(query))?.source;
      // Most rows do not overlap. Keep the original entries for those rows.
      rows.push(also || repeat !== undefined ? { ...entry, also, repeat } : entry);
    }
  }
  return { rows, shared };
}

/** Reuse visited sets only within the same snapshot of drafts and downloaded lists. */
export function analysesFor(matches: ReadonlyMap<string, SetMatches>) {
  const visited = new Map<string, SetAnalysis>();
  return (key: string) => {
    const set = matches.get(key);
    if (!set) return null;
    let result = visited.get(key);
    if (!result) {
      result = analyse(set, [...matches.values()].filter(other => other !== set));
      visited.set(key, result);
    }
    return result;
  };
}

/** How many of one set's matches an earlier set already takes. */
export function shadowed(set: SetMatches, earlier: SetMatches): number {
  let count = 0;
  for (const { bucket } of set.buckets) {
    const compared = earlier.buckets.filter(each => bucket.canOverlap(each.bucket));
    if (!compared.length) continue;
    for (const entry of bucket.entries) {
      const query = lookup(entry, bucket);
      if (compared.some(each => each.bucket.covers(query))) count++;
    }
  }
  return count;
}

/** A domain or an address typed to find what holds it; null for anything else. */
export function readTarget(text: string): { domain?: string; address?: Net } | null {
  const host = text.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '').replace(/^\[(.+)\](?::\d+)?$/, '$1').replace(/^([^:]+):\d+$/, '$1');
  const address = readNet(host);
  if (address && !host.includes('/')) return { address };
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) ? { domain: host } : null;
}

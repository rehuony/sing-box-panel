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

function netKey(v6: boolean, start: bigint, bits: number): string {
  return `${v6 ? 6 : 4}:${start}/${bits}`;
}

/** The names a domain stands under: itself, then each parent, as a suffix would match it. */
function parents(domain: string): string[] {
  const out = [domain];
  for (let at = domain.indexOf('.'); at >= 0; at = domain.indexOf('.', at + 1)) out.push(domain.slice(at + 1));
  return out;
}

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
  private readonly netKeys = new Set<string>();
  /** Ranges by family, sorted by start. */
  private readonly nets: { v4: Net[]; v6: Net[] } = { v4: [], v6: [] };

  constructor(entries: Entry[]) {
    this.entries = entries;
    for (const entry of entries) {
      switch (entry.kind) {
        case 'domain':
          this.domains.add(entry.value);
          for (const name of parents(entry.value)) this.under.add(name);
          break;
        case 'domain_suffix':
          this.suffixes.add(entry.value);
          for (const name of parents(entry.value)) this.under.add(name);
          break;
        case 'domain_keyword':
          this.keywords.push(entry.value);
          break;
        case 'ip_cidr': {
          const net = readNet(entry.value);
          if (!net) break;
          this.netKeys.add(netKey(net.v6, net.start, net.bits));
          (net.v6 ? this.nets.v6 : this.nets.v4).push(net);
          break;
        }
      }
    }
    const order = (a: Net, b: Net) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.bits - b.bits);
    this.nets.v4.sort(order);
    this.nets.v6.sort(order);
  }

  /** Whether a match here takes all that this entry does. */
  covers(entry: Entry): boolean {
    if (entry.kind === 'ip_cidr') {
      const net = readNet(entry.value);
      if (!net || this.netKeys.size === 0) return false;
      const width = net.v6 ? 128 : 32;
      for (let bits = net.bits; bits >= 0; bits--) {
        if (this.netKeys.has(netKey(net.v6, masked(net.start, bits, width), bits))) return true;
      }
      return false;
    }
    if (this.keywords.some(word => entry.value.includes(word))) return true;
    if (entry.kind === 'domain_keyword') return false;
    if (entry.kind === 'domain' && this.domains.has(entry.value)) return true;
    return parents(entry.value).some(name => this.suffixes.has(name));
  }

  /** Whether this entry takes something a match here does. */
  takesFrom(entry: Entry): boolean {
    switch (entry.kind) {
      case 'domain':
        return this.domains.has(entry.value);
      case 'domain_suffix':
        return this.under.has(entry.value);
      case 'domain_keyword':
        return this.entries.some(each => each.kind !== 'ip_cidr' && each.value.includes(entry.value));
      case 'ip_cidr': {
        const net = readNet(entry.value);
        if (!net) return false;
        const nets = net.v6 ? this.nets.v6 : this.nets.v4;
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

  /** The matches here a domain or an address hits. */
  hits(target: { domain?: string; address?: Net }): Entry[] {
    const out: Entry[] = [];
    for (const entry of this.entries) {
      if (target.address) {
        if (entry.kind !== 'ip_cidr') continue;
        const net = readNet(entry.value);
        if (net && containsNet(net, target.address)) out.push(entry);
        continue;
      }
      const domain = target.domain!;
      if ((entry.kind === 'domain' && entry.value === domain)
        || (entry.kind === 'domain_suffix' && (domain === entry.value || domain.endsWith(`.${entry.value}`)))
        || (entry.kind === 'domain_keyword' && domain.includes(entry.value))) {
        out.push(entry);
      }
    }
    return out;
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
  let first: Bucket | undefined;
  for (const { bucket } of other.buckets) {
    if (!bucket.covers(row) && !bucket.takesFrom(row)) continue;
    const exact = bucket.entries.find(entry => entry.kind === row.kind && entry.value === row.value);
    if (exact) return exact;
    first ??= bucket;
  }
  if (!first) return;
  if (row.kind === 'ip_cidr') {
    // The bucket matched this range. Compare each candidate once, without walking all its parent prefixes.
    const net = readNet(row.value)!;
    return first.entries.find((entry) => {
      if (entry.kind !== 'ip_cidr') return false;
      const candidate = readNet(entry.value);
      return candidate && (containsNet(net, candidate) || containsNet(candidate, net));
    });
  }
  const single = new Bucket([row]);
  return first.entries.find(entry => entry.kind !== 'ip_cidr' && (single.covers(entry) || single.takesFrom(entry)));
}

/**
 * One match of a set as the set's view shows it: which other sets share it,
 * and whether another of its sources repeats it.
 */
export interface EntryRow extends Entry {
  /** The other sets that cover it or that it covers, by key. */
  also: string[];
  /** Another source of the same set that covers it. */
  repeat: string | null;
}

export interface SetAnalysis {
  rows: EntryRow[];
  /** For each other set, how many of these matches it shares. */
  shared: Map<string, number>;
}

/** Compares one set's matches with its own other sources and with every other set. */
export function analyse(set: SetMatches, others: readonly SetMatches[]): SetAnalysis {
  const shared = new Map<string, number>();
  const rows: EntryRow[] = [];
  for (const { bucket, source } of set.buckets) {
    for (const entry of bucket.entries) {
      const also: string[] = [];
      for (const other of others) {
        if (other.buckets.some(each => each.bucket.covers(entry) || each.bucket.takesFrom(entry))) {
          also.push(other.key);
          shared.set(other.key, (shared.get(other.key) ?? 0) + 1);
        }
      }
      const repeat = set.buckets.find(each => each.source !== source && each.bucket.covers(entry))?.source ?? null;
      rows.push({ ...entry, also, repeat });
    }
  }
  return { rows, shared };
}

/** How many of one set's matches an earlier set already takes. */
export function shadowed(set: SetMatches, earlier: SetMatches): number {
  let count = 0;
  for (const { bucket } of set.buckets) {
    for (const entry of bucket.entries) {
      if (earlier.buckets.some(each => each.bucket.covers(entry))) count++;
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

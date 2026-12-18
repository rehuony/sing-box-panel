import type { RuleLine } from '@/api/api-client';

export type LineKind = RuleLine['kind'];

/** The kinds in the order a set's lines are written. */
export const LINE_KINDS: readonly LineKind[] = ['domain', 'domain_suffix', 'domain_keyword', 'ip_cidr', 'list'];

const classicKinds: Record<string, LineKind> = {
  'DOMAIN': 'domain',
  'HOST': 'domain',
  'DOMAIN-SUFFIX': 'domain_suffix',
  'HOST-SUFFIX': 'domain_suffix',
  'DOMAIN-KEYWORD': 'domain_keyword',
  'HOST-KEYWORD': 'domain_keyword',
  'IP-CIDR': 'ip_cidr',
  'IP-CIDR6': 'ip_cidr',
  'IP6-CIDR': 'ip_cidr',
};

/** A line as a classic rule line: the type, then the value; a remote list is `RULE-SET,source`. */
export function lineText(line: RuleLine): string {
  switch (line.kind) {
    case 'domain': return `DOMAIN,${line.value}`;
    case 'domain_suffix': return `DOMAIN-SUFFIX,${line.value}`;
    case 'domain_keyword': return `DOMAIN-KEYWORD,${line.value}`;
    case 'ip_cidr': return `${line.value.includes(':') ? 'IP-CIDR6' : 'IP-CIDR'},${line.value}`;
    case 'list': return `RULE-SET,${line.value}`;
  }
}

/** Two lines are the same when their kind and value are. */
export function lineKey(line: RuleLine): string {
  return `${line.kind}:${line.value}`;
}

/** An ASCII domain, an internationalized one turned into its xn-- form, or null. */
function domain(value: string): string | null {
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253 || /[\s/:@,"=]/.test(host)) return null;
  let ascii = host;
  if (/[^\x20-\x7E]/.test(host)) {
    try {
      ascii = new URL(`http://${host}/`).hostname;
    } catch {
      return null;
    }
  }
  return /^[a-z0-9_.-]+$/.test(ascii) && !ascii.startsWith('.') && !ascii.includes('..') ? ascii : null;
}

function keyword(value: string): string | null {
  const word = value.trim().toLowerCase();
  return /^[a-z0-9_.-]{1,253}$/.test(word) ? word : null;
}

const ipv4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/** An address or a prefix, an address alone becoming its own range. */
function range(value: string): string | null {
  const [address = '', length, extra] = value.trim().toLowerCase().split('/');
  if (extra !== undefined) return null;
  const v4 = ipv4.test(address);
  const v6 = !v4 && address.includes(':') && /^[0-9a-f:.]+$/.test(address) && URL.canParse(`http://[${address}]/`);
  if (!v4 && !v6) return null;
  const bits = v4 ? 32 : 128;
  if (length !== undefined && !(/^\d{1,3}$/.test(length) && Number(length) <= bits)) return null;
  return `${address}/${length ?? bits}`;
}

/** A list source: geosite:<name>, geoip:<name> or an http(s) link. */
function listSource(value: string): string | null {
  const text = value.trim();
  const named = /^(geosite|geoip):([a-z0-9][\w!@.-]{0,127})$/i.exec(text);
  if (named) return `${named[1]!.toLowerCase()}:${named[2]!.toLowerCase()}`;
  try {
    const url = new URL(text);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && text.length <= 2048 && !/[\s,]/.test(text) ? text : null;
  } catch {
    return null;
  }
}

/**
 * Reads one line of pasted text into a rule line: a classic rule (DOMAIN,
 * DOMAIN-SUFFIX, DOMAIN-KEYWORD, IP-CIDR, RULE-SET, GEOSITE, GEOIP), a list
 * source, a link, an address or range, a domain with a `+.`, `*.` or `.`
 * prefix for its subdomains, or a bare domain, which takes its subdomains
 * too. A YAML list marker and quotes around the line are removed; blank
 * lines and comments read as nothing, and a line that is none of these as
 * null.
 */
export function readLine(raw: string): RuleLine | 'blank' | null {
  let text = raw.trim().replace(/^-\s+/, '');
  if (text.length > 1 && (text[0] === '"' || text[0] === '\'') && text.at(-1) === text[0]) text = text.slice(1, -1).trim();
  if (!text || text.startsWith('#') || text.startsWith('//')) return 'blank';
  const fields = text.split(',').map(field => field.trim());
  const type = fields[0]!.toUpperCase();
  const make = (kind: LineKind, value: string | null): RuleLine | null => value === null ? null : { kind, value };
  if (fields.length > 1) {
    if (Object.hasOwn(classicKinds, type)) {
      const kind = classicKinds[type]!;
      const value = fields[1] ?? '';
      if (kind === 'ip_cidr') return make(kind, range(value));
      return make(kind, kind === 'domain_keyword' ? keyword(value) : domain(value.replace(/^\./, '')));
    }
    if (type === 'GEOSITE' || type === 'GEOIP') return make('list', listSource(`${type.toLowerCase()}:${fields[1] ?? ''}`));
    if (type === 'RULE-SET') {
      const link = fields.slice(1).find(field => /^https?:\/\//i.test(field)) ?? fields[1] ?? '';
      return make('list', listSource(link));
    }
    return null;
  }
  const prefixed = /^(full|domain|keyword):(.+)$/i.exec(text);
  if (prefixed) {
    const kind = { full: 'domain', domain: 'domain_suffix', keyword: 'domain_keyword' }[prefixed[1]!.toLowerCase()] as LineKind;
    return make(kind, kind === 'domain_keyword' ? keyword(prefixed[2]!) : domain(prefixed[2]!));
  }
  if (/^(?:geosite|geoip):/i.test(text) || /^https?:\/\//i.test(text)) return make('list', listSource(text));
  const address = range(text);
  if (address) return { kind: 'ip_cidr', value: address };
  const suffix = /^(?:\+|\*)?\.(.+)$/.exec(text);
  if (suffix) return make('domain_suffix', domain(suffix[1]!));
  if (text.includes('.')) return make('domain_suffix', domain(text));
  return make('domain_keyword', keyword(text));
}

export interface ReadLines {
  lines: RuleLine[];
  /** The lines, counted from 1, that are not a rule line. */
  refused: number[];
}

/** Reads pasted text, one rule line per line; a repeated line is kept once. */
export function readLines(text: string): ReadLines {
  const lines: RuleLine[] = [];
  const refused: number[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = readLine(raw);
    if (line === 'blank') return;
    if (line === null) {
      refused.push(index + 1);
      return;
    }
    if (seen.has(lineKey(line))) return;
    seen.add(lineKey(line));
    lines.push(line);
  });
  return { lines, refused };
}

/** Whether a search names a domain or an address, which the rules can be asked about. */
export function matchTarget(search: string): string | null {
  const text = search.trim().toLowerCase();
  if (!text || /\s/.test(text)) return null;
  if (ipv4.test(text) || (text.includes(':') && URL.canParse(`http://[${text}]/`))) return text;
  const host = domain(text);
  return host && host.includes('.') && /[a-z]/.test(host.split('.').at(-1)!) ? host : null;
}

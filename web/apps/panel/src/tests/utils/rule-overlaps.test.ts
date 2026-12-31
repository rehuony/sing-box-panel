import { describe, expect, it } from 'vitest';

import type { Entry } from '@/utils/rule-overlaps';

import { analysesFor, Bucket, findOverlap, OWN, shadowed } from '@/utils/rule-overlaps';

describe('overlap navigation', () => {
  const domain: Entry = { kind: 'domain', value: 'api.example.org', source: OWN };
  const suffix: Entry = { kind: 'domain_suffix', value: 'example.org', source: OWN };
  const keyword: Entry = { kind: 'domain_keyword', value: 'example', source: OWN };
  const network: Entry = { kind: 'ip_cidr', value: '2001:db8::/32', source: OWN };
  const subnet: Entry = { kind: 'ip_cidr', value: '2001:db8:1::/48', source: OWN };

  it('reuses only the current snapshot and keeps coverage directional across sources and families', () => {
    const own = { source: OWN, bucket: new Bucket([suffix, network]) };
    const source = 'geosite:example';
    const list = { source, bucket: new Bucket([{ ...domain, source }, { ...subnet, source }]) };
    const main = { key: 'main', buckets: [own, list] };
    const other = { key: 'other', buckets: [list, { source: OWN, bucket: new Bucket([keyword]) }] };
    const view = analysesFor(new Map([[main.key, main], [other.key, other]]));
    const result = view(main.key)!;
    expect(result.shared.get(other.key)).toBe(4);
    expect(result.rows.map(row => row.repeat)).toEqual([undefined, undefined, OWN, OWN]);
    expect(shadowed(main, other)).toBe(3);
    expect(shadowed(other, main)).toBe(2);
    expect(view(other.key)?.shared.get(main.key)).toBe(3);
    expect(view(main.key)).toBe(result);

    const ipv4 = { source, bucket: new Bucket([{ kind: 'ip_cidr', value: '0.0.0.0/0', source }]) };
    const refreshed = analysesFor(new Map([[main.key, main], [other.key, { ...other, buckets: [ipv4] }]]));
    expect(refreshed(main.key)?.shared.size).toBe(0);
  });

  it('prefers the matching entry from another source over an earlier covering rule', () => {
    const exact = { ...domain, source: 'geosite:example' };
    const buckets = [
      { source: OWN, bucket: new Bucket([suffix]) },
      { source: exact.source, bucket: new Bucket([exact]) },
    ];
    expect(findOverlap(domain, { key: 'other', buckets })).toBe(exact);
  });

  it('finds the covering or covered entry in either direction and skips unrelated rows', () => {
    const unrelated = [{ ...domain, value: 'elsewhere.org' }, { ...network, value: '192.0.2.0/24' }];
    const other = (...entries: Entry[]) => ({ key: 'other', buckets: [{ source: OWN, bucket: new Bucket([...unrelated, ...entries]) }] });
    for (const [outer, inner] of [[suffix, domain], [keyword, suffix], [keyword, domain], [network, subnet]]) {
      expect(findOverlap(outer, other(inner))).toBe(inner);
      expect(findOverlap(inner, other(outer))).toBe(outer);
    }
    expect(findOverlap(network, other())).toBeUndefined();
  });
});

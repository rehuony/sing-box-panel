import { describe, expect, it } from 'vitest';

import type { Entry } from '@/utils/rule-overlaps';

import { Bucket, findOverlap, OWN } from '@/utils/rule-overlaps';

describe('overlap navigation', () => {
  const domain: Entry = { kind: 'domain', value: 'api.example.org', source: OWN };
  const suffix: Entry = { kind: 'domain_suffix', value: 'example.org', source: OWN };
  const keyword: Entry = { kind: 'domain_keyword', value: 'example', source: OWN };
  const network: Entry = { kind: 'ip_cidr', value: '2001:db8::/32', source: OWN };
  const subnet: Entry = { kind: 'ip_cidr', value: '2001:db8:1::/48', source: OWN };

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

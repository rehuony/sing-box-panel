import { describe, expect, it } from 'vitest';

import { lineText, matchTarget, readLines } from '@/pages/rules-page/rule-lines';

describe('rule lines', () => {
  it('reads the rule formats clients publish into one model, once each, and keeps the line numbers it cannot read', () => {
    const { lines, refused } = readLines([
      'DOMAIN-SUFFIX,netflix.com',
      '+.nflxvideo.net',
      'full:api.example.com',
      'keyword:openai',
      'IP-CIDR,10.0.0.0/8,no-resolve',
      '2001:db8::1',
      'GEOSITE,google',
      'https://example.com/list.txt',
      'netflix.com',
      '# a comment',
      'not a rule',
    ].join('\n'));
    expect(lines).toEqual([
      { kind: 'domain_suffix', value: 'netflix.com' },
      { kind: 'domain_suffix', value: 'nflxvideo.net' },
      { kind: 'domain', value: 'api.example.com' },
      { kind: 'domain_keyword', value: 'openai' },
      { kind: 'ip_cidr', value: '10.0.0.0/8' },
      { kind: 'ip_cidr', value: '2001:db8::1/128' },
      { kind: 'list', value: 'geosite:google' },
      { kind: 'list', value: 'https://example.com/list.txt' },
    ]);
    expect(refused).toEqual([11]);
    expect(lines.map(lineText)).toContain('IP-CIDR6,2001:db8::1/128');
  });

  it('takes a domain or an address as something to trace, and nothing else', () => {
    expect(matchTarget(' Video.Netflix.com ')).toBe('video.netflix.com');
    expect(matchTarget('1.1.1.1')).toBe('1.1.1.1');
    expect(matchTarget('netflix')).toBeNull();
    expect(matchTarget('two words')).toBeNull();
  });
});

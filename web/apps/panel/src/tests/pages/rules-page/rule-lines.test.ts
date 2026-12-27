import { describe, expect, it } from 'vitest';

import { lineText, readLines, readTyped } from '@/pages/rules-page/rule-lines';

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

  it('reads a line with no type of its own as the kind chosen, and tells what typed lines add', () => {
    expect(readLines('example.com\nDOMAIN-KEYWORD,ads\ngeosite:netflix\n10.0.0.0/8', 'ip_cidr')).toEqual({
      lines: [{ kind: 'domain_keyword', value: 'ads' }, { kind: 'list', value: 'geosite:netflix' }, { kind: 'ip_cidr', value: '10.0.0.0/8' }],
      refused: [1],
    });
    const typed = readTyped('example.com\n+.example.com\n\nexample.org example.com', 'domain', new Set(['domain:example.com']));
    expect(typed.map(line => line.state)).toEqual(['held', 'new', 'blank', 'new']);
    expect(typed[3]).toMatchObject({ lines: [{ kind: 'domain', value: 'example.org' }], repeats: 1 });
    expect(readTyped('example.com', 'auto', new Set(), true)[0]!.state).toBe('unread');
  });
});

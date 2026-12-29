import { describe, expect, it } from 'vitest';

import { lineText, readLines, readTyped, replaceManualRule } from '@/pages/rules-page/rule-lines';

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
  });

  it('accepts custom rules and list sources together and skips existing or repeated sources', () => {
    const typed = readTyped(
      'example.com\n203.0.113.7\ngeosite:netflix\ngeoip:telegram\nhttps://example.org/list\nGEOIP,telegram\nunknown,rule',
      'auto',
      new Set(['list:geosite:netflix']),
    );
    expect(typed.map(line => line.state)).toEqual(['new', 'new', 'held', 'new', 'new', 'held', 'unread']);
    expect(typed.flatMap(line => line.lines)).toEqual([
      { kind: 'domain_suffix', value: 'example.com' },
      { kind: 'ip_cidr', value: '203.0.113.7/32' },
      { kind: 'list', value: 'geoip:telegram' },
      { kind: 'list', value: 'https://example.org/list' },
    ]);
  });

  it('edits a custom rule in place by kind and value, rejecting duplicates and changes of kind', () => {
    const { lines } = readLines('geosite:netflix\nDOMAIN,old.example\nold.example\nnew.example');
    const row = lines[2];
    expect(replaceManualRule(lines, row, 'Old.Example')).toBe(lines);
    expect(replaceManualRule(lines, row, 'Next.Example')).toEqual([
      lines[0], lines[1], { kind: 'domain_suffix', value: 'next.example' }, lines[3],
    ]);
    expect(replaceManualRule(lines, row, 'NEW.example')).toBe('duplicate');
    for (const value of ['', 'DOMAIN,exact.example', 'geosite:github', 'https://example.org/list']) {
      expect(replaceManualRule(lines, row, value)).toBe('invalid');
    }
    expect(replaceManualRule(lines, lines[0], 'geosite:github')).toBe('invalid');
    expect(replaceManualRule(lines, { ...row, value: 'missing.example' }, 'other.example')).toBe('invalid');
  });
});

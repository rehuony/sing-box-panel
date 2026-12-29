import { describe, expect, it } from 'vitest';

import i18n from '@/i18n';
import { suggestedSourceName } from '@/pages/nodes-page/source-name';

const t = i18n.getFixedT('en');

describe('automatic source names', () => {
  it('numbers repeated imports and ignores the source being edited', () => {
    const url = 'https://subs.example.org/feed';
    const sources = [{ id: 'a', name: 'Example.org' }, { id: 'b', name: 'example.org 2' }];
    expect(suggestedSourceName(url, null, t, sources)).toBe('example.org 3');
    expect(suggestedSourceName(url, null, t, sources, 'a')).toBe('example.org');
    const paste = { origin: { kind: 'paste', lines: 1 }, text: 'a', size: 1 } as const;
    expect(suggestedSourceName('', paste, t, [{ id: 'c', name: 'Pasted source' }])).toBe('Pasted source 2');
  });

  it('reserves space for a suffix without splitting a multibyte character or folding non-ASCII case', () => {
    const base = `É${'中'.repeat(41)}文`;
    const file = { origin: { kind: 'file', name: `${base}件.txt` }, text: 'a', size: 1 } as const;
    const sources = [{ id: 'a', name: base.toLowerCase() }];
    expect(suggestedSourceName('', file, t, sources)).toBe(base);
    sources.push({ id: 'b', name: base });
    expect(suggestedSourceName('', file, t, sources)).toBe(`É${'中'.repeat(41)} 2`);
  });
});

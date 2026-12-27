import { describe, expect, it } from 'vitest';

import { matchTarget } from '@/utils/traffic-target';

describe('traffic target', () => {
  it('takes a domain, an address or the host of a link as something to trace, and nothing else', () => {
    expect(matchTarget(' Video.Netflix.com ')).toBe('video.netflix.com');
    expect(matchTarget('1.1.1.1')).toBe('1.1.1.1');
    expect(matchTarget('https://www.netflix.com/title/1')).toBe('www.netflix.com');
    expect(matchTarget('http://[2001:db8::1]:8080/')).toBe('2001:db8::1');
    expect(matchTarget('netflix')).toBeNull();
    expect(matchTarget('two words')).toBeNull();
  });
});

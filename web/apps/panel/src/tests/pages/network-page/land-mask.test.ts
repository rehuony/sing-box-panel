import { describe, expect, it } from 'vitest';

import { landAt } from '@/pages/network-page/land-mask';

describe('land mask', () => {
  it('carries a row on to its end as the land or water it stops before', () => {
    // Siberia runs to the last meridian of its rows; the Pacific does too.
    expect([100, 140, 170].map(longitude => landAt(66.5, longitude))).toEqual([1, 1, 1]);
    expect([150, 170].map(longitude => landAt(30.5, longitude))).toEqual([0, 0]);
  });
});

import { useEffect, useEffectEvent } from 'react';

import { usePageVisible } from '@/hooks/use-page-visible';

/** How often a read that failed runs again while the page is in view. */
const RELOAD_INTERVAL_MS = 10_000;

/**
 * Runs a failed read again on its own every ten seconds while the page is in
 * view, so a region that could not be read recovers without an action of its
 * own. Passing null, once the read succeeds, stops it.
 */
export function useReloadWhileFailed(reload: (() => void) | null) {
  const visible = usePageVisible();
  const failed = reload !== null;
  const read = useEffectEvent(() => reload?.());
  useEffect(() => {
    if (!visible || !failed) return;
    const timer = setInterval(read, RELOAD_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [failed, visible]);
}

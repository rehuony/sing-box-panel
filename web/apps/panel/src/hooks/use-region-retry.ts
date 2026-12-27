import { useEffect, useEffectEvent } from 'react';

import { usePageVisible } from '@/hooks/use-page-visible';

/** Retry a failed read every ten seconds while the page is in view. */
export function useRegionRetry(reload: () => void, failed = true) {
  const visible = usePageVisible();
  const read = useEffectEvent(reload);
  useEffect(() => {
    if (!visible || !failed) return;
    const timer = setInterval(read, 10_000);
    return () => clearInterval(timer);
  }, [failed, visible]);
}

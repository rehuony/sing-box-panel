import type { UseQueryResult } from '@tanstack/react-query';

import { useState } from 'react';

/**
 * React Query clears the error on a retry without cached data. Keep the
 * same region visible until this read succeeds or its identity changes.
 */
export function useHeldQueryError(query: Pick<UseQueryResult, 'data' | 'error' | 'isPending'>, key: string | null = null) {
  const [held, setHeld] = useState<{ error: Error; key: string | null } | null>(null);
  if (query.error && query.data === undefined) {
    if (held?.error !== query.error || held.key !== key) setHeld({ error: query.error, key });
  } else if (held && (!query.isPending || held.key !== key)) {
    setHeld(null);
  }
  return query.isPending && held?.key === key ? held.error : query.error;
}

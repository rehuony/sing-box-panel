import { useState } from 'react';

interface QueryReading<E> {
  data: unknown;
  error: E | null;
  isFetching: boolean;
}

/**
 * The error a query that has no data last failed with, held while it reads
 * again. React Query returns such a query to pending on every fetch, so a
 * region that shows its error would otherwise flash its loading state each
 * time it reads again. The key names what the query reads; an error is held
 * only for the same key, and data or a new key lets it go.
 */
export function useHeldQueryError<E>(query: QueryReading<E>, key = ''): E | null {
  const [held, setHeld] = useState<{ error: E; key: string } | null>(null);
  if (query.error !== null && (held?.error !== query.error || held.key !== key)) {
    setHeld({ error: query.error, key });
  } else if (held !== null && query.error === null && (query.data !== undefined || held.key !== key)) {
    setHeld(null);
  }
  if (query.error !== null) return query.error;
  return query.isFetching && held?.key === key ? held.error : null;
}

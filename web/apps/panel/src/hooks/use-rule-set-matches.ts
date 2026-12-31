import type { UseQueryResult } from '@tanstack/react-query';

import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';

import type { Entry, SetMatches } from '@/utils/rule-overlaps';
import type { RuleLine, RuleListStatus } from '@/api/api-client';

import { Bucket, OWN } from '@/utils/rule-overlaps';
import { useApiClient } from '@/api/api-client-context';

function indexLines(lines: readonly RuleLine[], source: string): Bucket {
  const entries: Entry[] = [];
  for (const line of lines) {
    if (line.kind !== 'list') entries.push({ kind: line.kind, value: line.value, source });
  }
  return new Bucket(entries);
}

const ownBuckets = new WeakMap<readonly RuleLine[], Bucket>();

function ownBucket(lines: readonly RuleLine[]): Bucket {
  let bucket = ownBuckets.get(lines);
  if (!bucket) {
    bucket = indexLines(lines, OWN);
    ownBuckets.set(lines, bucket);
  }
  return bucket;
}

const noEntries = new Bucket([]);

/** Compare bucket references by source, without walking every line when sets move. */
function readLists(results: UseQueryResult<{ source: string; bucket: Bucket }>[]) {
  const buckets: Record<string, Bucket> = {};
  for (const { data } of results) {
    if (data) buckets[data.source] = data.bucket;
  }
  return { buckets, loading: results.some(result => result.isLoading) };
}

/** The lists a set names, in its order. */
export function listsOf(set: { lines: readonly RuleLine[] }): string[] {
  return set.lines.flatMap(line => line.kind === 'list' ? [line.value] : []);
}

/** The lines a set holds by hand. */
export function ownOf(set: { lines: readonly RuleLine[] }): RuleLine[] {
  return set.lines.filter(line => line.kind !== 'list');
}

/**
 * Every set's matches: its own lines and the entries of the lists it names
 * as the panel last downloaded them. A list's entries are read once per
 * download; one not downloaded yet holds none, and `loading` holds while a
 * downloaded one is still being read.
 */
export function useRuleSetMatches(
  sets: readonly { key: string; lines: readonly RuleLine[] }[],
  statuses: ReadonlyMap<string, RuleListStatus>,
  enabled: boolean,
) {
  const client = useApiClient();
  const sources = useMemo(() => [...new Set(sets.flatMap(listsOf))], [sets]);
  const { buckets, loading } = useQueries({
    queries: sources.map((source) => {
      const fetched = statuses.get(source)?.fetched_at ?? '';
      return {
        queryKey: ['rule-list', source, fetched],
        // Keep one indexed copy per download across the rules and network pages.
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          const list = await client.getRuleListEntries(source, signal);
          return { source, bucket: indexLines(list.lines, source) };
        },
        enabled: enabled && fetched !== '',
        staleTime: Infinity,
      };
    }),
    combine: readLists,
  });
  const matches = useMemo(() => new Map<string, SetMatches>(sets.map(set => [set.key, {
    key: set.key,
    buckets: [
      { source: OWN, bucket: ownBucket(set.lines) },
      ...listsOf(set).map(source => ({ source, bucket: buckets[source] ?? noEntries })),
    ],
  }])), [buckets, sets]);
  return { matches, loading };
}

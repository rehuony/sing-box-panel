import type { UseQueryResult } from '@tanstack/react-query';

import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';

import type { Entry, SetMatches } from '@/utils/rule-overlaps';
import type { RuleLine, RuleListEntries, RuleListStatus } from '@/api/api-client';

import { Bucket, OWN } from '@/utils/rule-overlaps';
import { useApiClient } from '@/api/api-client-context';

/** The buckets of sets' own lines, kept while their lines stay the same. */
const ownBuckets = new WeakMap<readonly RuleLine[], Bucket>();

function ownBucket(lines: readonly RuleLine[]): Bucket {
  let bucket = ownBuckets.get(lines);
  if (!bucket) {
    bucket = new Bucket(lines.flatMap(line => line.kind === 'list' ? [] : [{ kind: line.kind, value: line.value, source: OWN }]));
    ownBuckets.set(lines, bucket);
  }
  return bucket;
}

/** The buckets of downloaded lists, kept while a list's content stays the one read. */
const listBuckets = new WeakMap<RuleListEntries, Bucket>();

function listBucket(list: RuleListEntries): Bucket {
  let bucket = listBuckets.get(list);
  if (!bucket) {
    const entries: Entry[] = [];
    for (const line of list.lines) {
      if (line.kind !== 'list') entries.push({ kind: line.kind, value: line.value, source: list.source });
    }
    bucket = new Bucket(entries);
    listBuckets.set(list, bucket);
  }
  return bucket;
}

const noEntries = new Bucket([]);

/** The lists as read so far; kept the same while no list's state changes, as a stable function lets the queries do. */
function readLists(results: UseQueryResult<RuleListEntries>[]) {
  return { lists: results.map(result => result.data), loading: results.some(result => result.isLoading) };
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
  const { lists, loading } = useQueries({
    queries: sources.map((source) => {
      const fetched = statuses.get(source)?.fetched_at ?? '';
      return {
        queryKey: ['rule-list', source, fetched],
        queryFn: ({ signal }: { signal: AbortSignal }) => client.getRuleListEntries(source, signal),
        enabled: enabled && fetched !== '',
        staleTime: Infinity,
      };
    }),
    combine: readLists,
  });
  const buckets = useMemo(() => {
    const out = new Map<string, Bucket>();
    for (const list of lists) {
      if (list) out.set(list.source, listBucket(list));
    }
    return out;
  }, [lists]);
  const matches = useMemo(() => new Map<string, SetMatches>(sets.map(set => [set.key, {
    key: set.key,
    buckets: [
      { source: OWN, bucket: ownBucket(set.lines) },
      ...listsOf(set).map(source => ({ source, bucket: buckets.get(source) ?? noEntries })),
    ],
  }])), [buckets, sets]);
  return { matches, loading };
}

import type { EntryRow } from '@/utils/rule-overlaps';

/** The search and column filters applied to the entries. */
export interface EntryFilter {
  query: string;
  /** '' for every entry, '*' for those shared or repeated, or the key of one set they are shared with. */
  overlap: string;
  /** One source's entries; null for every source. */
  source: string | null;
  kind: EntryRow['kind'] | '';
}

export const noFilter: EntryFilter = { query: '', kind: '', source: null, overlap: '' };

function hasOverlap(row: EntryRow) {
  return row.also.length > 0 || row.repeat !== null;
}

/** Counts stay based on the whole set as the user combines filters. */
export function countEntries(rows: readonly EntryRow[]) {
  const kinds = new Map<EntryRow['kind'], number>();
  const sources = new Map<string, number>();
  let overlapping = 0;
  for (const row of rows) {
    kinds.set(row.kind, (kinds.get(row.kind) ?? 0) + 1);
    sources.set(row.source, (sources.get(row.source) ?? 0) + 1);
    if (hasOverlap(row)) overlapping++;
  }
  return { kinds, sources, overlapping, total: rows.length };
}

export type EntryCounts = ReturnType<typeof countEntries>;

/** A row's key, which a match found by the search names. */
export function entryKey(entry: { source: string; kind: string; value: string }): string {
  return `${entry.source}|${entry.kind}|${entry.value}`;
}

export function filterRows(rows: readonly EntryRow[], filter: EntryFilter): EntryRow[] {
  const query = filter.query.trim().toLowerCase();
  return rows.filter(row => (filter.source === null || row.source === filter.source)
    && (!filter.kind || row.kind === filter.kind)
    && (filter.overlap === '' || (filter.overlap === '*' ? hasOverlap(row) : row.also.includes(filter.overlap)))
    && (!query || row.value.includes(query)));
}

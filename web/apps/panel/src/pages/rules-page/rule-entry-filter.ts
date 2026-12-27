import type { EntryRow } from '@/utils/rule-overlaps';

/** What the entries show: those matching a text, from one source, or shared with others. */
export interface EntryFilter {
  query: string;
  /** '' for every entry, '*' for those shared or repeated, or the key of one set they are shared with. */
  overlap: string;
  /** One source's entries; null for every source. */
  source: string | null;
}

export const noFilter: EntryFilter = { query: '', source: null, overlap: '' };

/** A row's key, which a match found by the search names. */
export function entryKey(entry: { source: string; kind: string; value: string }): string {
  return `${entry.source}|${entry.kind}|${entry.value}`;
}

export function filterRows(rows: readonly EntryRow[], filter: EntryFilter): EntryRow[] {
  const query = filter.query.trim().toLowerCase();
  return rows.filter(row => (filter.source === null || row.source === filter.source)
    && (filter.overlap === '' || (filter.overlap === '*' ? row.also.length > 0 || row.repeat !== null : row.also.includes(filter.overlap)))
    && (!query || row.value.includes(query)));
}

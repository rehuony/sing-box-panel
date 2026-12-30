import type { TFunction } from 'i18next';

import type { SubscriptionSource } from '@/api/api-client';

import type { SourceContent } from './source-content';

export const MAX_SOURCE_NAME_BYTES = 128;

function baseName(url: string, content: SourceContent | null, t: TFunction): string {
  if (content) {
    return content.origin.kind === 'file'
      ? content.origin.name.replace(/\.[^.]+$/, '').trim()
      : t('subscriptions.sources.pastedName');
  }
  try {
    return new URL(url).hostname.replace(/^(?:sub|subs|subscribe|www|api)\./i, '');
  } catch {
    return '';
  }
}

/** The source name's SQLite NOCASE collation folds ASCII letters only. */
function foldASCII(value: string): string {
  return value.replace(/[A-Z]/g, letter => letter.toLowerCase());
}

export function suggestedSourceName(
  url: string,
  content: SourceContent | null,
  t: TFunction,
  sources: readonly Pick<SubscriptionSource, 'id' | 'name'>[],
  editingID?: string,
): string {
  const base = baseName(url, content, t);
  if (!base) return '';
  const taken = new Set(sources.filter(source => source.id !== editingID).map(source => foldASCII(source.name)));
  const encoder = new TextEncoder();
  for (let index = 1; ; index++) {
    const suffix = index === 1 ? '' : ` ${index}`;
    // Reserve the ASCII suffix before taking the longest whole UTF-8 prefix that fits.
    const { read } = encoder.encodeInto(base, new Uint8Array(MAX_SOURCE_NAME_BYTES - suffix.length));
    const name = base.slice(0, read).trimEnd() + suffix;
    if (!taken.has(foldASCII(name))) return name;
  }
}

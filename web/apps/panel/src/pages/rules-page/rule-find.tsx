import type { KeyboardEvent } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { Popover, PopoverContent } from '@shared/components/ui/popover';

import type { Entry, SetMatches } from '@/utils/rule-overlaps';

import { SearchField } from '@/components/search-field';
import { OWN, readTarget } from '@/utils/rule-overlaps';
import { ruleSetIcon } from '@/constants/rule-set-icons';

import type { DraftSet } from './use-rules-draft';

/** Entries shown for each set that holds a match. */
const PER_SET = 3;

type Found
  = | { kind: 'head'; label: string }
    | { kind: 'set'; set: DraftSet }
    | { kind: 'entry'; set: DraftSet; entry: Entry };

/**
 * What a typed text finds: for a domain or an address, the sets holding a
 * match for it and the matches; for any other word, the sets named with it
 * and the entries that contain it.
 */
function find(
  text: string,
  sets: readonly DraftSet[],
  matches: ReadonlyMap<string, SetMatches>,
  t: (key: string, options?: Record<string, unknown>) => string,
): Found[] {
  const out: Found[] = [];
  const target = readTarget(text);
  const word = text.trim().toLowerCase();
  if (!target) {
    const named = sets.filter(set => set.name.toLowerCase().includes(word));
    if (named.length > 0) {
      out.push({ kind: 'head', label: t('rules.find.sets') });
      for (const set of named) out.push({ kind: 'set', set });
    }
  }
  for (const set of sets) {
    const held: Entry[] = [];
    for (const { bucket } of matches.get(set.key)?.buckets ?? []) {
      held.push(...(target ? bucket.hits(target) : bucket.entries.filter(entry => entry.value.includes(word))));
    }
    if (held.length === 0) continue;
    out.push({ kind: 'head', label: t(target ? 'rules.find.matches' : 'rules.find.found', { name: set.name, count: held.length }) });
    for (const entry of held.slice(0, PER_SET)) out.push({ kind: 'entry', set, entry });
  }
  return out;
}

/**
 * The bar's search over every set: a domain, an address or a word, with
 * what it finds in a list under the field. Picking a set shows it, and
 * picking an entry shows it in its set.
 */
export function RuleFind({ loading, matches, onPick, sets }: {
  sets: readonly DraftSet[];
  matches: ReadonlyMap<string, SetMatches>;
  /** Whether a list is still being read, so what is found may grow. */
  loading: boolean;
  onPick: (key: string, entry: Entry | null) => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const text = useDeferredValue(value.trim());
  const found = useMemo(() => (text ? find(text, sets, matches, t) : []), [matches, sets, t, text]);
  const target = text ? readTarget(text) : null;

  function pick(item: Found) {
    if (item.kind === 'head') return;
    setOpen(false);
    onPick(item.set.key, item.kind === 'entry' ? item.entry : null);
  }

  function move(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const options = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-found]') ?? [])];
    if (options.length === 0) return;
    event.preventDefault();
    const at = options.indexOf(document.activeElement as HTMLButtonElement);
    let next = 0;
    if (event.key === 'End') next = options.length - 1;
    else if (event.key === 'ArrowDown') next = at < 0 ? 0 : Math.min(options.length - 1, at + 1);
    else if (event.key === 'ArrowUp') next = Math.max(0, at - 1);
    options[next]!.focus();
  }

  let empty = null;
  if (found.length === 0) {
    if (loading) empty = t('rules.find.loading');
    else empty = target ? t('rules.find.none', { target: target.domain ?? text }) : t('rules.find.nothing');
  }

  return (
    <div className='flex min-w-0 flex-1' onKeyDown={move} ref={anchorRef}>
      <SearchField
        label={t('rules.search')}
        onValueChange={(next) => {
          setValue(next);
          setOpen(next.trim() !== '');
        }}
        value={value}
      />
      <Popover onOpenChange={next => setOpen(next && value.trim() !== '')} open={open && text !== ''}>
        <PopoverContent
          align='start'
          anchor={anchorRef}
          className='w-(--anchor-width) max-w-[32.5rem] gap-0 p-1'
          finalFocus={false}
          initialFocus={false}
          onKeyDown={(event) => {
            move(event);
            if (event.key === 'Escape') anchorRef.current?.querySelector('input')?.focus();
          }}
          ref={listRef}
        >
          {empty !== null
            ? <p className='flex h-10 items-center px-2.5 text-compact text-muted-foreground'>{empty}</p>
            : (
                <ScrollArea className='max-h-96' viewportProps={{ 'role': 'listbox', 'aria-label': t('rules.search') }}>
                  {found.map((item) => {
                    if (item.kind === 'head') {
                      return <p className='flex h-7 items-center truncate px-2.5 pt-1 text-xs text-[var(--color-text-faint)]' key={`head:${item.label}`}>{item.label}</p>;
                    }
                    const icon = ruleSetIcon(item.set.icon);
                    const label = item.kind === 'set' ? item.set.name : item.entry.value;
                    return (
                      <button
                        className='grid h-9 w-full cursor-pointer grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-2.5 rounded-[var(--radius-control)] px-2.5 text-start text-compact outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)]'
                        data-found=''
                        key={item.kind === 'set' ? `set:${item.set.key}` : `entry:${item.set.key}:${item.entry.source}|${item.entry.kind}|${item.entry.value}`}
                        onClick={() => pick(item)}
                        role='option'
                        type='button'
                      >
                        <icon.Icon aria-hidden='true' className='size-4 text-muted-foreground' />
                        <span className={cn('truncate', item.kind === 'entry' && 'font-[family-name:var(--font-data)]')}>{label}</span>
                        <span className='truncate text-xs text-[var(--color-text-faint)]'>
                          {item.kind === 'entry'
                            ? `${t(`rules.kind.${item.entry.kind}`)} · ${item.entry.source === OWN ? t('rules.sources.own') : item.entry.source}`
                            : null}
                        </span>
                      </button>
                    );
                  })}
                </ScrollArea>
              )}
        </PopoverContent>
      </Popover>
    </div>
  );
}

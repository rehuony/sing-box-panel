import type { ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Copy, Folder, Layers, X } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@shared/components/ui/dropdown-menu';

import type { EntryRow, SetAnalysis } from '@/utils/rule-overlaps';

import { OWN } from '@/utils/rule-overlaps';
import { IconAction } from '@/components/icon-action';
import { SearchField } from '@/components/search-field';
import { ruleSetIcon } from '@/constants/rule-set-icons';
import { SubscriptionContentState } from '@/components/subscription-content-state';

import type { DraftSet } from './use-rules-draft';
import type { EntryFilter } from './rule-entry-filter';

import { SourceIcon } from './rule-sources';
import { entryKey, filterRows } from './rule-entry-filter';

const ROW = 36;
/** Rows drawn beyond the view on each side. */
const OVERSCAN = 8;
const dataFace = 'font-[family-name:var(--font-data)]';
const columns = 'grid grid-cols-[3.5rem_minmax(0,1fr)_minmax(0,12rem)_minmax(0,10rem)_1.75rem] items-center gap-x-3 ps-4 pe-2 @max-[44rem]/pane:grid-cols-[3.5rem_minmax(0,1fr)_minmax(0,8rem)_1.75rem] @max-[30rem]/pane:grid-cols-[3rem_minmax(0,1fr)_1.75rem]';

/** A picker in the entries' bar: an icon, the value or the picker's name, and a chevron. */
function FilterTrigger({ icon, label, value }: { icon: ReactNode; label: string; value: string | null }) {
  return (
    <DropdownMenuTrigger
      render={(
        <button
          aria-label={value ? `${label}: ${value}` : label}
          data-active={value !== null}
          className='flex h-(--control-height-sm) max-w-44 min-w-20 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-compact outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)] data-popup-open:bg-[var(--color-hover)] data-[active=true]:bg-accent in-data-[slot=popover-content]:max-w-full in-data-[slot=popover-content]:justify-between'
          type='button'
        />
      )}
    >
      <span aria-hidden='true' className='flex flex-none text-muted-foreground [&_svg]:size-4'>{icon}</span>
      <span className={cn('min-w-0 truncate in-data-[slot=popover-content]:flex-1 in-data-[slot=popover-content]:text-start', !value && 'text-muted-foreground')}>{value ?? label}</span>
      <ChevronDown aria-hidden='true' className='size-3.5 flex-none text-[var(--color-text-faint)]' />
    </DropdownMenuTrigger>
  );
}

const menuCount = cn('ms-auto ps-3 text-xs text-[var(--color-text-faint)] tabular-nums', dataFace);

/**
 * The entries' filters: a search over them, which source they come from and
 * which other sets share them.
 */
export function EntryTools({ analysis, filter, onFilter, set, sets, sourceName }: {
  set: DraftSet;
  sets: ReadonlyMap<string, DraftSet>;
  analysis: SetAnalysis | null;
  filter: EntryFilter;
  sourceName: (source: string) => string;
  onFilter: (filter: EntryFilter) => void;
}) {
  const { t } = useTranslation();
  const rows = analysis?.rows ?? [];
  const sources = [OWN, ...set.lines.flatMap(line => line.kind === 'list' ? [line.value] : [])];
  const perSource = new Map<string, number>();
  for (const row of rows) perSource.set(row.source, (perSource.get(row.source) ?? 0) + 1);
  const overlapping = rows.filter(row => row.also.length > 0 || row.repeat !== null).length;
  const shared = [...(analysis?.shared ?? [])].filter(([key]) => sets.has(key)).sort((a, b) => b[1] - a[1]);
  const shown = analysis ? filterRows(rows, filter).length : 0;
  const overlapValue = filter.overlap === ''
    ? null
    : filter.overlap === '*' ? t('rules.entries.overlapping') : t('rules.entries.with', { name: sets.get(filter.overlap)?.name ?? '' });
  return (
    <>
      <SearchField className='me-1 min-w-24 in-data-[slot=popover-content]:me-0 in-data-[slot=popover-content]:flex-none' label={t('rules.entries.search')} onValueChange={query => onFilter({ ...filter, query })} value={filter.query} />
      {analysis && shown !== rows.length
        ? <span className={cn('flex-none text-xs text-[var(--color-text-faint)] tabular-nums max-sm:hidden', dataFace)}>{t('rules.entries.shown', { shown: shown.toLocaleString(), total: rows.length.toLocaleString() })}</span>
        : null}
      <DropdownMenu>
        <FilterTrigger
          icon={filter.source === null ? <Folder /> : <SourceIcon source={filter.source} />}
          label={t('rules.entries.source')}
          value={filter.source === null ? null : sourceName(filter.source)}
        />
        <DropdownMenuContent align='end' className='w-auto max-w-[min(26rem,calc(100vw-1rem))] min-w-56'>
          <DropdownMenuRadioGroup onValueChange={value => onFilter({ ...filter, source: value === '*' ? null : String(value) })} value={filter.source ?? '*'}>
            <DropdownMenuRadioItem closeOnClick value='*'>
              <Folder aria-hidden='true' />
              <span className='truncate'>{t('rules.entries.allSources')}</span>
              <span className={menuCount}>{rows.length.toLocaleString()}</span>
            </DropdownMenuRadioItem>
            <DropdownMenuSeparator />
            {sources.map(source => (
              <DropdownMenuRadioItem closeOnClick key={source || 'own'} value={source}>
                <SourceIcon source={source} />
                <span className={cn('truncate', source !== OWN && dataFace)}>{sourceName(source)}</span>
                <span className={menuCount}>{(perSource.get(source) ?? 0).toLocaleString()}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <FilterTrigger icon={<Layers />} label={t('rules.entries.overlap')} value={overlapValue} />
        <DropdownMenuContent align='end' className='w-auto max-w-[min(22rem,calc(100vw-1rem))] min-w-56'>
          <DropdownMenuRadioGroup
            onValueChange={value => onFilter({ ...filter, overlap: String(value) })}
            value={filter.overlap}
          >
            <DropdownMenuRadioItem closeOnClick value=''>
              <Layers aria-hidden='true' />
              <span className='truncate'>{t('rules.entries.allEntries')}</span>
              <span className={menuCount}>{rows.length.toLocaleString()}</span>
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem closeOnClick value='*'>
              <Copy aria-hidden='true' />
              <span className='truncate'>{t('rules.entries.overlapping')}</span>
              <span className={menuCount}>{overlapping.toLocaleString()}</span>
            </DropdownMenuRadioItem>
            {shared.length > 0
              ? (
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>{t('rules.entries.withOthers')}</DropdownMenuLabel>
                    {shared.map(([key, count]) => {
                      const other = sets.get(key)!;
                      const icon = ruleSetIcon(other.icon);
                      return (
                        <DropdownMenuRadioItem closeOnClick key={key} value={key}>
                          <icon.Icon aria-hidden='true' />
                          <span className='truncate'>{other.name}</span>
                          <span className={menuCount}>{count.toLocaleString()}</span>
                        </DropdownMenuRadioItem>
                      );
                    })}
                  </DropdownMenuGroup>
                )
              : null}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** The rows near the view of a list of rows of one height. */
function useRowWindow(count: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ first: 0, last: 32 });
  useLayoutEffect(() => {
    const view = ref.current;
    if (!view) return;
    const read = () => {
      const first = Math.max(0, Math.floor(view.scrollTop / ROW) - OVERSCAN);
      const last = Math.ceil((view.scrollTop + view.clientHeight) / ROW) + OVERSCAN;
      // eslint-disable-next-line react/set-state-in-effect -- the rows follow the view's size once it is laid out
      setRange(current => current.first === first && current.last === last ? current : { first, last });
    };
    read();
    view.addEventListener('scroll', read, { passive: true });
    const observer = new ResizeObserver(read);
    observer.observe(view);
    return () => {
      view.removeEventListener('scroll', read);
      observer.disconnect();
    };
  }, []);
  return { ref, first: range.first, last: Math.min(count, range.last) };
}

/**
 * The set's entries, each with its type, where it comes from and the other
 * sets that share it; an entry another source of the same set repeats is
 * marked. Only the rows near the view are drawn, so a list of any length
 * scrolls in place. The entry a search found is marked and brought into
 * view; entries just added mark their start edge, the first brought into
 * view once.
 */
export function EntryTable({ added, analysis, filter, highlight, loading, onRemove, sets, sourceName }: {
  /** Keys of the entries just added. */
  added: ReadonlySet<string>;
  analysis: SetAnalysis | null;
  filter: EntryFilter;
  sets: ReadonlyMap<string, DraftSet>;
  highlight: string | null;
  loading: boolean;
  sourceName: (source: string) => string;
  onRemove: (row: EntryRow) => void;
}) {
  const { t } = useTranslation();
  const rows = useMemo(() => analysis ? filterRows(analysis.rows, filter) : [], [analysis, filter]);
  const { first, last, ref } = useRowWindow(rows.length);
  const target = highlight === null ? -1 : rows.findIndex(row => entryKey(row) === highlight);
  useLayoutEffect(() => {
    const view = ref.current;
    if (view && target >= 0) view.scrollTop = Math.max(0, target * ROW - view.clientHeight / 2);
  }, [ref, target]);
  const firstAdded = added.size > 0 ? rows.findIndex(row => added.has(entryKey(row))) : -1;
  const shownAddedRef = useRef<ReadonlySet<string> | null>(null);
  useLayoutEffect(() => {
    const view = ref.current;
    if (!view || firstAdded < 0 || shownAddedRef.current === added) return;
    shownAddedRef.current = added;
    view.scrollTop = Math.max(0, firstAdded * ROW - view.clientHeight / 2);
  }, [added, firstAdded, ref]);
  const total = analysis?.rows.length ?? 0;
  let state: ReactNode = null;
  if (!analysis || (loading && total === 0)) state = <SubscriptionContentState loading />;
  else if (rows.length === 0) state = <SubscriptionContentState kind={total ? 'search' : 'rules'} title={t(total ? 'rules.entries.noMatch' : 'rules.entries.none')} />;
  return (
    <>
      <div className={cn(columns, 'h-8 flex-none border-y bg-[var(--color-surface-raised)] text-xs whitespace-nowrap text-[var(--color-text-faint)]')}>
        <span>{t('rules.entries.head.kind')}</span>
        <span>{t('rules.entries.head.value')}</span>
        <span className='@max-[30rem]/pane:hidden'>{t('rules.entries.head.source')}</span>
        <span className='@max-[44rem]/pane:hidden'>{t('rules.entries.head.also')}</span>
        <span />
      </div>
      <ScrollArea className='min-h-0 flex-1' viewportRef={ref}>
        {state ?? (
          <ul aria-label={t('rules.tabs.entries')} className='relative' style={{ height: rows.length * ROW }}>
            {rows.slice(first, last).map((row, offset) => {
              const index = first + offset;
              const also = [...row.also]
                .sort((a, b) => Number(b === filter.overlap) - Number(a === filter.overlap))
                .map(key => sets.get(key))
                .filter(each => each !== undefined);
              const lead = also[0];
              const LeadIcon = lead ? ruleSetIcon(lead.icon).Icon : null;
              const marked = entryKey(row) === highlight;
              return (
                <li
                  aria-current={marked || undefined}
                  className={cn(
                    columns,
                    'group/entry absolute inset-x-0 border-b text-compact whitespace-nowrap',
                    marked && 'bg-accent',
                    added.has(entryKey(row)) && 'before:absolute before:inset-y-2 before:start-0 before:w-0.5 before:rounded-full before:bg-primary',
                  )}
                  key={entryKey(row)}
                  style={{ top: index * ROW, height: ROW }}
                >
                  <span className='truncate text-xs text-[var(--color-text-faint)]'>{t(`rules.kind.${row.kind}`)}</span>
                  <span className='flex min-w-0 items-center gap-2'>
                    <span className={cn('min-w-0 truncate', dataFace)} title={row.value}>{row.value}</span>
                    {row.repeat !== null
                      ? (
                          <Tooltip>
                            <TooltipTrigger render={<span className='flex-none rounded-full bg-[var(--color-surface-raised)] px-1.5 text-xs leading-4.5 text-muted-foreground' />}>
                              {t('rules.entries.repeat')}
                            </TooltipTrigger>
                            <TooltipContent>{t('rules.entries.repeatIn', { source: sourceName(row.repeat) })}</TooltipContent>
                          </Tooltip>
                        )
                      : null}
                  </span>
                  <span className={cn('truncate text-xs text-[var(--color-text-faint)] @max-[30rem]/pane:hidden', row.source !== OWN && dataFace)} title={sourceName(row.source)}>{sourceName(row.source)}</span>
                  <span className='flex min-w-0 items-center gap-1.5 text-xs text-[var(--color-text-secondary)] @max-[44rem]/pane:hidden' title={also.length > 1 ? also.map(each => each.name).join(t('common.listSeparator')) : undefined}>
                    {lead && LeadIcon
                      ? (
                          <>
                            <LeadIcon aria-hidden='true' className='size-3.5 flex-none' />
                            <span className='min-w-0 truncate'>{lead.name}</span>
                            {also.length > 1 ? <span className='flex-none text-[var(--color-text-faint)]'>{`+${also.length - 1}`}</span> : null}
                          </>
                        )
                      : null}
                  </span>
                  {row.source === OWN
                    ? (
                        <IconAction
                          className='invisible group-focus-within/entry:visible group-hover/entry:visible [@media(hover:none)]:visible'
                          label={t('rules.entries.remove', { value: row.value })}
                          onClick={() => onRemove(row)}
                          size='icon-xs'
                        >
                          <X aria-hidden='true' />
                        </IconAction>
                      )
                    : <span />}
                </li>
              );
            })}
          </ul>
        )}
      </ScrollArea>
    </>
  );
}

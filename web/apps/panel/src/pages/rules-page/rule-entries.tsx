import type { ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { useLayoutEffect, useRef, useState } from 'react';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { ArrowUpRight, ChevronDown, Copy, Folder, Layers, PencilLine, X } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@shared/components/ui/dropdown-menu';

import type { RuleLine } from '@/api/api-client';
import type { EntryRow, SetAnalysis } from '@/utils/rule-overlaps';

import { OWN } from '@/utils/rule-overlaps';
import { IconAction } from '@/components/icon-action';
import { SearchField } from '@/components/search-field';
import { ruleSetIcon } from '@/constants/rule-set-icons';
import { SubscriptionContentState } from '@/components/subscription-content-state';

import type { DraftSet } from './use-rules-draft';
import type { EntryFilter } from './rule-entry-filter';

import { SourceIcon } from './rule-sources';
import { entryKey } from './rule-entry-filter';
import { RuleEntryEditor } from './rule-entry-editor';

/** Rows drawn beyond the view on each side. */
const OVERSCAN = 8;
const dataFace = 'font-[family-name:var(--font-data)]';
const columns = 'flex items-center gap-3 ps-4 pe-2 @max-[30rem]/pane:gap-1 @max-[30rem]/pane:ps-2';
const typeColumn = 'w-14 flex-none truncate @max-[30rem]/pane:w-12';
const sourceColumn = 'w-48 max-w-1/3 flex-none @max-[30rem]/pane:w-34 @max-[30rem]/pane:max-w-[46%]';

// Keep the distinguishing end of a subscription path or identifier in view.
function FilterName({ name, source }: { name: string; source?: boolean }) {
  return (
    <span className='min-w-0 flex-1 truncate text-left' dir={source ? 'rtl' : undefined} title={name}>
      {source ? <bdi dir='ltr'>{name}</bdi> : name}
    </span>
  );
}

/** A picker in the entries' bar: an icon, the value or the picker's name, and a chevron. */
function FilterTrigger({ icon, label, source, value }: {
  icon: ReactNode;
  label: string;
  source?: boolean;
  value: string | null;
}) {
  return (
    <DropdownMenuTrigger
      render={(
        <button
          aria-label={value ? `${label}: ${value}` : label}
          data-active={value !== null}
          title={value ?? undefined}
          className={cn(
            'group/filter flex h-(--control-height-sm) w-32 min-w-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-compact outline-none',
            'text-muted-foreground hover:bg-[var(--color-hover)] hover:text-foreground focus-visible:ring-1 focus-visible:ring-primary data-popup-open:bg-[var(--color-hover)] data-popup-open:text-foreground',
            'data-[active=true]:bg-accent data-[active=true]:text-foreground @max-[22rem]/filters:w-23 @max-[22rem]/filters:gap-0.5 @max-[22rem]/filters:px-1 in-data-[slot=popover-content]:w-full',
          )}
          type='button'
        />
      )}
    >
      <span aria-hidden='true' className='flex flex-none group-data-[active=true]/filter:text-primary [&_svg]:size-4'>{icon}</span>
      <FilterName name={value ?? label} source={source} />
      <ChevronDown aria-hidden='true' className='size-3.5 flex-none text-[var(--color-text-faint)] transition-transform duration-[var(--dur-short)] group-data-popup-open/filter:rotate-180 motion-reduce:transition-none' />
    </DropdownMenuTrigger>
  );
}

const filterMenu = 'w-80 max-w-[calc(100vw-1.5rem)] min-w-0 p-1.5';

function FilterOption({ count, icon, name, source, value }: {
  count: number;
  icon: ReactNode;
  name: string;
  source?: boolean;
  value: string;
}) {
  return (
    <DropdownMenuRadioItem
      className={cn(
        'group/option gap-2.5 pr-10 text-compact text-[var(--color-text-secondary)] data-highlighted:bg-[var(--color-hover)] data-highlighted:text-foreground',
        'aria-checked:bg-accent aria-checked:text-foreground aria-checked:data-highlighted:ring-1 aria-checked:data-highlighted:ring-inset aria-checked:data-highlighted:ring-primary/50',
        '*:data-[slot=dropdown-menu-radio-item-indicator]:right-3 [&_svg]:text-muted-foreground aria-checked:[&_svg]:text-primary',
        source && dataFace,
      )}
      closeOnClick
      value={value}
    >
      {icon}
      <FilterName name={name} source={source} />
      <span className={cn('min-w-8 shrink-0 text-end text-xs text-muted-foreground tabular-nums group-aria-checked/option:text-[var(--color-text-secondary)]', dataFace)}>
        {count.toLocaleString()}
      </span>
    </DropdownMenuRadioItem>
  );
}

/**
 * The entries' filters: a search over them, which source they come from and
 * which other sets share them.
 */
export function EntryTools({ analysis, filter, onFilter, overlapValue, sets, sourceName, sources }: {
  sources: readonly string[];
  sets: ReadonlyMap<string, DraftSet>;
  analysis: SetAnalysis | null;
  filter: EntryFilter;
  overlapValue: string | null;
  sourceName: (source: string) => string;
  onFilter: (filter: EntryFilter) => void;
}) {
  const { t } = useTranslation();
  const rows = analysis?.rows ?? [];
  const perSource = new Map<string, number>();
  for (const row of rows) perSource.set(row.source, (perSource.get(row.source) ?? 0) + 1);
  const overlapping = rows.filter(row => row.also.length > 0 || row.repeat !== null).length;
  const shared = [...(analysis?.shared ?? [])].filter(([key]) => sets.has(key)).sort((a, b) => b[1] - a[1]);
  return (
    <>
      <SearchField className='min-w-24 @max-[22rem]/filters:min-w-21 in-data-[slot=popover-content]:flex-none' label={t('rules.entries.search')} onValueChange={query => onFilter({ ...filter, query })} value={filter.query} />
      <DropdownMenu>
        <FilterTrigger
          icon={filter.source === null ? <Folder /> : <SourceIcon source={filter.source} />}
          label={t('rules.entries.source')}
          source={filter.source !== null && filter.source !== OWN}
          value={filter.source === null ? null : sourceName(filter.source)}
        />
        <DropdownMenuContent align='end' className={filterMenu}>
          <DropdownMenuRadioGroup onValueChange={value => onFilter({ ...filter, source: value === '*' ? null : String(value) })} value={filter.source ?? '*'}>
            <FilterOption count={rows.length} icon={<Folder aria-hidden='true' />} name={t('rules.entries.allSources')} value='*' />
            {sources.length > 0 && <DropdownMenuSeparator className='mx-1' />}
            {sources.map(source => (
              <FilterOption
                count={perSource.get(source) ?? 0}
                icon={<SourceIcon source={source} />}
                key={source || 'own'}
                name={sourceName(source)}
                source={source !== OWN}
                value={source}
              />
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <FilterTrigger icon={<Layers />} label={t('rules.entries.overlap')} value={overlapValue} />
        <DropdownMenuContent align='end' className={filterMenu}>
          <DropdownMenuRadioGroup
            onValueChange={value => onFilter({ ...filter, overlap: String(value) })}
            value={filter.overlap}
          >
            <FilterOption count={rows.length} icon={<Layers aria-hidden='true' />} name={t('rules.entries.allEntries')} value='' />
            <FilterOption count={overlapping} icon={<Copy aria-hidden='true' />} name={t('rules.entries.overlapping')} value='*' />
            {shared.length > 0 && (
              <DropdownMenuGroup>
                <DropdownMenuSeparator className='mx-1' />
                <DropdownMenuLabel className='px-2.5 font-normal text-muted-foreground'>{t('rules.entries.withOthers')}</DropdownMenuLabel>
                {shared.map(([key, count]) => {
                  const other = sets.get(key)!;
                  const icon = ruleSetIcon(other.icon);
                  return <FilterOption count={count} icon={<icon.Icon aria-hidden='true' />} key={key} name={other.name} value={key} />;
                })}
              </DropdownMenuGroup>
            )}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** The rows near the view of a list of rows of one height. */
function useRowWindow(count: number, height: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ first: 0, last: 32 });
  useLayoutEffect(() => {
    const view = ref.current;
    if (!view) return;
    const read = () => {
      const first = Math.max(0, Math.floor(view.scrollTop / height) - OVERSCAN);
      const last = Math.ceil((view.scrollTop + view.clientHeight) / height) + OVERSCAN;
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
  }, [height]);
  return { ref, first: range.first, last: Math.min(count, range.last) };
}

function SourceLink({ source, onLocate, header }: {
  source: string;
  onLocate: (source: string) => void;
  header?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <button
      aria-label={t('rules.entries.locateSource', { source })}
      className={cn('inline-flex h-full min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md px-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary [&>svg]:size-3.5 [&>svg]:shrink-0', dataFace)}
      onClick={() => onLocate(source)}
      title={source}
      type='button'
    >
      {header && <SourceIcon source={source} />}
      <span className='truncate'>{source}</span>
      <ArrowUpRight aria-hidden='true' />
    </button>
  );
}

function Overlaps({ onOverlap, others, row }: {
  row: EntryRow;
  others: DraftSet[];
  onOverlap: (key: string, row: EntryRow) => void;
}) {
  const { t } = useTranslation();
  const [lead, ...more] = others;
  if (!lead) return null;
  const Icon = ruleSetIcon(lead.icon).Icon;
  return (
    <span className='flex h-full max-w-48 shrink-0 items-center gap-0.5 text-xs text-muted-foreground @max-[40rem]/pane:max-w-24'>
      <button
        aria-label={t('rules.entries.locateOverlap', { name: lead.name })}
        className='flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 hover:text-foreground focus-visible:outline-primary pointer-coarse:min-w-11 pointer-coarse:justify-center'
        onClick={() => onOverlap(lead.key, row)}
        title={lead.name}
        type='button'
      >
        <Icon aria-hidden='true' className='size-3.5 flex-none' />
        <span className='truncate @max-[30rem]/pane:sr-only'>{lead.name}</span>
      </button>
      {more.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={t('rules.entries.moreOverlaps', { count: more.length })}
            className='h-full cursor-pointer px-1 hover:text-foreground pointer-coarse:min-w-11'
          >
            {`+${more.length}`}
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end'>
            {more.map(other => (
              <DropdownMenuItem key={other.key} onClick={() => onOverlap(other.key, row)}>
                {other.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </span>
  );
}

/** Keep the active input mounted even when the virtual window scrolls past it. */
export function EntryTable({
  added, analysis, clearSource, filter, filteredCount, highlight, lines, loading, onEdit, onEditing, onLocate,
  onOverlap, onRemove, rows, sets, single, sourceName,
}: {
  added: ReadonlySet<string>;
  clearSource: ReactNode;
  analysis: SetAnalysis | null;
  filter: EntryFilter;
  filteredCount: string | null;
  rows: EntryRow[];
  lines: RuleLine[];
  single: string | null;
  sets: ReadonlyMap<string, DraftSet>;
  highlight: string | null;
  loading: boolean;
  sourceName: (source: string) => string;
  onEditing: () => void;
  onEdit: (lines: RuleLine[] | null) => void;
  onLocate: (source: string) => void;
  onOverlap: (key: string, row: EntryRow) => void;
  onRemove: (row: EntryRow) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<string | null>(null);
  const [height] = useState(() => window.matchMedia('(pointer: coarse)').matches ? 44 : 36);
  const { first, last, ref } = useRowWindow(rows.length, height);
  const target = highlight === null ? -1 : rows.findIndex(row => entryKey(row) === highlight);
  useLayoutEffect(() => {
    const view = ref.current;
    if (view && target >= 0) view.scrollTop = Math.max(0, target * height - view.clientHeight / 2);
  }, [ref, height, target]);
  const firstAdded = added.size > 0 ? rows.findIndex(row => added.has(entryKey(row))) : -1;
  const shownAddedRef = useRef<ReadonlySet<string> | null>(null);
  useLayoutEffect(() => {
    const view = ref.current;
    if (!view || firstAdded < 0 || shownAddedRef.current === added) return;
    shownAddedRef.current = added;
    view.scrollTop = Math.max(0, firstAdded * height - view.clientHeight / 2);
  }, [added, firstAdded, height, ref]);
  const total = analysis?.rows.length ?? 0;
  const visible = Array.from({ length: last - first }, (_, index) => index + first);
  if (editing) {
    const index = rows.findIndex(row => entryKey(row) === editing);
    if (index >= 0 && index < first) visible.unshift(index);
    else if (index >= last) visible.push(index);
  }

  let state: ReactNode = null;
  if (!analysis || (loading && total === 0)) state = <SubscriptionContentState loading />;
  else if (rows.length === 0) state = <SubscriptionContentState kind={total ? 'search' : 'rules'} title={t(total ? 'rules.entries.noMatch' : 'rules.entries.none')} />;
  return (
    <>
      <div className={cn(columns, 'h-8 flex-none border-y bg-[var(--color-surface-raised)] text-xs whitespace-nowrap text-[var(--color-text-faint)] pointer-coarse:h-11')}>
        <span className={typeColumn}>{t('rules.entries.head.kind')}</span>
        <span className='flex flex-1 items-baseline gap-1.5'>
          {t('rules.entries.head.value')}
          {filteredCount && <span className={cn('tabular-nums', dataFace)} role='status'>{filteredCount}</span>}
        </span>
        {single === null
          ? total > 0 && <span className={sourceColumn}>{t('rules.entries.head.source')}</span>
          : single === OWN
            ? <span className='pe-2'>{sourceName(OWN)}</span>
            : <SourceLink header onLocate={onLocate} source={single} />}
        {clearSource}
      </div>
      <ScrollArea className='min-h-0 flex-1' contentClassName='flex flex-col' viewportRef={ref}>
        {state ?? (
          <ul aria-label={t('rules.tabs.entries')} className='relative transition-none' style={{ height: rows.length * height }}>
            {visible.map((index) => {
              const row = rows[index]!;
              const key = entryKey(row);
              const manual = row.source === OWN;
              const also = [...row.also]
                .sort((a, b) => Number(b === filter.overlap) - Number(a === filter.overlap))
                .map(key => sets.get(key))
                .filter((each): each is DraftSet => each !== undefined && !each.removed);
              const marked = key === highlight;
              const start = () => !editing && setEditing(key);
              return (
                <li
                  aria-current={marked || undefined}
                  className={cn(
                    columns,
                    'group/entry absolute inset-x-0 border-b text-compact whitespace-nowrap transition-none',
                    marked && 'bg-accent',
                    added.has(key) && 'before:absolute before:inset-y-2 before:start-0 before:w-0.5 before:rounded-full before:bg-primary',
                  )}
                  key={key}
                  style={{ top: index * height, height }}
                >
                  <span className={cn(typeColumn, 'text-xs text-[var(--color-text-faint)]')}>{t(`rules.kind.${row.kind}`)}</span>
                  {key === editing
                    ? (
                        <RuleEntryEditor
                          lines={lines}
                          onEdit={(next) => {
                            setEditing(null);
                            onEdit(next);
                          }}
                          onEditing={onEditing}
                          row={row}
                        />
                      )
                    : (
                        <>
                          <span
                            className='flex h-full min-w-0 flex-1 items-center gap-2'
                            onDoubleClick={manual ? start : undefined}
                          >
                            <span className={cn('min-w-0 truncate', dataFace)} title={row.value}>{row.value}</span>
                            {row.repeat !== null && (
                              <Tooltip>
                                <TooltipTrigger render={<span className='flex-none rounded-full bg-[var(--color-surface-raised)] px-1.5 text-xs leading-4.5 text-muted-foreground' />}>
                                  {t('rules.entries.repeat')}
                                </TooltipTrigger>
                                <TooltipContent>{t('rules.entries.repeatIn', { source: sourceName(row.repeat) })}</TooltipContent>
                              </Tooltip>
                            )}
                          </span>
                          {also.length > 0 && <Overlaps onOverlap={onOverlap} others={also} row={row} />}
                          {manual
                            ? (
                                <span className={cn('relative flex h-full items-center', single === null && 'w-48 max-w-1/3 flex-none @max-[40rem]/pane:w-auto')}>
                                  {single === null && <span className='truncate text-xs text-muted-foreground @max-[40rem]/pane:hidden'>{sourceName(OWN)}</span>}
                                  <span className='ms-auto flex opacity-0 group-focus-within/entry:opacity-100 group-hover/entry:opacity-100 pointer-coarse:opacity-100'>
                                    <IconAction label={t('rules.entries.edit', { value: row.value })} onClick={start} size='icon-xs'>
                                      <PencilLine aria-hidden='true' />
                                    </IconAction>
                                    <IconAction label={t('rules.entries.remove', { value: row.value })} onClick={() => onRemove(row)} size='icon-xs'>
                                      <X aria-hidden='true' />
                                    </IconAction>
                                  </span>
                                </span>
                              )
                            : single === null && (
                              <span className={cn(sourceColumn, 'flex h-full items-center')}>
                                <SourceLink onLocate={onLocate} source={row.source} />
                              </span>
                            )}
                        </>
                      )}
                </li>
              );
            })}
          </ul>
        )}
      </ScrollArea>
    </>
  );
}

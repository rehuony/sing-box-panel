import type { ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { ArrowUpRight, ChevronDown, Copy, Folder, Layers, PencilLine, X } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@shared/components/ui/dropdown-menu';

import type { RuleLine } from '@/api/api-client';
import type { EntryRow, SetAnalysis } from '@/utils/rule-overlaps';

import { OWN } from '@/utils/rule-overlaps';
import { IconAction } from '@/components/icon-action';
import { ruleSetIcon } from '@/constants/rule-set-icons';
import { LoadingState } from '@/components/loading-state';
import { SubscriptionContentState } from '@/components/subscription-content-state';

import type { DraftSet } from './use-rules-draft';
import type { EntryCounts, EntryFilter } from './rule-entry-filter';

import { LINE_KINDS } from './rule-lines';
import { SourceIcon } from './rule-sources';
import { listFailure } from './list-failure';
import { entryKey } from './rule-entry-filter';
import { RuleEntryEditor } from './rule-entry-editor';

/** Rows drawn beyond the view on each side. */
const OVERSCAN = 8;
const dataFace = 'font-[family-name:var(--font-data)]';
// The heading and every virtual row share the tracks, even when a column has no matches.
const columns = 'grid grid-cols-[5rem_minmax(0,1fr)_7rem_min(14rem,33%)] items-center gap-3 ps-4 pe-2 @max-[40rem]/pane:grid-cols-[4.5rem_minmax(0,1fr)_5rem_30%] @max-[30rem]/pane:grid-cols-[2.75rem_minmax(0,1fr)_2.75rem_29%] @max-[30rem]/pane:gap-1 @max-[30rem]/pane:ps-2';

// Keep the distinguishing end of a subscription path or identifier in view.
function FilterName({ name, source }: { name: string; source?: boolean }) {
  return (
    <span className='min-w-0 flex-1 truncate text-left' dir={source ? 'rtl' : undefined} title={name}>
      {source ? <bdi dir='ltr'>{name}</bdi> : name}
    </span>
  );
}

const chevron = 'size-3.5 flex-none transition-transform duration-[var(--dur-short)] group-data-popup-open:rotate-180 motion-reduce:transition-none';
const filterTrigger = 'group -ms-1.5 flex h-(--control-height-xs) min-w-0 max-w-full cursor-pointer items-center justify-self-start gap-1 rounded-md px-1.5 @max-[30rem]/pane:-ms-0.5 @max-[30rem]/pane:gap-0 @max-[30rem]/pane:px-0.5 hover:bg-[var(--color-hover)] hover:text-foreground focus-visible:outline-primary data-popup-open:bg-[var(--color-hover)]';
const filterMenu = 'w-80 max-w-[calc(100vw-1.5rem)] min-w-0 p-1.5';

function FilterOption({ count, icon, name, source, value }: {
  count: number;
  icon?: ReactNode;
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

function KindFilter({ counts, onChange, value }: {
  counts: EntryCounts;
  value: EntryFilter['kind'];
  onChange: (kind: EntryFilter['kind']) => void;
}) {
  const { t } = useTranslation();
  const label = t('rules.entries.head.kind');
  if (counts.kinds.size < 2) return <span>{label}</span>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn(filterTrigger, value && 'bg-accent text-foreground')}>
        <FilterName name={value ? t(`rules.kind.${value}`) : label} />
        <ChevronDown aria-hidden='true' className={chevron} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align='start' className={filterMenu}>
        <DropdownMenuRadioGroup onValueChange={next => onChange(next as EntryFilter['kind'])} value={value}>
          <FilterOption count={counts.total} name={t('rules.entries.allKinds')} value='' />
          <DropdownMenuSeparator className='mx-1' />
          {LINE_KINDS.map(kind => kind !== 'list' && counts.kinds.has(kind) && (
            <FilterOption count={counts.kinds.get(kind)!} key={kind} name={t(`rules.kind.${kind}`)} value={kind} />
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SourceFilter({ counts, onSource, source, sourceName, sources }: {
  counts: EntryCounts;
  sources: readonly string[];
  source: string | null;
  sourceName: (source: string) => string;
  onSource: (source: string | null) => void;
}) {
  const { t } = useTranslation();
  if (sources.length < 2) return <span>{t('rules.entries.source')}</span>;
  const label = source === null ? t('rules.entries.source') : sourceName(source);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={source === null ? label : t('rules.entries.sourceOf', { name: label })}
        className={cn(
          filterTrigger,
          source !== null && 'bg-accent text-foreground',
          source !== null && source !== OWN && dataFace,
        )}
      >
        <FilterName name={label} source={source !== null && source !== OWN} />
        <ChevronDown aria-hidden='true' className={chevron} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align='start' className={filterMenu}>
        <DropdownMenuRadioGroup onValueChange={value => onSource(value === '*' ? null : String(value))} value={source ?? '*'}>
          <FilterOption count={counts.total} icon={<Folder aria-hidden='true' />} name={t('rules.entries.allSources')} value='*' />
          <DropdownMenuSeparator className='mx-1' />
          {sources.map(each => (
            <FilterOption
              count={counts.sources.get(each) ?? 0}
              icon={<SourceIcon source={each} />}
              key={each}
              name={sourceName(each)}
              source={each !== OWN}
              value={each}
            />
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function OverlapHeading({ analysis, onChange, overlapping, sets, value }: {
  analysis: SetAnalysis | null;
  sets: ReadonlyMap<string, DraftSet>;
  overlapping: number;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const label = t('rules.entries.overlap');
  if (!analysis || !overlapping) return <span>{label}</span>;
  const shared = [...analysis.shared].filter(([key]) => sets.has(key)).sort((a, b) => b[1] - a[1]);
  const selected = sets.get(value);
  const className = cn(filterTrigger, value && 'bg-accent text-foreground');
  const name = (
    <>
      <span className='truncate'>{selected?.name ?? label}</span>
      <span className={cn(dataFace, 'tabular-nums @max-[30rem]/pane:hidden')}>
        {(analysis.shared.get(value) ?? overlapping).toLocaleString()}
      </span>
    </>
  );
  if (!shared.some(([, count]) => count < overlapping)) {
    return (
      <button aria-label={label} aria-pressed={!!value} className={className} onClick={() => onChange(value ? '' : '*')} type='button'>
        {name}
      </button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={selected ? t('rules.entries.with', { name: selected.name }) : label}
        className={className}
      >
        {name}
        <ChevronDown aria-hidden='true' className={chevron} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' className={filterMenu}>
        <DropdownMenuRadioGroup onValueChange={next => onChange(String(next))} value={value}>
          <FilterOption count={analysis.rows.length} icon={<Layers aria-hidden='true' />} name={t('rules.entries.allEntries')} value='' />
          <FilterOption count={overlapping} icon={<Copy aria-hidden='true' />} name={t('rules.entries.overlapping')} value='*' />
          <DropdownMenuGroup>
            <DropdownMenuSeparator className='mx-1' />
            <DropdownMenuLabel className='px-2.5 font-normal text-muted-foreground'>{t('rules.entries.withOthers')}</DropdownMenuLabel>
            {shared.map(([key, count]) => {
              const other = sets.get(key)!;
              const icon = ruleSetIcon(other.icon);
              return <FilterOption count={count} icon={<icon.Icon aria-hidden='true' />} key={key} name={other.name} value={key} />;
            })}
          </DropdownMenuGroup>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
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

function SourceLink({ source, onLocate }: {
  source: string;
  onLocate: (source: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      aria-label={t('rules.entries.locateSource', { source })}
      className={cn('-ms-1 inline-flex h-full min-w-0 max-w-full cursor-pointer items-center justify-self-start gap-1.5 rounded-md px-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary [&>svg]:size-3.5 [&>svg]:shrink-0', dataFace)}
      onClick={() => onLocate(source)}
      title={source}
      type='button'
    >
      <FilterName name={source} source />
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
    <span className='flex h-full min-w-0 items-center gap-0.5 text-xs text-muted-foreground @max-[30rem]/pane:gap-0'>
      <button
        aria-label={t('rules.entries.locateOverlap', { name: lead.name })}
        className='-ms-1 flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 hover:text-foreground focus-visible:outline-primary pointer-coarse:justify-center pointer-coarse:only:min-w-11'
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
            className='h-full cursor-pointer px-1 hover:text-foreground @max-[30rem]/pane:px-0.5'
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
  added, analysis, clearFilters, counts, downloadError, filter, filteredCount, highlight, lines, loading,
  onEdit, onEditing, onFilter, onLocate, onOverlap, onRemove, rows, sets, sourceName, sources,
}: {
  added: ReadonlySet<string>;
  clearFilters: ReactNode;
  sources: readonly string[];
  onFilter: (filter: EntryFilter) => void;
  counts: EntryCounts;
  downloadError?: string;
  analysis: SetAnalysis | null;
  filter: EntryFilter;
  filteredCount: string | null;
  rows: EntryRow[];
  lines: RuleLine[];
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
  const target = useMemo(() => highlight === null ? -1 : rows.findIndex(row => entryKey(row) === highlight),
    [highlight, rows]);
  useLayoutEffect(() => {
    const view = ref.current;
    if (view && target >= 0) view.scrollTop = Math.max(0, target * height - view.clientHeight / 2);
  }, [ref, height, target]);
  const firstAdded = useMemo(() => added.size > 0 ? rows.findIndex(row => added.has(entryKey(row))) : -1,
    [added, rows]);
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
  if (!analysis || (loading && total === 0)) state = <LoadingState className='min-h-40 flex-1' fullScreen={false} label={t('rules.entries.loading')} />;
  else if (!total && downloadError) state = <SubscriptionContentState kind='rules' title={t('rules.list.failed', { reason: listFailure(downloadError, t) })} />;
  else if (rows.length === 0) state = <SubscriptionContentState kind={total ? 'search' : 'rules'} title={t(total ? 'rules.entries.noMatch' : 'rules.entries.none')} />;
  return (
    <>
      <div className={cn(columns, 'h-8 flex-none border-y bg-[var(--color-surface-raised)] text-xs whitespace-nowrap text-[var(--color-text-faint)] pointer-coarse:h-11')}>
        <KindFilter counts={counts} onChange={kind => onFilter({ ...filter, kind })} value={filter.kind} />
        <span className='flex min-w-0 items-center gap-1.5 @max-[30rem]/pane:gap-0.5'>
          <span>{t('rules.entries.head.value')}</span>
          {filteredCount && (
            <span className={cn('truncate tabular-nums', dataFace)} role='status' title={filteredCount}>
              <span className='@max-[24rem]/pane:sr-only'>{filteredCount}</span>
              <span aria-hidden='true' className='@min-[24rem]/pane:hidden'>{rows.length.toLocaleString()}</span>
            </span>
          )}
          {clearFilters}
        </span>
        <OverlapHeading
          analysis={analysis}
          onChange={overlap => onFilter({ ...filter, overlap })}
          overlapping={counts.overlapping}
          sets={sets}
          value={filter.overlap}
        />
        <SourceFilter
          counts={counts}
          onSource={source => onFilter({ ...filter, source })}
          source={filter.source}
          sourceName={sourceName}
          sources={sources}
        />
      </div>
      <ScrollArea className='min-h-0 flex-1' contentClassName='flex flex-col' viewportRef={ref}>
        {state ?? (
          <ul aria-label={t('rules.tabs.entries')} className='relative transition-none' style={{ height: rows.length * height }}>
            {visible.map((index) => {
              const row = rows[index]!;
              const key = entryKey(row);
              const manual = row.source === OWN;
              const also = [...(row.also ?? [])]
                .sort((a, b) => Number(b === filter.overlap) - Number(a === filter.overlap))
                .map(key => sets.get(key))
                .filter(each => each !== undefined);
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
                  <span className='truncate text-xs text-[var(--color-text-faint)]'>{t(`rules.kind.${row.kind}`)}</span>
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
                            className='flex h-full min-w-0 items-center gap-1'
                            onDoubleClick={manual ? start : undefined}
                          >
                            <span className={cn('min-w-0 truncate', dataFace)} title={row.value}>{row.value}</span>
                          </span>
                          <span className='flex h-full min-w-0 items-center gap-1'>
                            {row.repeat !== undefined && (
                              <Tooltip>
                                <TooltipTrigger render={<span className='flex-none rounded-full bg-[var(--color-surface-raised)] px-1.5 text-xs leading-4.5 text-muted-foreground' />}>
                                  {also.length ? <Copy aria-label={t('rules.entries.repeat')} className='size-3.5' /> : t('rules.entries.repeat')}
                                </TooltipTrigger>
                                <TooltipContent>{t('rules.entries.repeatIn', { source: sourceName(row.repeat) })}</TooltipContent>
                              </Tooltip>
                            )}
                            {also.length > 0 && <Overlaps onOverlap={onOverlap} others={also} row={row} />}
                          </span>
                          {manual
                            ? (
                                <span className='flex h-full min-w-0 items-center gap-1'>
                                  <span className='truncate text-xs text-muted-foreground @max-[30rem]/pane:group-hover/entry:hidden @max-[30rem]/pane:group-focus-within/entry:hidden @max-[30rem]/pane:pointer-coarse:hidden'>{sourceName(OWN)}</span>
                                  <span className='ms-auto flex opacity-0 group-focus-within/entry:opacity-100 group-hover/entry:opacity-100 pointer-coarse:opacity-100 @max-[30rem]/pane:absolute @max-[30rem]/pane:end-2'>
                                    <IconAction label={t('rules.entries.edit', { value: row.value })} onClick={start} size='icon-xs'>
                                      <PencilLine aria-hidden='true' />
                                    </IconAction>
                                    <IconAction label={t('rules.entries.remove', { value: row.value })} onClick={() => onRemove(row)} size='icon-xs'>
                                      <X aria-hidden='true' />
                                    </IconAction>
                                  </span>
                                </span>
                              )
                            : <SourceLink onLocate={onLocate} source={row.source} />}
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

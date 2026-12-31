import type { EditorView } from '@codemirror/view';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { toast } from '@shared/components/ui/toast-manager';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardCopy, CopyPlus, PencilLine, Route, Trash2, TriangleAlert, X } from 'lucide-react';

import type { RuleLine, RuleListStatus } from '@/api/api-client';
import type { EntryRow, SetAnalysis } from '@/utils/rule-overlaps';

import { OWN } from '@/utils/rule-overlaps';
import { IconAction } from '@/components/icon-action';
import { SearchField } from '@/components/search-field';
import { LoadingState } from '@/components/loading-state';
import { listsOf, ownOf } from '@/hooks/use-rule-set-matches';
import { CardToolbar, StripAction, StripDivider } from '@/components/title-strip';

import type { DraftSet } from './use-rules-draft';
import type { EntryFilter } from './rule-entry-filter';

import { EntryTable } from './rule-entries';
import { SourceList } from './rule-sources';
import { RuleAddDialog } from './rule-add-dialog';
import { RuleSetIconMenu } from './rule-set-icon-menu';
import { readLines, sameLines, selectLine, textOf } from './rule-lines';
import { countEntries, entryKey, filterRows, noFilter } from './rule-entry-filter';

export type RuleTab = 'entries' | 'sources' | 'text';

const RuleText = lazy(() => import('./rule-text').then(module => ({ default: module.RuleText })));

const dataFace = 'font-[family-name:var(--font-data)]';
const tabCount = cn('text-xs font-normal text-[var(--color-text-faint)] tabular-nums', dataFace);
const setAction = 'text-[var(--color-text-secondary)] hover:text-foreground @max-[38rem]/pane:w-(--control-height-sm) @max-[38rem]/pane:px-0';
const setActionLabel = '@max-[38rem]/pane:sr-only';

/**
 * The set's name as text with a rename action after it; double-clicking the
 * name renames it too. On a touch screen a tap on the name renames it, and
 * the action, at full touch size wider than the name can spare, is left to
 * assistive technology. Renaming turns the name into a terminal line in its
 * place, the prompt hanging in the gap before it: Enter or leaving keeps the
 * new name, Escape restores the old one, and a missing or taken name turns
 * the prompt to danger, keeps the line open on Enter and is let go on leaving.
 */
function RuleSetName({ name, onRename, onRenameEnd, startRenaming, takenNames }: {
  name: string;
  /** Names the other sets use. */
  takenNames: readonly string[];
  /** Whether the line opens at once, as for a set just made. */
  startRenaming: boolean;
  onRename: (name: string) => void;
  onRenameEnd: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(startRenaming ? name : null);
  const inputRef = useRef<HTMLInputElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  // Leaving by keyboard hands focus back to the rename action; the line's blur on removal is not a second leave.
  const returnFocusRef = useRef(false);
  const openRef = useRef(startRenaming);
  const editing = draft !== null;
  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (returnFocusRef.current) {
      returnFocusRef.current = false;
      actionRef.current?.focus();
    }
  }, [editing]);

  function problem(value: string): string | null {
    const trimmed = value.trim();
    if (!trimmed) return t('rules.nameMissing');
    return takenNames.some(each => each.trim().toLowerCase() === trimmed.toLowerCase()) ? t('rules.nameUsed', { name: trimmed }) : null;
  }

  function start() {
    openRef.current = true;
    setDraft(name);
  }

  function finish(keep: boolean, byKeyboard: boolean) {
    if (draft === null || !openRef.current) return;
    if (keep) {
      const issue = problem(draft);
      if (issue) toast.add({ title: issue, type: 'error' });
      if (issue && byKeyboard) return;
      if (!issue && draft.trim() !== name) onRename(draft.trim());
    }
    openRef.current = false;
    returnFocusRef.current = byKeyboard;
    setDraft(null);
    onRenameEnd();
  }

  // The rest face matches the line's, so the name keeps its place either way.
  const face = 'text-base font-semibold md:text-sm';
  if (editing) {
    const issue = problem(draft);
    return (
      <div className='relative flex min-w-0 flex-1 items-center ms-3'>
        <span
          aria-hidden='true'
          className={cn('absolute end-full top-1/2 me-1 -translate-y-1/2 text-sm', dataFace, issue ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-highlight-yellow)]')}
        >
          λ
        </span>
        <input
          aria-invalid={issue ? true : undefined}
          aria-label={t('rules.name')}
          autoComplete='off'
          className={cn('terminal-input h-8 min-w-0 flex-1 bg-transparent p-0 text-foreground outline-none', face)}
          data-slot='terminal-input'
          maxLength={128}
          onBlur={() => finish(true, false)}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              finish(true, true);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              finish(false, true);
            }
          }}
          ref={inputRef}
          spellCheck={false}
          value={draft}
        />
      </div>
    );
  }
  return (
    <div className='flex min-w-0 flex-1 items-center gap-1 ms-3'>
      <span
        className={cn('min-w-0 cursor-default truncate leading-8 select-none', face, problem(name) && 'text-[var(--color-danger-text)]')}
        onDoubleClick={start}
        onPointerUp={event => (event.pointerType === 'touch' || event.pointerType === 'pen') && start()}
        title={name}
      >
        {name}
      </span>
      <IconAction
        className='flex-none text-[var(--color-text-faint)] hover:text-foreground [@media(pointer:coarse)]:sr-only'
        label={t('rules.rename')}
        onClick={start}
        ref={actionRef}
        size='icon-xs'
      >
        <PencilLine aria-hidden='true' />
      </IconAction>
    </div>
  );
}

/** A set's lines from its lists and its own lines, the lists first. */
function compose(lists: readonly string[], own: readonly RuleLine[]): RuleLine[] {
  return [...lists.map(value => ({ kind: 'list' as const, value })), ...own];
}

/**
 * One rule set: its icon and name, where its traffic goes in the network,
 * copying its text, a copy of it and deleting it; then its entries with
 * where each comes from and which other sets share it, its sources in their
 * order, or all of it as rule text. Text that does not read stays open, and
 * marked, until it is fixed.
 */
export function RuleSetPane({
  analysis, entryCount, highlight, loading, onChange, onDelete, onDuplicate, onOverlap, onRefresh, onRenameEnd, onRoute,
  onTabChange, refreshing, set, sets, startRenaming = false, statuses, tab, takenNames,
}: {
  set: DraftSet;
  sets: ReadonlyMap<string, DraftSet>;
  analysis: SetAnalysis | null;
  /** Whether a list the set names is still being read. */
  loading: boolean;
  entryCount: number;
  statuses: ReadonlyMap<string, RuleListStatus>;
  refreshing: ReadonlySet<string>;
  /** The entry a search found, which the entries mark. */
  highlight: string | null;
  /** Names the other sets use. */
  takenNames: readonly string[];
  /** Whether its name opens for renaming at once, as for a set just made. */
  startRenaming?: boolean;
  onRenameEnd: () => void;
  onChange: (patch: Partial<DraftSet>, invalid?: boolean) => void;
  onDelete?: () => void;
  onDuplicate: () => void;
  onOverlap: (key: string, row: EntryRow) => void;
  onRoute: () => void;
  onRefresh: (source: string) => void;
  tab: RuleTab;
  onTabChange: (tab: RuleTab) => void;
}) {
  const { t } = useTranslation();
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState<EntryFilter>(noFilter);
  const [sourceFocus, setSourceFocus] = useState<string | null>(null);
  const [definition, setDefinition] = useState<{ value: string; lines: RuleLine[]; unread: number[] } | null>(null);
  // Keep what the user typed, but follow a newly fetched definition when the set is clean.
  const raw = definition && sameLines(definition.lines, set.lines) ? definition : null;
  const text = raw?.value ?? (tab === 'text' ? textOf(set) : '');
  const unread = raw?.unread ?? [];
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set());
  const [addedSources, setAddedSources] = useState<ReadonlySet<string>>(() => new Set());
  const editorRef = useRef<EditorView | null>(null);
  const lists = listsOf(set);
  const own = ownOf(set);
  const sources = own.length ? [OWN, ...lists] : lists;
  const counts = useMemo(() => countEntries(analysis?.rows ?? []), [analysis]);
  // A refresh or an edit can remove a filter choice while this pane stays open.
  const lostSource = filter.source !== null && (sources.length < 2 || !sources.includes(filter.source));
  const ready = analysis && !loading;
  const lostKind = ready && filter.kind && (counts.kinds.size < 2 || !counts.kinds.has(filter.kind));
  const lostOverlap = ready && filter.overlap && (filter.overlap === '*' ? !counts.overlapping : !analysis.shared.has(filter.overlap));
  if (lostSource || lostOverlap || lostKind) {
    setFilter({
      query: filter.query,
      kind: lostKind ? '' : filter.kind,
      source: lostSource ? null : filter.source,
      overlap: lostOverlap ? '' : filter.overlap,
    });
  }
  const hasColumnFilter = filter.source !== null || !!filter.overlap || !!filter.kind;
  const filtered = hasColumnFilter || !!filter.query.trim();
  const rows = useMemo(() => {
    if (tab !== 'entries' || !analysis) return [];
    return filtered ? filterRows(analysis.rows, filter) : analysis.rows;
  }, [analysis, tab, filtered, filter]);
  const total = entryCount.toLocaleString();
  const sourceName = (source: string) => source === OWN ? t('rules.sources.own') : source;

  function canFinishEdit() {
    if (set.editing) toast.add({ title: t('rules.entries.finishEdit'), type: 'warning' });
    return !set.editing;
  }

  function switchTab(next: RuleTab) {
    if (next === tab || !canFinishEdit()) return;
    if (tab === 'text' && unread.length > 0) {
      toast.add({ title: t('rules.text.stay', { line: unread[0], text: text.split(/\r?\n/)[unread[0]! - 1]?.trim() ?? '' }), type: 'error' });
      return;
    }
    setDefinition(null);
    setSourceFocus(null);
    onTabChange(next);
  }

  function editText(value: string) {
    const parsed = readLines(value);
    const invalid = parsed.refused.length > 0;
    const lines = invalid ? set.lines : parsed.lines;
    setDefinition({ value, lines, unread: parsed.refused });
    if (!invalid) setFilter(noFilter);
    onChange({ lines }, invalid);
  }

  /** Adds new lines: entries to its own lines, lists to its sources; the entries are marked in the list. */
  function add(lines: readonly RuleLine[]) {
    const entries = lines.filter(line => line.kind !== 'list');
    const sources = lines.filter(line => line.kind === 'list').map(line => line.value);
    onChange({ lines: compose([...lists, ...sources], [...own, ...entries]) });
    setFilter(noFilter);
    setSourceFocus(null);
    onTabChange(sources.length ? 'sources' : 'entries');
    setAddedSources(new Set(sources));
    setAdded(new Set(entries.map(line => entryKey({ source: OWN, ...line }))));
  }

  async function copy() {
    const value = tab === 'text' ? text : textOf(set);
    try {
      await navigator.clipboard.writeText(value);
      toast.add({ title: t('rules.copied', { count: value.split('\n').filter(line => line.trim()).length }), type: 'success' });
    } catch {
      toast.add({ title: t('rules.copyFailed'), type: 'error' });
    }
  }

  function finishEdit(lines: RuleLine[] | null) {
    if (filtered && lines && lines !== set.lines) {
      const changed = lines.find((line, i) => line !== set.lines[i])!;
      if (filter.overlap || !changed.value.includes(filter.query.trim().toLowerCase())) {
        setFilter({ ...noFilter, source: filter.source, kind: filter.kind });
        setAdded(new Set([entryKey({ source: OWN, ...changed })]));
      }
    }
    onChange({ editing: false, lines: lines ?? set.lines });
  }

  function removeRow(row: EntryRow) {
    if (!canFinishEdit()) return;
    onChange({ lines: set.lines.filter(line => !(line.kind === row.kind && line.value === row.value)) });
  }

  function moveList(from: string, to: string) {
    const next = [...lists];
    const start = next.indexOf(from);
    const end = next.indexOf(to);
    if (start < 0 || end < 0) return;
    next.splice(end, 0, next.splice(start, 1)[0]!);
    onChange({ lines: compose(next, own) });
  }

  function removeList(source: string) {
    onChange({ lines: compose(lists.filter(each => each !== source), own) });
    toast.add({ title: t('rules.sources.removed', { source }), type: 'success' });
  }

  function changeFilter(next: EntryFilter) {
    if (canFinishEdit()) setFilter(next);
  }

  const clearFilters = hasColumnFilter && (
    <IconAction
      label={t('rules.entries.clearFilters')}
      onClick={() => changeFilter(noFilter)}
      size='icon-xs'
      variant='flat'
    >
      <X aria-hidden='true' />
    </IconAction>
  );

  let action = null;
  if (tab === 'text') {
    const first = unread[0];
    if (first !== undefined) {
      action = (
        <StripAction
          className='text-[var(--color-warning-text)]'
          icon={<TriangleAlert aria-hidden='true' data-icon='inline-start' />}
          label={unread.length > 1 ? t('rules.text.unreadMany', { line: first, count: unread.length - 1 }) : t('rules.text.unread', { line: first })}
          onClick={() => selectLine(editorRef.current, first)}
        />
      );
    } else {
      action = (
        <span className='text-xs text-muted-foreground tabular-nums'>
          {t('rules.text.subscriptions', { count: lists.length })}
          {' · '}
          {t('rules.text.manual', { count: own.length })}
        </span>
      );
    }
  }

  return (
    <section aria-label={set.name} className='@container/pane flex min-h-0 min-w-0 flex-1 flex-col'>
      <CardToolbar className='gap-1 @max-[30rem]/pane:gap-0 @max-[40rem]/pane:px-2'>
        <RuleSetIconMenu onChange={icon => onChange({ icon })} value={set.icon} variant='toolbar' />
        <RuleSetName
          name={set.name}
          onRename={name => onChange({ name })}
          onRenameEnd={onRenameEnd}
          startRenaming={startRenaming}
          takenNames={takenNames}
        />
        <div className='ms-auto flex items-center justify-end gap-1 @max-[30rem]/pane:gap-0 @max-[21rem]/pane:basis-full @max-[24rem]/pane:pointer-coarse:basis-full'>
          {tab !== 'text' && (
            <RuleAddDialog
              current={set.lines}
              onAdd={add}
              onOpenChange={open => (!open || canFinishEdit()) && setAdding(open)}
              open={adding}
            />
          )}
          <StripAction className={setAction} icon={<Route aria-hidden='true' data-icon='inline-start' />} label={t('rules.route')} labelClassName={setActionLabel} onClick={onRoute} />
          <StripAction className={setAction} icon={<ClipboardCopy aria-hidden='true' data-icon='inline-start' />} label={t('rules.copyText')} labelClassName={setActionLabel} onClick={copy} />
          <StripAction className={setAction} icon={<CopyPlus aria-hidden='true' data-icon='inline-start' />} label={t('rules.duplicate')} labelClassName={setActionLabel} onClick={onDuplicate} />
          <StripDivider className='mx-1' />
          <IconAction aria-haspopup='dialog' className='text-[var(--color-danger-text)]' disabled={!onDelete} label={t('common.delete')} onClick={onDelete} variant='flat'>
            <Trash2 aria-hidden='true' />
          </IconAction>
        </div>
      </CardToolbar>
      <CardToolbar className='border-b-0 @max-[40rem]/pane:px-2 @min-[38rem]/pane:flex-nowrap'>
        <Tabs className='min-w-0 max-w-full flex-none' onValueChange={value => switchTab(value as RuleTab)} value={tab}>
          <TabsList aria-label={t('rules.tabs.label')} className='max-w-full flex-none justify-start overflow-x-auto [scrollbar-width:none] *:data-[slot=tabs-trigger]:flex-none @max-[56rem]/pane:*:data-[slot=tabs-trigger]:px-1.5 @max-[24rem]/pane:*:data-[slot=tabs-trigger]:min-w-11 @max-[24rem]/pane:*:data-[slot=tabs-trigger]:px-1 @max-[24rem]/pane:*:data-[slot=tabs-trigger]:text-compact' variant='pill'>
            <TabsTrigger value='entries'>
              {t('rules.tabs.entries')}
              <span className={tabCount}>{total}</span>
            </TabsTrigger>
            <TabsTrigger value='sources'>
              {t('rules.tabs.sources')}
              <span className={tabCount}>{sources.length}</span>
            </TabsTrigger>
            <TabsTrigger value='text'>{t('rules.tabs.text')}</TabsTrigger>
          </TabsList>
        </Tabs>
        {tab === 'entries' && (
          <SearchField
            className='min-w-32'
            label={t('rules.entries.search')}
            onValueChange={query => changeFilter({ ...filter, query })}
            value={filter.query}
          />
        )}
        {action && <div className='ms-auto flex items-center'>{action}</div>}
      </CardToolbar>
      {tab === 'entries'
        ? (
            <EntryTable
              added={added}
              analysis={analysis}
              clearFilters={clearFilters}
              counts={counts}
              downloadError={lists.map(source => statuses.get(source)?.last_error).find(Boolean)}
              filter={filter}
              filteredCount={filtered && analysis && !loading ? t('rules.entries.shown', { shown: rows.length.toLocaleString(), total }) : null}
              lines={set.lines}
              onEdit={finishEdit}
              onEditing={() => onChange({ editing: true })}
              onLocate={(source) => {
                if (!canFinishEdit()) return;
                setSourceFocus(source);
                onTabChange('sources');
              }}
              onOverlap={onOverlap}
              onFilter={changeFilter}
              rows={rows}
              sources={sources}
              highlight={highlight}
              loading={loading}
              onRemove={removeRow}
              sets={sets}
              sourceName={sourceName}
            />
          )
        : null}
      {tab === 'sources'
        ? (
            <SourceList
              added={addedSources}
              highlight={sourceFocus}
              lists={lists}
              onMove={moveList}
              onRefresh={onRefresh}
              onRemove={removeList}
              onShow={(source) => {
                if (source === OWN && own.length === 0) {
                  setAdding(true);
                  return;
                }
                setSourceFocus(null);
                setFilter(sources.length > 1 ? { ...noFilter, source } : noFilter);
                onTabChange('entries');
              }}
              ownCount={own.length}
              refreshing={refreshing}
              statuses={statuses}
            />
          )
        : null}
      {tab === 'text' && (
        <Suspense fallback={<LoadingState className='border-t' fullScreen={false} label={t('common.loading')} />}>
          <RuleText label={t('rules.text.label', { name: set.name })} onChange={editText} ref={editorRef} value={text} />
        </Suspense>
      )}
    </section>
  );
}

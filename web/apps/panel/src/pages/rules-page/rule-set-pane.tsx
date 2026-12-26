import type { EditorView } from '@codemirror/view';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { useEffect, useRef, useState } from 'react';
import { toast } from '@shared/components/ui/toast-manager';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { ClipboardCopy, CopyPlus, ListFilter, PencilLine, Route, Trash2, TriangleAlert } from 'lucide-react';

import type { RuleLine, RuleListStatus } from '@/api/api-client';
import type { EntryRow, SetAnalysis } from '@/utils/rule-overlaps';

import { OWN } from '@/utils/rule-overlaps';
import { IconAction } from '@/components/icon-action';
import { listsOf, ownOf } from '@/hooks/use-rule-set-matches';
import { CardToolbar, FilterPopover, StripAction, StripDivider } from '@/components/title-strip';

import type { DraftSet } from './use-rules-draft';
import type { EntryFilter } from './rule-entry-filter';

import { RuleText } from './rule-text';
import { SourceList } from './rule-sources';
import { RuleAddDialog } from './rule-add-dialog';
import { RuleSetIconMenu } from './rule-set-icon-menu';
import { EntryTable, EntryTools } from './rule-entries';
import { entryKey, noFilter } from './rule-entry-filter';
import { readLines, selectLine, textOf, unreadLines } from './rule-lines';

type Tab = 'entries' | 'sources' | 'text';

const dataFace = 'font-[family-name:var(--font-data)]';
/** A header action that keeps only its icon where the pane runs short of room. */
const squeezed = '@max-[40rem]/pane:w-(--control-height-sm) @max-[40rem]/pane:px-0';
const squeezedLabel = '@max-[40rem]/pane:sr-only';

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
  analysis, entryCount, highlight, loading, onChange, onDelete, onDuplicate, onRefresh, onRenameEnd, onRoute,
  onTextInvalid, refreshing, set, sets, startRenaming = false, statuses, takenNames,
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
  onChange: (patch: Partial<DraftSet>) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onRoute: () => void;
  onRefresh: (source: string) => void;
  onTextInvalid: (invalid: boolean) => void;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('entries');
  const [filter, setFilter] = useState<EntryFilter>(noFilter);
  const [text, setText] = useState('');
  const [unread, setUnread] = useState<number[]>([]);
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set());
  const editorRef = useRef<EditorView | null>(null);
  const lists = listsOf(set);
  const own = ownOf(set);
  const sourceName = (source: string) => source === OWN ? t('rules.sources.own') : source;

  useEffect(() => {
    onTextInvalid(tab === 'text' && unread.length > 0);
  }, [onTextInvalid, tab, unread.length]);
  useEffect(() => () => onTextInvalid(false), [onTextInvalid]);

  function switchTab(next: Tab) {
    if (next === tab) return;
    if (tab === 'text' && unread.length > 0) {
      toast.add({ title: t('rules.text.stay', { line: unread[0], text: text.split(/\r?\n/)[unread[0]! - 1]?.trim() ?? '' }), type: 'error' });
      return;
    }
    if (next === 'text') {
      setText(textOf(set));
      setUnread([]);
    }
    setTab(next);
  }

  function editText(value: string) {
    setText(value);
    const bad = unreadLines(value);
    setUnread(bad);
    if (bad.length === 0) onChange({ lines: readLines(value).lines });
  }

  /** Adds new lines: entries to its own lines, lists to its sources; the entries are marked in the list. */
  function add(lines: readonly RuleLine[]) {
    const entries = lines.filter(line => line.kind !== 'list');
    onChange({ lines: compose([...lists, ...lines.filter(line => line.kind === 'list').map(line => line.value)], [...own, ...entries]) });
    setAdded(new Set(entries.map(line => entryKey({ source: OWN, ...line }))));
  }

  function copy() {
    const value = tab === 'text' ? text : textOf(set);
    void navigator.clipboard?.writeText(value).catch(() => undefined);
    toast.add({ title: t('rules.copied', { count: value.split('\n').filter(line => line.trim()).length }), type: 'success' });
  }

  function removeRow(row: EntryRow) {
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
    if (filter.source === source) setFilter({ ...filter, source: null });
    toast.add({ title: t('rules.sources.removed', { source }), type: 'success' });
  }

  // Keep all three tabs on the same baseline, including where their filters need a popover.
  let filters = null;
  let action = null;
  if (tab === 'entries') {
    filters = (
      <EntryTools
        analysis={analysis}
        filter={filter}
        onFilter={setFilter}
        set={set}
        sets={sets}
        sourceName={sourceName}
      />
    );
    action = (
      <>
        <StripDivider className='@max-[48rem]/pane:hidden' />
        <RuleAddDialog current={set.lines} label={t('rules.entries.addLabel')} onAdd={add} />
      </>
    );
  } else if (tab === 'sources') {
    action = <RuleAddDialog current={set.lines} label={t('rules.sources.add')} listsOnly onAdd={add} />;
  } else {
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
    }
  }

  return (
    <section aria-label={set.name} className='@container/pane flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-surface-translucent)]'>
      <CardToolbar className='flex-nowrap gap-1 @max-[40rem]/pane:px-2'>
        <RuleSetIconMenu onChange={icon => onChange({ icon })} value={set.icon} variant='toolbar' />
        <RuleSetName
          name={set.name}
          onRename={name => onChange({ name })}
          onRenameEnd={onRenameEnd}
          startRenaming={startRenaming}
          takenNames={takenNames}
        />
        <StripAction className={squeezed} icon={<Route aria-hidden='true' data-icon='inline-start' />} label={t('rules.route')} labelClassName={squeezedLabel} onClick={onRoute} />
        <StripAction className={squeezed} icon={<ClipboardCopy aria-hidden='true' data-icon='inline-start' />} label={t('rules.copyText')} labelClassName={squeezedLabel} onClick={copy} />
        <StripAction className={squeezed} icon={<CopyPlus aria-hidden='true' data-icon='inline-start' />} label={t('rules.duplicate')} labelClassName={squeezedLabel} onClick={onDuplicate} />
        <StripDivider />
        <StripAction className={cn(squeezed, 'text-[var(--color-danger-text)]')} icon={<Trash2 aria-hidden='true' data-icon='inline-start' />} label={t('rules.delete')} labelClassName={squeezedLabel} onClick={onDelete} />
      </CardToolbar>
      <CardToolbar className='flex-nowrap gap-1 border-b-0 @max-[40rem]/pane:px-2'>
        <Tabs className='min-w-0' onValueChange={value => switchTab(value as Tab)} value={tab}>
          <TabsList aria-label={t('rules.tabs.label')} className='max-w-full flex-none justify-start overflow-x-auto [scrollbar-width:none] *:data-[slot=tabs-trigger]:flex-none @max-[24rem]/pane:*:data-[slot=tabs-trigger]:px-1.5' variant='pill'>
            <TabsTrigger value='entries'>
              {t('rules.tabs.entries')}
              <span className={cn('text-xs font-normal text-[var(--color-text-faint)] tabular-nums', dataFace)}>{entryCount.toLocaleString()}</span>
            </TabsTrigger>
            <TabsTrigger value='sources'>
              {t('rules.tabs.sources')}
              <span className={cn('text-xs font-normal text-[var(--color-text-faint)] tabular-nums', dataFace)}>{1 + lists.length}</span>
            </TabsTrigger>
            <TabsTrigger value='text'>{t('rules.tabs.text')}</TabsTrigger>
          </TabsList>
        </Tabs>
        {filters && (
          <div className='ms-auto flex min-w-0 flex-1 items-center justify-end @max-[48rem]/pane:flex-none'>
            <div className='flex min-w-0 flex-1 items-center gap-0.5 ps-2 @max-[48rem]/pane:hidden'>{filters}</div>
            <FilterPopover
              active={filter.source !== null || filter.query.trim() !== '' || filter.overlap !== ''}
              className='@min-[48rem]/pane:hidden'
              icon={<ListFilter aria-hidden='true' />}
              label={t('rules.entries.filters')}
            >
              {filters}
            </FilterPopover>
          </div>
        )}
        {action === null ? null : <div className={cn('flex flex-none items-center gap-0.5', !filters && 'ms-auto')}>{action}</div>}
      </CardToolbar>
      {tab === 'entries'
        ? (
            <EntryTable
              added={added}
              analysis={analysis}
              filter={filter}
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
              lists={lists}
              onMove={moveList}
              onRefresh={onRefresh}
              onRemove={removeList}
              onShow={(source) => {
                setFilter({ ...noFilter, source });
                setTab('entries');
              }}
              ownCount={own.length}
              refreshing={refreshing}
              statuses={statuses}
            />
          )
        : null}
      {tab === 'text' ? <RuleText label={t('rules.text.label', { name: set.name })} onChange={editText} ref={editorRef} value={text} /> : null}
    </section>
  );
}

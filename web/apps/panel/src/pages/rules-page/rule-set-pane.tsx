import type { EditorView } from '@codemirror/view';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { useEffect, useRef, useState } from 'react';
import { toast } from '@shared/components/ui/toast-manager';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { ClipboardCopy, CopyPlus, Route, Trash2, TriangleAlert } from 'lucide-react';

import type { RuleLine, RuleListStatus } from '@/api/api-client';
import type { EntryRow, SetAnalysis } from '@/utils/rule-overlaps';

import { OWN } from '@/utils/rule-overlaps';
import { listsOf, ownOf } from '@/hooks/use-rule-set-matches';
import { StripAction, StripDivider } from '@/components/title-strip';

import type { DraftSet } from './use-rules-draft';
import type { EntryFilter } from './rule-entry-filter';

import { RuleText } from './rule-text';
import { SourceList } from './rule-sources';
import { noFilter } from './rule-entry-filter';
import { RuleAddPopover } from './rule-add-popover';
import { RuleSetIconMenu } from './rule-set-icon-menu';
import { EntryTable, EntryTools } from './rule-entries';
import { lineKey, readLines, selectLine, textOf, unreadLines } from './rule-lines';

type Tab = 'entries' | 'sources' | 'text';

const dataFace = 'font-[family-name:var(--font-data)]';
/** A header action that keeps only its icon where the pane runs short of room. */
const squeezed = '@max-[40rem]/pane:w-(--control-height-sm) @max-[40rem]/pane:px-0';
const squeezedLabel = '@max-[40rem]/pane:sr-only';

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
  analysis, entryCount, highlight, loading, onChange, onDelete, onDuplicate, onRefresh, onRoute, onTextInvalid,
  refreshing, set, sets, statuses, takenNames,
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
  const editorRef = useRef<EditorView | null>(null);
  const lists = listsOf(set);
  const own = ownOf(set);
  const nameTaken = takenNames.some(name => name.toLowerCase() === set.name.trim().toLowerCase());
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

  /** Adds typed lines: entries to its own lines, lists to its sources. */
  function add(value: string): boolean {
    // A pasted line with no comma may hold several entries apart by spaces.
    const parts = value.split(/\r?\n/).flatMap(line => line.includes(',') ? [line] : line.trim().split(/\s+/));
    const read = readLines(parts.join('\n'));
    if (read.refused.length > 0) {
      toast.add({ title: t('rules.entries.unread', { count: read.refused.length, line: parts[read.refused[0]! - 1]?.trim() ?? '' }), type: 'error' });
      return false;
    }
    const have = new Set(set.lines.map(lineKey));
    const fresh = read.lines.filter(line => !have.has(lineKey(line)));
    if (fresh.length === 0) {
      toast.add({ title: t('rules.entries.nothingNew'), type: 'warning' });
      return false;
    }
    onChange({ lines: compose([...lists, ...fresh.filter(line => line.kind === 'list').map(line => line.value)], [...own, ...fresh.filter(line => line.kind !== 'list')]) });
    toast.add({ title: t('rules.entries.added', { count: fresh.length }), type: 'success' });
    return true;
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

  let tools = null;
  if (tab === 'entries') {
    tools = (
      <EntryTools
        analysis={analysis}
        filter={filter}
        onAdd={add}
        onFilter={setFilter}
        set={set}
        sets={sets}
        sourceName={sourceName}
      />
    );
  } else if (tab === 'sources') {
    tools = (
      <>
        <span className='flex-1' />
        <RuleAddPopover label={t('rules.sources.add')} onAdd={add} placeholder={t('rules.sources.addPlaceholder')} />
      </>
    );
  } else {
    const first = unread[0];
    tools = (
      <>
        <span className='flex-1' />
        {first === undefined
          ? null
          : (
              <StripAction
                className='text-[var(--color-warning-text)]'
                icon={<TriangleAlert aria-hidden='true' data-icon='inline-start' />}
                label={unread.length > 1 ? t('rules.text.unreadMany', { line: first, count: unread.length - 1 }) : t('rules.text.unread', { line: first })}
                onClick={() => selectLine(editorRef.current, first)}
              />
            )}
      </>
    );
  }

  return (
    <section aria-label={set.name} className='@container/pane flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-surface-translucent)]'>
      <div className='flex h-12 flex-none items-center gap-1 border-b ps-2 pe-1.5'>
        <RuleSetIconMenu onChange={icon => onChange({ icon })} value={set.icon} variant='toolbar' />
        <input
          aria-invalid={!set.name.trim() || nameTaken || undefined}
          aria-label={t('rules.name')}
          autoComplete='off'
          className='h-8 min-w-0 flex-1 rounded-[var(--radius-control)] border border-transparent bg-transparent px-1.5 text-base font-semibold outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)] aria-invalid:border-destructive md:text-sm'
          maxLength={128}
          onChange={event => onChange({ name: event.target.value })}
          spellCheck={false}
          value={set.name}
        />
        <StripAction className={squeezed} icon={<Route aria-hidden='true' data-icon='inline-start' />} label={t('rules.route')} labelClassName={squeezedLabel} onClick={onRoute} />
        <StripAction className={squeezed} icon={<ClipboardCopy aria-hidden='true' data-icon='inline-start' />} label={t('rules.copyText')} labelClassName={squeezedLabel} onClick={copy} />
        <StripAction className={squeezed} icon={<CopyPlus aria-hidden='true' data-icon='inline-start' />} label={t('rules.duplicate')} labelClassName={squeezedLabel} onClick={onDuplicate} />
        <StripDivider />
        <StripAction className={cn(squeezed, 'text-[var(--color-danger-text)]')} icon={<Trash2 aria-hidden='true' data-icon='inline-start' />} label={t('rules.delete')} labelClassName={squeezedLabel} onClick={onDelete} />
      </div>
      <div className='flex h-12 flex-none items-center gap-1 ps-2 pe-1.5 whitespace-nowrap'>
        <Tabs onValueChange={value => switchTab(value as Tab)} value={tab}>
          <TabsList aria-label={t('rules.tabs.label')} className='flex-none' variant='pill'>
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
        <div className='flex min-w-0 flex-1 items-center gap-0.5 ps-2'>{tools}</div>
      </div>
      {tab === 'entries'
        ? (
            <EntryTable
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

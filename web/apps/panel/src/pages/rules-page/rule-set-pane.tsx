import type { ClipboardEvent, KeyboardEvent, ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Textarea } from '@shared/components/ui/textarea';
import { toast } from '@shared/components/ui/toast-manager';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { ArrowLeft, Globe, Plus, Split, Trash2, X } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@shared/components/ui/dropdown-menu';

import type { Network, RuleException, RuleLine, RuleListStatus, RuleTarget } from '@/api/api-client';

import { IconAction } from '@/components/icon-action';
import { formatLogTimeCompact } from '@/utils/format-time';
import { SubscriptionContentState } from '@/components/subscription-content-state';

import type { Routing } from './rule-ways';
import type { TargetNodes } from './target-nodes';
import type { DraftSet } from './use-rules-draft';

import { wayAt } from './rule-ways';
import { RuleWay } from './rule-way';
import { RuleSetIconMenu } from './rule-set-icon-menu';
import { lineKey, lineText, readLines } from './rule-lines';
import { BackupSelect, RuleTargetSelect } from './rule-target-select';

const NOTICE = 'rules-notice';
const dataFace = 'font-[family-name:var(--font-data)]';
const head = 'flex h-11 flex-none items-center gap-1.5 border-b px-2';
const lineGrid = 'grid h-9 grid-cols-[7.5rem_minmax(0,1fr)_auto_1.75rem] items-center gap-x-3 border-b px-4 last:border-b-0 max-sm:grid-cols-[5.5rem_minmax(0,1fr)_1.75rem] max-sm:gap-x-2';

/** An exception leaves at its entry or at one node, with no backup. */
function exceptionTarget({ kind, node_id: node }: RuleTarget): RuleTarget {
  return node ? { kind, node_id: node } : { kind };
}

const destinationGrid = 'grid grid-cols-[9rem_minmax(0,1fr)_3.5rem_minmax(0,1fr)_2rem] items-center gap-x-3 max-sm:grid-cols-[6.5rem_minmax(0,1fr)_2rem] max-sm:gap-y-2';
const backupLabel = 'text-sm text-[var(--color-text-secondary)] max-sm:col-start-1 max-sm:row-start-2';
const backupField = 'min-w-0 max-sm:col-start-2 max-sm:row-start-2';
const rowAction = 'flex justify-end max-sm:col-start-3 max-sm:row-start-1';

/** The network a set routes through: its entries and what the panel found for the saved rules. */
export interface RoutingContext {
  entries: readonly string[];
  network: Network | undefined;
}

/**
 * Where a set's traffic goes from every entry, with the backup an entry
 * turns to, then one row for each entry that sends it elsewhere, which an
 * entry not yet split off adds; below them the way it takes from the first
 * entry that follows the set's own target.
 */
function Destination({ context, label, nodes, onChange, routing, saved, splits = false }: {
  routing: Routing;
  /** The routing as saved, which tells whether the panel's findings still hold. */
  saved: Routing | undefined;
  context: RoutingContext;
  nodes: TargetNodes;
  label: string;
  /** Entries can send it elsewhere; the rest of the traffic goes one way from every entry. */
  splits?: boolean;
  onChange: (patch: Partial<Routing>) => void;
}) {
  const { t } = useTranslation();
  const { entries, network } = context;
  const { exceptions, target } = routing;
  const split = new Set(exceptions.map(each => each.entry_node_id));
  const free = entries.filter(entry => !split.has(entry));
  const name = (id: string) => nodes.byID.get(id)?.name ?? '—';
  const splittable = splits && target.kind !== 'block' && target.kind !== 'direct' && free.length > 0 && entries.length > 1;
  const shown = free[0] ?? entries[0];
  const setExceptions = (next: RuleException[]) => onChange({ exceptions: next });
  return (
    <div className='flex-none'>
      <div className='grid gap-2 border-b px-4 py-3'>
        <div className={destinationGrid}>
          <span className='truncate text-sm text-[var(--color-text-secondary)]'>{t(exceptions.length > 0 ? 'rules.entries.other' : 'rules.entries.all')}</span>
          <RuleTargetSelect boxed label={t('rules.targetOf', { name: label })} nodes={nodes} onChange={next => onChange({ target: next })} value={target} />
          <span className={backupLabel}>{t('rules.backup')}</span>
          <div className={backupField}>
            {target.kind === 'node'
              ? <BackupSelect label={t('rules.backupOf', { name: label })} nodes={nodes} onChange={next => onChange({ target: next })} value={target} />
              : <span className='px-3 text-sm text-[var(--color-text-faint)]'>—</span>}
          </div>
          <div className={rowAction}>
            {splittable
              ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={<IconAction className='data-popup-open:bg-[var(--color-hover)]' label={t('rules.entries.split')} />}
                    >
                      <Split aria-hidden='true' />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align='end' className='w-auto min-w-44'>
                      <DropdownMenuGroup>
                        <DropdownMenuLabel>{t('rules.entries.splitTitle')}</DropdownMenuLabel>
                        {free.map(entry => (
                          <DropdownMenuItem key={entry} onClick={() => setExceptions([...exceptions, { entry_node_id: entry, target: { kind: 'auto' } }])}>
                            <span className={cn('truncate', dataFace)}>{name(entry)}</span>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )
              : null}
          </div>
        </div>
        {exceptions.map((exception, index) => (
          <div className={destinationGrid} key={exception.entry_node_id}>
            <span className='truncate text-sm text-[var(--color-text-secondary)]' title={name(exception.entry_node_id)}>
              <Trans components={{ entry: <span className={cn('font-medium text-foreground', dataFace)} /> }} i18nKey='rules.entries.from' values={{ entry: name(exception.entry_node_id) }} />
            </span>
            <RuleTargetSelect
              boxed
              entryOnly
              label={t('rules.entries.targetOf', { name: label, entry: name(exception.entry_node_id) })}
              nodes={nodes}
              onChange={next => setExceptions(exceptions.map((each, at) =>
                at === index ? { ...each, target: exceptionTarget(next) } : each))}
              value={exception.target}
            />
            <span className='max-sm:hidden' />
            <span className='max-sm:hidden' />
            <div className={rowAction}>
              <IconAction label={t('rules.entries.remove', { entry: name(exception.entry_node_id) })} onClick={() => setExceptions(exceptions.filter((_, at) => at !== index))}>
                <X aria-hidden='true' />
              </IconAction>
            </div>
          </div>
        ))}
      </div>
      <RuleWay entry={shown} nodes={nodes} way={wayAt(shown ?? '', routing, saved, network)} />
    </div>
  );
}

/** Where the rest of the traffic goes, the last stop of the list. */
export function RestPane({ context, final, nodes, onBack, onFinal, saved }: {
  final: RuleTarget;
  saved: RuleTarget | undefined;
  context: RoutingContext;
  nodes: TargetNodes;
  onBack?: () => void;
  onFinal: (target: RuleTarget) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div className={head}>
        {onBack ? <IconAction label={t('rules.back')} onClick={onBack}><ArrowLeft aria-hidden='true' /></IconAction> : null}
        <Globe aria-hidden='true' className='ms-1.5 size-4 text-[var(--color-text-secondary)]' />
        <h2 className='truncate text-sm font-medium'>{t('rules.rest')}</h2>
      </div>
      <Destination
        context={context}
        label={t('rules.rest')}
        nodes={nodes}
        onChange={patch => patch.target && onFinal(patch.target)}
        routing={{ target: final, exceptions: [] }}
        saved={saved && { target: saved, exceptions: [] }}
      />
      <SubscriptionContentState kind='rules' title={t('rules.restTitle')} />
    </>
  );
}

/** A remote list's last download: its entries and when, or why it failed. */
type Translate = (key: string, options?: Record<string, unknown>) => string;

function listState(status: RuleListStatus | undefined, t: Translate, locale: string): ReactNode {
  if (!status?.fetched_at && !status?.last_error) return <span className='text-[var(--color-text-faint)]'>{t('rules.list.pending')}</span>;
  if (status.last_error) {
    const answered = /^http_status_(\d+)$/.exec(status.last_error);
    const reason = answered
      ? t('rules.list.error.http_status', { status: answered[1] })
      : t(`rules.list.error.${status.last_error}`, { defaultValue: t('rules.list.error.request_failed') });
    const attempted = status.last_attempt_at ? formatLogTimeCompact(status.last_attempt_at, locale) : undefined;
    return <span className='text-[var(--color-danger-text)]' title={attempted}>{reason}</span>;
  }
  return (
    <span className='text-[var(--color-text-faint)] tabular-nums'>
      {t('rules.list.entries', { count: status.entry_count, formatted: status.entry_count.toLocaleString(locale) })}
      <span className='max-md:hidden'>{` · ${formatLogTimeCompact(status.fetched_at!, locale, { seconds: false })}`}</span>
    </span>
  );
}

/**
 * One rule set: its icon and name, the list or text switch and delete,
 * then where its traffic goes, a line that adds what is pasted into it, and
 * its lines. The text view writes the lines as classic rules and reads them
 * back as they are typed; a line it cannot read keeps the view open and
 * marked until it is fixed or removed.
 */
export function RuleSetPane({
  context, hitLine, lists, nodes, onBack, onChange, onDelete, onTextInvalid, saved, set, takenNames,
}: {
  set: DraftSet;
  /** The set as saved; a new set has none. */
  saved: Routing | undefined;
  context: RoutingContext;
  nodes: TargetNodes;
  lists: ReadonlyMap<string, RuleListStatus>;
  /** The line a match found, which the list marks and scrolls to. */
  hitLine: string | null;
  /** Names the other sets use, compared ignoring case. */
  takenNames: readonly string[];
  onBack?: () => void;
  onChange: (patch: Partial<DraftSet>) => void;
  onDelete: () => void;
  onTextInvalid: (invalid: boolean) => void;
}) {
  const { i18n, t } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en';
  const [view, setView] = useState<'list' | 'text'>('list');
  const [text, setText] = useState('');
  const [refused, setRefused] = useState<number[]>([]);
  const [entry, setEntry] = useState('');
  const hitRef = useRef<HTMLLIElement>(null);
  const nameTaken = takenNames.some(name => name.toLowerCase() === set.name.trim().toLowerCase());

  // Block bodies: an effect's return value is its cleanup, and scrolling may answer with a promise.
  useEffect(() => {
    hitRef.current?.scrollIntoView({ block: 'nearest' });
  }, [hitLine]);
  useEffect(() => {
    onTextInvalid(view === 'text' && refused.length > 0);
  }, [onTextInvalid, refused.length, view]);
  useEffect(() => () => onTextInvalid(false), [onTextInvalid]);

  function notify(type: 'error' | 'success' | 'warning', title: string) {
    toast.add({ id: NOTICE, title, type });
  }

  function add(value: string) {
    const read = readLines(value);
    const have = new Set(set.lines.map(lineKey));
    const fresh = read.lines.filter(line => !have.has(lineKey(line)));
    if (fresh.length > 0) onChange({ lines: [...set.lines, ...fresh] });
    if (read.refused.length > 0) {
      notify('error', t('rules.unread', { count: read.refused.length }));
      return false;
    }
    if (fresh.length === 0 && read.lines.length > 0) notify('warning', t('rules.duplicate', { count: read.lines.length }));
    return true;
  }

  function onEntryKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (entry.trim() && add(entry)) setEntry('');
  }

  function onEntryPaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData('text');
    if (!/\r?\n/.test(pasted.trim())) return;
    event.preventDefault();
    add(pasted);
  }

  function showText() {
    setText(set.lines.map(lineText).join('\n'));
    setRefused([]);
    setView('text');
  }

  function editText(value: string) {
    setText(value);
    const read = readLines(value);
    setRefused(read.refused);
    if (read.refused.length === 0) onChange({ lines: read.lines });
  }

  function switchView(next: string) {
    if (next === view) return;
    if (next === 'text') {
      showText();
    } else if (refused.length > 0) {
      notify('error', t('rules.textUnread', { lines: refused.slice(0, 5).join(t('rules.lineSeparator')), count: refused.length }));
    } else {
      setView('list');
    }
  }

  return (
    <>
      <div className={head}>
        {onBack ? <IconAction label={t('rules.back')} onClick={onBack}><ArrowLeft aria-hidden='true' /></IconAction> : null}
        <RuleSetIconMenu onChange={icon => onChange({ icon })} value={set.icon} variant='toolbar' />
        <input
          aria-invalid={!set.name.trim() || nameTaken || undefined}
          aria-label={t('rules.name')}
          autoComplete='off'
          className='h-8 min-w-0 flex-1 rounded-[var(--radius-control)] border border-transparent bg-transparent px-2 text-base font-medium outline-none hover:bg-[var(--color-hover)] focus-visible:border-[var(--input-focus)] aria-invalid:border-destructive md:text-sm'
          maxLength={128}
          onChange={event => onChange({ name: event.target.value })}
          spellCheck={false}
          value={set.name}
        />
        <Tabs onValueChange={value => switchView(String(value))} value={view}>
          <TabsList aria-label={t('rules.view.label')} className='flex-none' variant='pill'>
            <TabsTrigger value='list'>{t('rules.view.list')}</TabsTrigger>
            <TabsTrigger value='text'>{t('rules.view.text')}</TabsTrigger>
          </TabsList>
        </Tabs>
        <IconAction label={t('rules.delete', { name: set.name })} onClick={onDelete}><Trash2 aria-hidden='true' /></IconAction>
      </div>
      <Destination
        context={context}
        label={set.name}
        nodes={nodes}
        onChange={({ exceptions, target }) => onChange({
          ...(target ? { target } : {}),
          ...(exceptions ? { exceptions: [...exceptions] } : {}),
        })}
        routing={set}
        saved={saved}
        splits
      />
      {view === 'text'
        ? (
            <Textarea
              aria-invalid={refused.length > 0 || undefined}
              aria-label={t('rules.view.textLabel', { name: set.name })}
              className={cn('min-h-0 flex-1 resize-none rounded-none border-0 px-4 py-3 text-compact leading-6 shadow-none focus-visible:ring-0 aria-invalid:shadow-[inset_2px_0_0_var(--color-danger)]', dataFace)}
              onChange={event => editText(event.target.value)}
              spellCheck={false}
              value={text}
            />
          )
        : (
            <>
              <label className='flex h-10 flex-none items-center gap-2 border-b px-4 focus-within:bg-[var(--color-hover)]'>
                <Plus aria-hidden='true' className='size-4 flex-none text-[var(--color-text-faint)]' />
                <input
                  aria-label={t('rules.add')}
                  autoComplete='off'
                  className={cn('h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-[var(--color-text-faint)] md:text-compact', dataFace)}
                  onChange={event => setEntry(event.target.value)}
                  onKeyDown={onEntryKey}
                  onPaste={onEntryPaste}
                  placeholder={t('rules.addPlaceholder')}
                  spellCheck={false}
                  value={entry}
                />
              </label>
              {set.lines.length === 0
                ? <SubscriptionContentState kind='rules' title={t('rules.noLines')} />
                : (
                    <ScrollArea className='min-h-0 flex-1'>
                      <ul aria-label={t('rules.lines', { name: set.name })}>
                        {set.lines.map((line: RuleLine) => {
                          const key = lineKey(line);
                          const hit = key === hitLine;
                          return (
                            <li
                              aria-current={hit || undefined}
                              className={cn(lineGrid, 'text-sm [contain-intrinsic-size:auto_2.25rem] [content-visibility:auto]', hit && 'bg-accent')}
                              key={key}
                              ref={hit ? hitRef : undefined}
                            >
                              <span className='truncate text-xs text-[var(--color-text-secondary)]'>{t(`rules.kind.${line.kind}`)}</span>
                              <span className={cn('truncate text-compact', dataFace)} title={line.value}>{line.value}</span>
                              <span className='text-xs whitespace-nowrap max-sm:hidden'>{line.kind === 'list' ? listState(lists.get(line.value), t, locale) : null}</span>
                              <IconAction
                                label={t('rules.removeLine', { value: line.value })}
                                onClick={() => onChange({ lines: set.lines.filter(each => lineKey(each) !== key) })}
                                size='icon-xs'
                              >
                                <X aria-hidden='true' />
                              </IconAction>
                            </li>
                          );
                        })}
                      </ul>
                    </ScrollArea>
                  )}
            </>
          )}
    </>
  );
}

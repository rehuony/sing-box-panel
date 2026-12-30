import type { TFunction } from 'i18next';
import type { FormEvent, ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { Input } from '@shared/components/ui/input';
import { Button } from '@shared/components/ui/button';
import { toast } from '@shared/components/ui/toast-manager';
import { formatShortDateTime } from '@shared/lib/format-time';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ListFilter, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@shared/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@shared/components/ui/alert-dialog';

import type {
  SubscriptionSource,
  SubscriptionSourceFilter,
  SubscriptionSourceFormatChoice,
  SubscriptionSourcePreview,
  SubscriptionSourcePreviewRequest,
} from '@/api/api-client';

import { ApiRequestError } from '@/api/api-client';
import { useApiClient } from '@/api/api-client-context';
import { InfoTooltip } from '@/components/info-tooltip';
import { SelectField } from '@/components/select-field';
import { useDialogProblem } from '@/hooks/use-dialog-problem';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { describeRequestError } from '@/components/error-notice';

import type { SourceMethod } from './source-input';
import type { ReadIssue } from './source-read-issue';
import type { SourceContent } from './source-content';

import { SourceRuleInput } from './source-rule-input';
import { useIntervalLabel } from './use-interval-label';
import { SourceNodeSummary } from './source-node-summary';
import { refreshSourceLists } from './use-source-refresh';
import { SourceContentField } from './source-content-field';
import { SourceInput, SourceMethods } from './source-input';
import { pastedContent, readContentFile, webURL } from './source-content';
import { MAX_SOURCE_NAME_BYTES, suggestedSourceName } from './source-name';
import { canParseAsContent, parseReason, requestReason } from './source-read-issue';
import { contentProtocols, formatChoiceLabel, SOURCE_FORMATS } from './source-format';

/** What the dialog does: add a source, or edit one's settings and a file source's content together. */
export type SourceDialogMode
  = | { kind: 'create' }
    | { kind: 'edit'; source: SubscriptionSource };

/** How long typing rests before the preview reads the content again. */
const PREVIEW_DELAY_MS = 500;
const INTERVALS = [0, 15, 60, 360, 720, 1440];
const groupTitle = 'flex items-center gap-2 text-sm font-medium after:ms-1 after:h-px after:flex-1 after:bg-border [&>svg]:size-4 [&>svg]:text-muted-foreground';
/** A refused rule's path in a problem's fields, such as `filter.include[2]`; a whole list has no index. */
const RULE_PATH = /^filter\.(include|exclude)(?:\[(\d+)\])?$/;

interface Draft {
  url: string;
  name: string;
  refresh: number;
  exclude: string[];
  include: string[];
  method: SourceMethod;
  pasted: SourceContent | null;
  /** New content for a file source; null keeps what the source holds. */
  content: SourceContent | null;
  format: SubscriptionSourceFormatChoice;
}

type Field = 'content' | 'name' | 'url';

/** A preview's answer and the request it answers, so an answer to an older request never shows. */
interface PreviewResult {
  error?: unknown;
  preview?: SubscriptionSourcePreview;
  request: SubscriptionSourcePreviewRequest;
}

function initialDraft(source: SubscriptionSource | undefined): Draft {
  return {
    method: source?.kind ?? 'url',
    name: source?.name ?? '',
    url: source?.url ?? '',
    pasted: null,
    refresh: source?.refresh_minutes ?? 360,
    format: source?.format ?? 'auto',
    include: source?.filter.include ?? [],
    exclude: source?.filter.exclude ?? [],
    content: null,
  };
}

interface RuleProblem {
  code: string;
  /** Absent when the problem is the whole list, such as too many rules. */
  index?: number;
  list: 'exclude' | 'include';
}

/** The filter rules a refused request names in its problem's fields. */
function ruleProblems(error: unknown): RuleProblem[] {
  if (!(error instanceof ApiRequestError) || error.code !== 'subscription_source_invalid' || !error.fields) return [];
  return Object.entries(error.fields).flatMap(([path, code]) => {
    const match = RULE_PATH.exec(path);
    if (!match) return [];
    return [{ code, index: match[2] === undefined ? undefined : Number(match[2]), list: match[1] as RuleProblem['list'] }];
  });
}

/** Why a request was refused, naming the rule when a filter rule is the reason. */
function describeSourceError(error: unknown, filter: SubscriptionSourceFilter, t: TFunction): string {
  const [problem] = ruleProblems(error);
  if (!problem) return describeRequestError(error);
  return t(`subscriptions.sources.ruleErrors.${problem.code}`, {
    defaultValue: describeRequestError(error),
    list: t(`subscriptions.sources.field.${problem.list}`),
    rule: problem.index === undefined ? '' : filter[problem.list][problem.index] ?? '',
  });
}

function FieldRow({ children, htmlFor, label, labelId }: {
  children: ReactNode;
  htmlFor?: string;
  label: string;
  labelId?: string;
}) {
  return (
    <div className='grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] items-start gap-x-4 gap-y-1.5 max-[520px]:grid-cols-1'>
      <div className='flex min-h-(--control-height) items-center max-[520px]:min-h-5'>
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span id={labelId}>{label}</span>}
      </div>
      <div className='flex min-w-0 flex-col gap-2 *:data-[slot=select-trigger]:w-full'>{children}</div>
    </div>
  );
}

/**
 * Adds a source, or edits one: its settings and, for a file source, new
 * content saved with them in one write. One line under the form says which
 * nodes the content holds and the filter keeps, and lists them on request.
 * The server refuses content that does not parse or holds a kept node that
 * does not convert, and names a refused filter rule, which the rule's pill
 * shows. A problem goes to one toast that the next replaces and editing
 * closes, its field marked until it is edited. An edited source's footer
 * starts with its delete, which the panel confirms.
 */
export function SubscriptionSourceDialog({ mode, onClose, onDelete, onRefresh, sources }: {
  mode: SourceDialogMode;
  onClose: () => void;
  onDelete?: (source: SubscriptionSource) => void;
  onRefresh: (source: SubscriptionSource) => void;
  sources: readonly SubscriptionSource[];
}) {
  const { i18n, t } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en';
  const client = useApiClient();
  const cache = useQueryClient();
  const intervalLabel = useIntervalLabel();
  const id = useId();
  const ids = {
    content: `${id}-content`,
    exclude: `${id}-exclude`,
    format: `${id}-format`,
    include: `${id}-include`,
    name: `${id}-name`,
    nodes: `${id}-nodes`,
    refresh: `${id}-refresh`,
    url: `${id}-url`,
  };
  const source = mode.kind === 'edit' ? mode.source : undefined;
  const [baseline] = useState(() => initialDraft(source));
  const [draft, setDraft] = useState(baseline);
  const { clear: clearProblem, invalid, report } = useDialogProblem<Field>();
  // The version an edit was read at; a stale save reads the source again and keeps the draft.
  const [version, setVersion] = useState(source?.updated_at ?? '');
  // Keep each input across method changes. Only the active one can name, preview or save the source.
  const { method, format } = draft;
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [fileFailure, setFileFailure] = useState<string | null>(null);
  const [replacement, setReplacement] = useState<SourceContent | null>(null);
  const failedFile = method === 'file' && !pendingFile ? fileFailure : null;
  const input = method === 'url' ? 'url' : 'content';
  const kind = method === 'url' ? 'url' : 'file';
  const url = kind === 'url' ? draft.url.trim() : '';
  const content = method === 'url' ? null : method === 'paste' ? draft.pasted : draft.content;
  const refreshDeferred = source?.kind === 'url' && (url !== source.url || format !== source.format);
  const notice = refreshDeferred
    ? t('subscriptions.sources.nextRefresh')
    : source?.kind === 'file' && !content && format !== source.format ? t('subscriptions.sources.nextReplacement') : undefined;
  const sourceRef = useRef<HTMLInputElement>(null);
  const fieldsRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const fields = fieldsRef.current;
    if (!fields) return;
    fields.scrollTop = 0;
    // A direct paste replaces the focused URL input. Keep arrow navigation on the method list otherwise.
    if (method === 'paste' && document.activeElement === document.body) fields.querySelector('textarea')?.focus();
  }, [method]);
  const [formatOpen, setFormatOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const dirty = draft.name !== baseline.name
    || draft.url !== baseline.url
    || draft.refresh !== baseline.refresh
    || draft.format !== baseline.format
    || draft.include.join('\n') !== baseline.include.join('\n')
    || draft.exclude.join('\n') !== baseline.exclude.join('\n')
    || draft.pasted !== null
    || draft.content !== null;

  function update(patch: Partial<Draft>) {
    if ('method' in patch || 'content' in patch) setPendingFile(null);
    if ('content' in patch) setFileFailure(null);
    setDraft(current => ({ ...current, ...patch }));
    clearProblem();
  }

  function chooseFile(file: File) {
    update({ method: 'file' });
    setPendingFile(file);
  }

  function changeContent(next: SourceContent | null) {
    // Editing a saved file replaces its content without changing the source kind.
    if (source || next?.origin.kind === 'file') update({ content: next });
    else if (method !== 'paste' && next && draft.pasted && next.text !== draft.pasted.text) setReplacement(next);
    else if (next || method === 'paste') update({ method: 'paste', pasted: next });
    else update({ content: null });
  }

  // A late file read must not replace a newer selection or switch back from another method.
  const finishRead = useEffectEvent((result: SourceContent | string) => {
    if (typeof result === 'string') {
      setPendingFile(null);
      setFileFailure(result);
    } else {
      changeContent(result);
    }
  });
  useEffect(() => {
    if (!pendingFile) return;
    let cancelled = false;
    void readContentFile(pendingFile, t).then((result) => {
      if (!cancelled) finishRead(result);
    });
    return () => {
      cancelled = true;
    };
  }, [pendingFile, t]);

  const filter = useMemo<SubscriptionSourceFilter>(
    () => ({ include: draft.include, exclude: draft.exclude }),
    [draft.exclude, draft.include],
  );
  // A format change only applies to new content. Preview the pool's current format for stored content.
  const request = useMemo<SubscriptionSourcePreviewRequest | null>(() => {
    if (pendingFile || failedFile) return null;
    if (content) return { content: content.text, filter, format };
    if (!source) return kind === 'url' && webURL(url) ? { filter, format, url } : null;
    if (kind === 'url' && url !== source.url) return webURL(url) ? { filter, format, url } : null;
    return { filter, source_id: source.id };
  }, [content, failedFile, filter, format, kind, pendingFile, source, url]);
  const [result, setResult] = useState<PreviewResult | null>(null);
  useEffect(() => {
    if (request === null) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      client.previewSubscriptionSource(request, controller.signal)
        .then((preview) => {
          if (!controller.signal.aborted) setResult({ request, preview });
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setResult({ error, request });
        });
    }, PREVIEW_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [attempt, client, request]);
  const current = result?.request === request ? result : null;
  // While the preview reads the stored content, its nodes say which protocols that content holds.
  const storedProtocols = request?.source_id && current?.preview ? contentProtocols(current.preview.items) : undefined;
  const refused = ruleProblems(current?.error);
  const refusedRules = (list: RuleProblem['list']) => refused.flatMap(problem => problem.list === list && problem.index !== undefined ? [problem.index] : []);
  // Why what was given cannot be read: a refused filter rule, a failed request or fetch, or unreadable content.
  let issue: ReadIssue | null = null;
  if (failedFile) {
    const previous = content?.origin.kind === 'file'
      ? content.origin.name
      : content ? t('subscriptions.sources.content.pasted') : source ? t('subscriptions.sources.content.current') : null;
    issue = previous
      ? { text: t('subscriptions.sources.fileKept', { failure: failedFile, name: previous }), action: 'keep' }
      : { text: failedFile };
  } else if (current?.error !== undefined) {
    issue = refused.length > 0
      ? { text: describeSourceError(current.error, filter, t) }
      : requestReason(current.error, t);
  } else if (current?.preview?.error) {
    issue = parseReason(current.preview.error, format, t);
  }
  const suggestion = useMemo(
    () => suggestedSourceName(url, content, t, sources, source?.id),
    [url, content, t, sources, source?.id],
  );
  const name = draft.name.trim() || suggestion;

  const save = useMutation({
    mutationFn: async () => {
      const location = kind === 'url' ? { refresh_minutes: draft.refresh, url } : {};
      if (source) {
        const changes = { filter, format, name, ...location, ...(content ? { content: content.text } : {}) };
        return client.updateSubscriptionSource(source.id, changes, version);
      }
      return client.createSubscriptionSource({ filter, format, kind, name, ...(kind === 'url' ? location : { content: content?.text ?? '' }) });
    },
    onSuccess: (saved) => {
      void refreshSourceLists(cache);
      const toastID = toast.add({
        title: t('subscriptions.sources.saved'),
        type: 'success',
        description: refreshDeferred && !saved.refresh_minutes ? t('subscriptions.sources.manualRefresh') : undefined,
        actionProps: refreshDeferred
          ? {
              children: t('subscriptions.sources.refreshNow'),
              onClick: () => {
                toast.close(toastID);
                onRefresh(saved);
              },
            }
          : undefined,
      });
      onClose();
    },
    onError: (error) => {
      if (error instanceof ApiRequestError && error.code === 'subscription_resource_exists') {
        report(t('subscriptions.sources.validation.nameTaken'), { field: 'name' });
        return;
      }
      if (error instanceof ApiRequestError && error.status === 412 && source) {
        report(t('subscriptions.sources.stale'), { description: t('subscriptions.sources.staleDetail'), type: 'warning' });
        void client.getSubscriptionSource(source.id).then(fresh => setVersion(fresh.updated_at)).catch(() => undefined);
        return;
      }
      report(t('subscriptions.sources.saveFailed'), { description: describeSourceError(error, filter, t) });
    },
  });
  useUnsavedChanges(dirty || save.isPending, onClose, save.isPending);
  // A server-side conflict arrives while the fieldset is still disabled.
  const nameInvalid = invalid('name');
  useLayoutEffect(() => {
    if (nameInvalid && !save.isPending) document.getElementById(ids.name)?.focus();
  }, [ids.name, nameInvalid, save.isPending]);

  /** Says why the form cannot be saved and focuses the field at fault, if one is. */
  function refuse(text: string, field?: Field) {
    report(text, { field });
    const target = field ?? (kind === 'file' ? 'content' : 'url');
    const element = target === 'content' && method === 'file'
      ? document.querySelector<HTMLElement>(`[aria-labelledby="${ids.content}"]`)
      : document.getElementById(ids[target]);
    element?.focus();
  }

  // The preview already explains a blocked read. Stored content is checked on the server.
  const saveBlocked = save.isPending || !!pendingFile || !!failedFile
    || (request !== null && request.source_id === undefined && (!current || !!issue));

  function submit(event: FormEvent) {
    event.preventDefault();
    if (saveBlocked || replacement) return;
    if (!source && kind === 'file' && !content) {
      return refuse(t(method === 'paste' ? 'subscriptions.sources.validation.paste' : 'subscriptions.sources.validation.file'), 'content');
    }
    if (kind === 'url' && !url) return refuse(t('subscriptions.sources.validation.source'), 'url');
    if (kind === 'url' && !webURL(url)) return refuse(t('subscriptions.sources.validation.url'), 'url');
    if (!name) return refuse(t('subscriptions.sources.validation.name'), 'name');
    if (new TextEncoder().encode(name).length > MAX_SOURCE_NAME_BYTES) return refuse(t('subscriptions.sources.validation.nameTooLong'), 'name');
    save.mutate();
  }

  const intervals = [...new Set([...INTERVALS, draft.refresh])].sort((left, right) => left - right);
  const summary = source
    ? [
        t(`subscriptions.sources.kind.${source.kind}`),
        t('subscriptions.sources.nodeCount', { count: source.node_count }),
        formatShortDateTime(source.content_at, locale),
      ].filter(Boolean).join(' · ')
    : '';

  const preview = (
    <SourceNodeSummary
      issue={issue}
      labelId={ids.nodes}
      loading={pendingFile !== null || (request !== null && current === null)}
      notice={notice}
      onParseAsContent={!source && request?.url && canParseAsContent(current?.error, current?.preview)
        ? () => {
            const next = pastedContent(draft.url, t);
            if (typeof next === 'string') return refuse(next, 'url');
            changeContent(next);
          }
        : undefined}
      onAction={(action) => {
        if (action === 'keep') {
          setFileFailure(null);
          clearProblem();
          return;
        }
        if (action === 'format') {
          document.getElementById(ids.format)?.focus();
          setFormatOpen(true);
          return;
        }
        setResult(null);
        setAttempt(value => value + 1);
      }}
      preview={current?.preview}
      waiting={!pendingFile && !failedFile && request === null ? t(`subscriptions.sources.preview.waiting.${method}`) : null}
    />
  );

  return (
    <Dialog open onOpenChange={(open) => {
      if (!open && !save.isPending) onClose();
    }}>
      <DialogContent
        className={cn(
          'flex max-h-[min(48rem,calc(100dvh-2rem))] flex-col overflow-hidden p-0 max-sm:[--dialog-inset:1rem] [@media(max-height:440px)]:[--dialog-inset:1rem]',
          !source && 'sm:max-w-[min(52rem,calc(100%-2rem))]',
        )}
        initialFocus={source ? undefined : sourceRef}
        showCloseButton={!save.isPending}
        size={source ? 'wide' : 'workspace'}
      >
        <form className='flex min-h-0 min-w-0 flex-1 flex-col' noValidate onSubmit={submit}>
          <DialogHeader className='flex-none gap-1 border-b px-(--dialog-inset) pt-(--dialog-inset) pb-4 [@media(max-height:440px)]:pb-3'>
            <DialogTitle className='truncate'>{source ? source.name : t('subscriptions.sources.add')}</DialogTitle>
            {source
              ? <DialogDescription className='truncate font-mono text-xs text-[var(--color-text-secondary)]' title={summary}>{summary}</DialogDescription>
              : <DialogDescription className='sr-only'>{t('subscriptions.sources.description')}</DialogDescription>}
          </DialogHeader>
          <div className='flex min-h-0 flex-1 max-md:flex-col' inert={save.isPending}>
            <fieldset className='contents' disabled={save.isPending}>
              {!source && <SourceMethods value={method} onChange={method => update({ method })} />}
              <ScrollArea
                className='min-w-0 flex-1'
                contentClassName='flex flex-col gap-3 px-(--dialog-inset) py-5 max-sm:py-4 [@media(max-height:440px)]:py-2'
                viewportRef={fieldsRef}
              >
                <h3 className={cn(groupTitle, '[@media(max-height:440px)]:sr-only')}>
                  <SlidersHorizontal aria-hidden='true' />
                  {t('subscriptions.sources.settings')}
                </h3>
                {method === 'file'
                  ? (
                      <FieldRow label={t(source ? 'subscriptions.sources.field.content' : 'subscriptions.sources.kind.file')} labelId={ids.content}>
                        <SourceContentField
                          current={source}
                          invalid={!!failedFile || invalid('content')}
                          labelId={ids.content}
                          onChange={changeContent}
                          onError={text => report(text, { field: 'content' })}
                          onFile={chooseFile}
                          protocols={storedProtocols}
                          value={draft.content}
                        />
                      </FieldRow>
                    )
                  : (
                      <FieldRow htmlFor={ids[input]} label={t(source ? 'subscriptions.sources.field.url' : method === 'paste' ? 'subscriptions.sources.field.content' : 'subscriptions.sources.field.source')}>
                        {source
                          ? (
                              <Input
                                aria-invalid={invalid('url')}
                                autoComplete='off'
                                className='font-mono'
                                id={ids.url}
                                maxLength={4096}
                                onChange={event => update({ url: event.target.value })}
                                placeholder='https://'
                                spellCheck={false}
                                type='url'
                                value={draft.url}
                              />
                            )
                          : (
                              <SourceInput
                                id={ids[input]}
                                inputRef={sourceRef}
                                invalid={invalid(input)}
                                method={method}
                                onContent={changeContent}
                                onError={text => report(text, { field: input })}
                                onFile={chooseFile}
                                onURL={next => update({ url: next })}
                                pasted={draft.pasted}
                                url={draft.url}
                              />
                            )}
                      </FieldRow>
                    )}
                {method === 'url' && (
                  <FieldRow htmlFor={ids.refresh} label={t('subscriptions.sources.field.refresh')}>
                    <SelectField<number>
                      id={ids.refresh}
                      items={intervals.map(value => ({ label: intervalLabel(value), value }))}
                      onValueChange={value => update({ refresh: value })}
                      value={draft.refresh}
                    />
                  </FieldRow>
                )}
                <FieldRow htmlFor={ids.name} label={t('subscriptions.sources.field.name')}>
                  <Input
                    aria-invalid={nameInvalid}
                    autoComplete='off'
                    id={ids.name}
                    onChange={event => update({ name: event.target.value })}
                    placeholder={suggestion || t('subscriptions.sources.namePlaceholder')}
                    value={draft.name}
                  />
                </FieldRow>
                <FieldRow htmlFor={ids.format} label={t('subscriptions.sources.field.format')}>
                  <SelectField<SubscriptionSourceFormatChoice>
                    id={ids.format}
                    items={SOURCE_FORMATS.map(value => ({ label: formatChoiceLabel(value, t), value }))}
                    onOpenChange={setFormatOpen}
                    onValueChange={value => update({ format: value })}
                    open={formatOpen}
                    value={draft.format}
                  />
                </FieldRow>
                <h3 className={cn(groupTitle, 'mt-2')}>
                  <ListFilter aria-hidden='true' />
                  {t('subscriptions.sources.filters')}
                  <InfoTooltip label={t('subscriptions.sources.field.filter')}>{t('subscriptions.sources.filterHelp')}</InfoTooltip>
                </h3>
                <FieldRow htmlFor={ids.include} label={t('subscriptions.sources.field.include')}>
                  <SourceRuleInput
                    id={ids.include}
                    invalidRules={refusedRules('include')}
                    onChange={rules => update({ include: rules })}
                    value={draft.include}
                  />
                </FieldRow>
                <FieldRow htmlFor={ids.exclude} label={t('subscriptions.sources.field.exclude')}>
                  <SourceRuleInput
                    id={ids.exclude}
                    invalidRules={refusedRules('exclude')}
                    onChange={rules => update({ exclude: rules })}
                    value={draft.exclude}
                  />
                </FieldRow>
                {source && <FieldRow label={t('subscriptions.sources.field.nodes')} labelId={ids.nodes}>{preview}</FieldRow>}
              </ScrollArea>
            </fieldset>
          </div>
          <DialogFooter className='mt-0 flex-none border-t px-(--dialog-inset) py-4 max-sm:py-3 max-sm:[&>button]:min-w-0 [@media(max-height:440px)]:py-2'>
            {!source && (
              <div className='me-3 min-w-0 flex-1 max-[560px]:me-0 max-[560px]:basis-full' inert={save.isPending}>
                <span className='sr-only' id={ids.nodes}>{t('subscriptions.sources.field.nodes')}</span>
                {preview}
              </div>
            )}
            {/* Shaped as Cancel, only its text in danger; below 520px its icon alone keeps the footer on one line. */}
            {source && onDelete
              ? (
                  <Button
                    className='me-auto text-[var(--color-danger-text)] hover:border-[var(--color-danger-border)] hover:text-[var(--color-danger-text)] max-[520px]:w-(--control-height) max-[520px]:px-0'
                    disabled={save.isPending}
                    onClick={() => onDelete(source)}
                    type='button'
                    variant='outline'
                  >
                    <Trash2 aria-hidden='true' data-icon='inline-start' />
                    <span className='max-[520px]:sr-only'>{t('subscriptions.sources.deleteTitle')}</span>
                  </Button>
                )
              : null}
            <Button disabled={save.isPending} onClick={onClose} type='button' variant='outline'>{t('common.cancel')}</Button>
            <Button aria-busy={save.isPending || undefined} disabled={saveBlocked} type='submit'>
              <span className='grid'>
                <span className={cn('col-start-1 row-start-1', save.isPending && 'invisible')} aria-hidden={save.isPending}>{t('subscriptions.sources.save')}</span>
                <span className={cn('col-start-1 row-start-1', !save.isPending && 'invisible')} aria-hidden={!save.isPending}>{t('common.saving')}</span>
              </span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
      <AlertDialog open={replacement !== null} onOpenChange={open => !open && setReplacement(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('subscriptions.sources.replaceTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('subscriptions.sources.replacePrompt')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                update({ method: 'paste', pasted: replacement });
                setReplacement(null);
              }}
              variant='destructive'
            >
              {t('subscriptions.sources.replace')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}

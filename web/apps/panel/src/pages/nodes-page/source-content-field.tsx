import type { ClipboardEvent, DragEvent, RefObject } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { Fragment, useRef, useState } from 'react';
import { Button } from '@shared/components/ui/button';
import { formatBytes } from '@shared/lib/telemetry-format';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { ClipboardPaste, Eye, FileText, FileUp, Upload, X } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';

import type { SubscriptionSource } from '@/api/api-client';

import { IconAction } from '@/components/icon-action';

import type { SourceContent } from './source-content';

import { contentLabel } from './source-format';
import { pastedContent } from './source-content';
import { pasteFromClipboard } from './clipboard-paste';

/** The view of new content shows at most this many lines, and of each at most this many characters. */
const VIEW_LINES = 2000;
const VIEW_LINE_CHARACTERS = 4000;

/**
 * New content as the server reads it, one numbered line a row, so a line a
 * problem names can be found. Long lines wrap; a very long content shows its
 * first lines and says so.
 */
function ContentView({ text }: { text: string }) {
  const { t } = useTranslation();
  const lines = text.split(/\r?\n/);
  const shown = lines.slice(0, VIEW_LINES);
  return (
    <>
      <ScrollArea viewportClassName='max-h-72'>
        <ol className='grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 px-3 py-2 font-[family-name:var(--font-data)] text-xs leading-5'>
          {shown.map((line, index) => (
            // Lines repeat, so their position is their identity.
            // eslint-disable-next-line react/no-array-index-key
            <li className='contents' key={index}>
              <span aria-hidden='true' className='text-end text-[var(--color-text-faint)] tabular-nums select-none'>{index + 1}</span>
              <span className='break-all whitespace-pre-wrap'>{line.length > VIEW_LINE_CHARACTERS ? `${line.slice(0, VIEW_LINE_CHARACTERS)}…` : line}</span>
            </li>
          ))}
        </ol>
      </ScrollArea>
      {lines.length > shown.length
        ? <p className='border-t px-3 py-1.5 text-xs text-muted-foreground'>{t('subscriptions.sources.content.firstLines', { count: shown.length, total: lines.length })}</p>
        : null}
    </>
  );
}

/** The same numbered view helps locate a reported line in a file or in the text editor. */
export function SourceContentPreview({ anchor, content }: {
  anchor: RefObject<HTMLElement | null>;
  content: SourceContent;
}) {
  const { t, i18n } = useTranslation();
  const label = t('subscriptions.sources.content.view');
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger render={<PopoverTrigger render={<Button aria-label={label} size='icon-xs' type='button' variant='ghost' />} />}>
          <Eye aria-hidden='true' />
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <PopoverContent align='start' anchor={anchor} aria-label={label} className='max-h-(--available-height) w-(--anchor-width) gap-0 overflow-hidden p-0' sideOffset={6}>
        {content.origin.kind === 'paste' && (
          <div className='border-b px-3 py-1.5 font-mono text-xs text-muted-foreground'>
            {t('subscriptions.sources.content.lines', { count: content.origin.lines })}
            {' · '}
            {formatBytes(content.size, i18n.resolvedLanguage ?? i18n.language ?? 'en')}
          </div>
        )}
        <ContentView text={content.text} />
      </PopoverContent>
    </Popover>
  );
}

/** A drop area when adding a file, or the saved content with replacement actions while editing. */
export function SourceContentField({ current, invalid, labelId, onChange, onError, onFile, protocols, value }: {
  /** The edited source, whose stored content the field stands for until new content is given. */
  current: Pick<SubscriptionSource, 'content_format'> | undefined;
  /** The protocols of the stored content's nodes, once read. */
  protocols?: readonly string[];
  value: SourceContent | null;
  onChange: (content: SourceContent | null) => void;
  /** Says why content could not be taken, which the form reports and marks the field for. */
  onError: (text: string) => void;
  onFile: (file: File) => void;
  labelId: string;
  invalid?: boolean;
}) {
  const { i18n, t } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en';
  const fileRef = useRef<HTMLInputElement>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const [dropping, setDropping] = useState(false);

  function take(text: string) {
    if (text.trim() === '') return;
    const content = pastedContent(text, t);
    if (typeof content === 'string') onError(content);
    else onChange(content);
  }

  function onPaste(event: ClipboardEvent<HTMLDivElement>) {
    const text = event.clipboardData.getData('text');
    if (text.trim() === '') return;
    event.preventDefault();
    take(text);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDropping(false);
    if (event.dataTransfer.files.length) onFile(event.dataTransfer.files[0]);
  }

  // What the field stands for: its name first, then its details in the data face.
  let parts: string[] = [];
  if (value?.origin.kind === 'file') {
    parts = [value.origin.name, formatBytes(value.size, locale)];
  } else if (value) {
    parts = [t('subscriptions.sources.content.pasted'), t('subscriptions.sources.content.lines', { count: value.origin.lines }), formatBytes(value.size, locale)];
  } else if (current) {
    const label = contentLabel(current.content_format, protocols, t);
    parts = [t('subscriptions.sources.content.current'), ...(label ? [label] : [])];
  }
  const choosing = !current && !value;
  const summary = parts.map((part, index) => index === 0
    ? <span className={cn('truncate', value?.origin.kind === 'file' && 'font-mono text-compact')} key={part}>{part}</span>
    : (
        <Fragment key={part}>
          {current && <span aria-hidden='true' className='mx-1.5 text-[var(--color-text-faint)]'>·</span>}
          <span className='flex-none font-mono text-xs whitespace-nowrap text-[var(--color-text-secondary)] tabular-nums'>{part}</span>
        </Fragment>
      ));
  const reset = current ? t('subscriptions.sources.content.restore') : t('subscriptions.sources.content.clear');

  return (
    <div
      aria-invalid={invalid}
      aria-labelledby={labelId}
      className={cn(
        '@container/file relative flex min-h-(--control-height) min-w-0 items-center rounded-lg border border-input bg-[var(--color-field)] ps-3 pe-1 text-sm outline-none',
        !current && 'h-[calc(2*var(--control-height)+0.75rem)] px-3',
        choosing && 'border-dashed hover:border-[var(--color-border-strong)]',
        'focus-visible:border-[var(--input-focus)]',
        dropping && 'outline-1 -outline-offset-1 outline-input-focus outline-dashed',
        invalid && 'border-destructive focus-visible:border-destructive',
      )}
      data-slot='source-content'
      onDragLeave={() => setDropping(false)}
      onDragOver={(event) => {
        event.preventDefault();
        setDropping(true);
      }}
      onDrop={onDrop}
      onPaste={onPaste}
      ref={fieldRef}
      role='group'
      tabIndex={0}
    >
      {choosing
        ? (
            <Button
              aria-label={t('subscriptions.sources.chooseFile')}
              className='absolute inset-0 flex-col gap-1 px-2 font-normal whitespace-normal'
              onClick={() => fileRef.current?.click()}
              size='content'
              type='button'
              variant='flat'
            >
              <FileUp aria-hidden='true' className='size-5 text-primary' />
              <span>{t('subscriptions.sources.dropFile')}</span>
              <span className='text-xs text-muted-foreground'>{t('subscriptions.sources.fileTypes')}</span>
            </Button>
          )
        : (
            <div className='flex w-full items-center gap-2 @max-[19rem]/file:flex-col @max-[19rem]/file:items-stretch @max-[19rem]/file:gap-1 @max-[19rem]/file:py-1'>
              <div className='flex min-w-0 flex-1 items-center gap-2'>
                <FileText aria-hidden='true' className='size-4 flex-none text-muted-foreground' />
                <span className={cn('min-w-0 flex-1', current ? 'truncate' : 'flex flex-col gap-1 @max-[19rem]/file:flex-row @max-[19rem]/file:justify-between')} role='status' title={parts.join(' · ')}>{summary}</span>
              </div>
              <div className='flex flex-none items-center justify-end gap-0.5'>
                {value && <SourceContentPreview anchor={fieldRef} content={value} />}
                {current && (
                  <IconAction label={t('subscriptions.sources.content.paste')} onClick={() => pasteFromClipboard(take, fieldRef.current)} size='icon-xs'>
                    <ClipboardPaste aria-hidden='true' />
                  </IconAction>
                )}
                <IconAction label={t('subscriptions.sources.chooseFile')} onClick={() => fileRef.current?.click()} size='icon-xs'>
                  <Upload aria-hidden='true' />
                </IconAction>
                {value && (
                  <IconAction label={reset} onClick={() => onChange(null)} size='icon-xs'>
                    <X aria-hidden='true' />
                  </IconAction>
                )}
              </div>
            </div>
          )}
      <input
        accept='.json,.yaml,.yml,.txt,.conf,text/plain,application/json,application/yaml'
        aria-label={t('subscriptions.sources.chooseFile')}
        className='hidden'
        onChange={(event) => {
          if (event.target.files?.length) onFile(event.target.files[0]);
          event.target.value = '';
        }}
        ref={fileRef}
        tabIndex={-1}
        type='file'
      />
    </div>
  );
}

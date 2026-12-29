import type { Ref } from 'react';

import { cn } from '@shared/lib/utils';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { Check, ClipboardPaste, FileUp, Link2, X } from 'lucide-react';
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupTextarea } from '@shared/components/ui/input-group';

import { IconAction } from '@/components/icon-action';

import type { SourceContent } from './source-content';

import { pasteFromClipboard } from './clipboard-paste';
import { pastedContent, webURL } from './source-content';
import { SourceContentPreview } from './source-content-field';

const methods = [
  { value: 'url', icon: Link2 },
  { value: 'paste', icon: ClipboardPaste },
  { value: 'file', icon: FileUp },
] as const;

export type SourceMethod = typeof methods[number]['value'];

/** Text and local files both become file sources. The method only decides how to supply the content. */
export function SourceMethods({ value, onChange }: {
  value: SourceMethod;
  onChange: (method: SourceMethod) => void;
}) {
  const { t } = useTranslation();
  return (
    <ScrollArea className='w-56 flex-none border-e bg-card max-md:w-full max-md:border-e-0 max-md:border-b' contentClassName='px-3 py-5 max-md:p-2'>
      <div aria-label={t('subscriptions.sources.method.title')} className='grid gap-1 max-md:grid-cols-3' role='radiogroup'>
        <span aria-hidden='true' className='mb-1 px-3 text-xs font-medium text-muted-foreground max-md:hidden'>{t('subscriptions.sources.method.title')}</span>
        {methods.map(({ value: method, icon: Icon }) => (
          <label
            className='group/method relative flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2.5 transition-colors hover:bg-[var(--color-hover)] has-checked:bg-accent has-focus-visible:ring-1 has-focus-visible:ring-inset has-focus-visible:ring-ring max-md:justify-center max-md:gap-1.5 max-md:px-1 max-[560px]:flex-col max-[560px]:gap-1 max-[560px]:py-1.5'
            key={method}
          >
            <input
              aria-label={t(`subscriptions.sources.method.${method}`)}
              checked={method === value}
              className='sr-only'
              name='source-method'
              onChange={() => onChange(method)}
              type='radio'
              value={method}
            />
            <Icon aria-hidden='true' className='size-4.5 flex-none text-muted-foreground group-has-checked/method:text-primary max-sm:size-4' />
            <span className='flex min-w-0 flex-1 flex-col gap-0.5 max-md:flex-none'>
              <span className='font-medium max-sm:text-xs'>{t(`subscriptions.sources.method.${method}`)}</span>
              <span className='text-xs text-muted-foreground max-md:hidden'>{t(`subscriptions.sources.method.${method}Hint`)}</span>
            </span>
            {value === method && <Check aria-hidden='true' className='size-4 flex-none text-primary max-md:hidden' />}
          </label>
        ))}
      </div>
    </ScrollArea>
  );
}

/** The initial URL field also takes a direct paste or file drop, without requiring a method change first. */
export function SourceInput({ id, inputRef, invalid, method, onContent, onError, onFile, onURL, pasted, url }: {
  id: string;
  method: 'paste' | 'url';
  url: string;
  pasted: SourceContent | null;
  onFile: (file: File) => void;
  onURL: (url: string) => void;
  onContent: (content: SourceContent | null) => void;
  onError: (text: string) => void;
  inputRef: Ref<HTMLInputElement>;
  invalid?: boolean;
}) {
  const { t } = useTranslation();
  const fieldRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [dropping, setDropping] = useState(false);

  function take(value: string) {
    // A single HTTP proxy link in the text editor must stay content.
    if (method === 'url') {
      const trimmed = value.trim();
      if (!trimmed) return;
      if (!trimmed.includes('\n') && webURL(trimmed)) return onURL(trimmed);
    }
    const content = pastedContent(value, t);
    if (typeof content === 'string') return onError(content);
    onContent(value === '' ? null : content);
  }

  return (
    <div
      className={cn('relative min-w-0 rounded-lg', dropping && 'outline-1 outline-dashed outline-primary')}
      onDragLeave={() => setDropping(false)}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        setDropping(false);
        onFile(event.dataTransfer.files[0]);
      }}
    >
      {method === 'url'
        ? (
            <InputGroup>
              <InputGroupInput
                aria-invalid={invalid}
                autoComplete='off'
                className={cn(url && 'font-mono md:text-compact')}
                id={id}
                maxLength={4096}
                onChange={event => onURL(event.target.value)}
                onPaste={(event) => {
                  const text = event.clipboardData.getData('text');
                  if (text.includes('\n') || (!url.trim() && !webURL(text.trim()))) {
                    event.preventDefault();
                    take(text);
                  }
                }}
                placeholder={t('subscriptions.sources.sourcePlaceholder')}
                ref={inputRef}
                spellCheck={false}
                value={url}
              />
              <InputGroupAddon align='inline-end'>
                <IconAction label={t('subscriptions.sources.content.paste')} onClick={() => pasteFromClipboard(take, document.getElementById(id))} size='icon-xs'>
                  <ClipboardPaste aria-hidden='true' />
                </IconAction>
              </InputGroupAddon>
            </InputGroup>
          )
        : (
            <InputGroup className='has-[>textarea]:h-[calc(2*var(--control-height)+0.75rem)]' ref={fieldRef}>
              <InputGroupTextarea
                aria-invalid={invalid}
                autoCapitalize='off'
                autoComplete='off'
                className='h-full min-w-0 field-sizing-fixed pe-1 font-mono placeholder:font-sans md:text-compact'
                id={id}
                onChange={event => take(event.target.value)}
                placeholder={t('subscriptions.sources.textPlaceholder')}
                ref={areaRef}
                spellCheck={false}
                value={pasted?.text ?? ''}
              />
              <div className='flex flex-col gap-0.5 self-start pt-1 pe-1'>
                {pasted && <SourceContentPreview anchor={fieldRef} content={pasted} />}
                <IconAction
                  label={t(pasted ? 'subscriptions.sources.content.clear' : 'subscriptions.sources.content.paste')}
                  onClick={() => {
                    if (!pasted) return pasteFromClipboard(take, areaRef.current);
                    onContent(null);
                    areaRef.current?.focus();
                  }}
                  size='icon-xs'
                >
                  {pasted ? <X aria-hidden='true' /> : <ClipboardPaste aria-hidden='true' />}
                </IconAction>
              </div>
            </InputGroup>
          )}
    </div>
  );
}

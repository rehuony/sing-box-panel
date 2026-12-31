import type { ReactNode } from 'react';
import type { EditorView } from '@codemirror/view';

import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/button';
import { toast } from '@shared/components/ui/toast-manager';
import { lazy, Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@shared/components/ui/dialog';

import type { RuleLine } from '@/api/api-client';

import { SelectField } from '@/components/select-field';
import { LoadingState } from '@/components/loading-state';

import type { PlainKind } from './rule-lines';

import { lineKey, readTyped, selectLine } from './rule-lines';

const RuleLinesEditor = lazy(() => import('./rule-text').then(module => ({ default: module.RuleLinesEditor })));

const PLAIN_KINDS: readonly PlainKind[] = ['auto', 'domain', 'domain_suffix', 'domain_keyword', 'ip_cidr', 'list'];

/**
 * Adding to a set and importing a new one share the same row preview.
 * A new set always detects types and only skips repeats in the pasted text.
 */
export function RuleLinesForm({ children, current, onClose, onSubmit }: {
  children?: ReactNode;
  /** Omitted when importing into a new set. An existing set can itself be empty. */
  current?: readonly RuleLine[];
  onClose: () => void;
  onSubmit: (lines: RuleLine[]) => void;
}) {
  const { t } = useTranslation();
  const importing = current === undefined;
  const [text, setText] = useState('');
  const [plain, setPlain] = useState<PlainKind>('auto');
  const dialogRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<EditorView | null>(null);
  const [ready, setReady] = useState(false);
  const attachEditor = useCallback((view: EditorView | null) => {
    editorRef.current = view;
    setReady(!!view);
  }, []);
  // Wait for the editor to finish mounting. Keep focus if the user moved to another field while it loaded.
  useLayoutEffect(() => {
    if (ready && document.activeElement === dialogRef.current) editorRef.current?.focus();
  }, [ready]);
  const held = useMemo(() => new Set(current?.map(lineKey)), [current]);
  const typed = useMemo(() => readTyped(text, plain, held), [held, plain, text]);
  const count = typed.reduce((sum, line) => sum + line.lines.length, 0);
  const written = typed.filter(line => line.state !== 'blank').length;
  const unread = typed.filter(line => line.state === 'unread').length;

  function submit() {
    const first = typed.findIndex(line => line.state === 'unread');
    if (first >= 0) {
      selectLine(editorRef.current, first + 1);
      const line = text.split(/\r?\n/)[first]!.trim();
      toast.add({
        title: unread > 1 ? t('rules.addLines.unreadMore', { count: unread - 1, line }) : t('rules.addLines.unreadLine', { line }),
        type: 'error',
      });
      return;
    }
    const lines = typed.flatMap(line => line.lines);
    if (lines.length === 0) {
      toast.add({ title: importing ? t('rules.import.nothing') : t('rules.entries.nothingNew'), type: 'warning' });
      return;
    }
    onSubmit(lines);
    if (importing) return;
    const skipped = typed.reduce((sum, line) => sum + line.repeats, 0);
    if (skipped > 0) toast.add({ title: t('rules.addLines.addedSkipped', { count: lines.length, skipped }), type: 'info' });
    setText('');
    setPlain('auto');
    onClose();
  }

  const action = importing
    ? count > 0 ? t('rules.import.count', { count }) : t('rules.import.action')
    : count > 0 ? t('rules.addLines.action', { count }) : t('rules.entries.add');

  return (
    <DialogContent
      className='flex flex-col gap-4 [--dialog-inset:1.25rem]'
      initialFocus={() => editorRef.current?.contentDOM ?? dialogRef.current}
      ref={dialogRef}
      size='wide'
    >
      <DialogHeader>
        <DialogTitle>{importing ? t('rules.import.title') : t('rules.entries.addLabel')}</DialogTitle>
      </DialogHeader>
      {children}
      <div
        className='flex min-h-30 min-w-0 flex-col overflow-hidden rounded-[var(--radius-control)] border border-input transition-colors [--kind-width:92px] focus-within:border-[var(--color-border-strong)] min-[520px]:data-import:[--kind-width:7rem] max-[520px]:data-import:[--kind-width:76px]'
        data-import={importing ? '' : undefined}
      >
        <div className='flex min-h-9 flex-none items-center gap-3 border-b border-border bg-[var(--color-surface-raised)] ps-1 pe-3 text-xs text-[var(--color-text-faint)]'>
          <div className='flex w-(--kind-width) flex-none'>
            {importing
              ? <span className='ps-2'>{t('rules.entries.head.kind')}</span>
              : (
                  <SelectField<PlainKind>
                    aria-label={t('rules.addLines.kind')}
                    className='h-(--control-height-xs) max-w-full gap-1.5 px-2 text-xs font-medium text-foreground md:text-xs'
                    items={PLAIN_KINDS.map(value => ({
                      value,
                      label: t(`rules.addLines.plain.${value}`),
                      detail: t(`rules.addLines.plainDetail.${value}`),
                    }))}
                    onValueChange={setPlain}
                    value={plain}
                    variant='flat'
                  />
                )}
          </div>
          <span className='truncate'>{importing ? t('rules.import.text') : t('rules.entries.head.value')}</span>
          <span className='ms-auto flex flex-none gap-3 tabular-nums'>
            {written > 0 ? <span className={unread > 0 ? 'max-[520px]:hidden' : undefined}>{t('rules.addLines.lines', { count: written })}</span> : null}
            {unread > 0 ? <span className='text-[var(--color-danger-text)]'>{t('rules.addLines.unreadCount', { count: unread })}</span> : null}
          </span>
        </div>
        <div className='h-64 min-h-0 min-w-0'>
          <Suspense fallback={<LoadingState className='h-full' fullScreen={false} label={t('common.loading')} />}>
            <RuleLinesEditor
              held={held}
              importing={importing}
              onChange={setText}
              onSubmit={submit}
              plain={plain}
              ref={attachEditor}
              value={text}
            />
          </Suspense>
        </div>
      </div>
      <DialogFooter className='mt-0'>
        <Button onClick={onClose} type='button' variant='outline'>{t('common.cancel')}</Button>
        <Button aria-keyshortcuts='Meta+Enter' disabled={!ready} onClick={submit} type='button'>
          {action}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

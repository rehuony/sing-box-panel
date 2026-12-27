import { createPortal } from 'react-dom';
import { EditorView } from '@codemirror/view';
import { useTranslation } from 'react-i18next';
import { useMemo, useRef, useState } from 'react';
import { toast } from '@shared/components/ui/toast-manager';
import { openSearchPanel, search } from '@codemirror/search';
import { Copy, RotateCcw, Search, WandSparkles } from 'lucide-react';

import type { KernelParameter } from '@/api/api-client';

import { IconAction } from '@/components/icon-action';
import { FileToolbar } from '@/components/title-strip';
import { InfoTooltip } from '@/components/info-tooltip';
import { CodeEditor, EditorSearchPanel, SearchPanelHost } from '@/components/code-editor';

import { kernelEditor } from './kernel-editor';
import { kernelText, recommendedText } from './kernel-policy';

export function KernelParameters({ parameters, edits, update, disabled, invalid }: {
  parameters: KernelParameter[];
  edits: string | null;
  update: (edits: string | null) => void;
  disabled: boolean;
  invalid: boolean;
}) {
  const { t } = useTranslation();
  const editorRef = useRef<EditorView | null>(null);
  const [panel, setPanel] = useState<SearchPanelHost | null>(null);
  const extensions = useMemo(() => [
    kernelEditor,
    search({
      top: true, literal: true,
      createPanel: view => new SearchPanelHost(view, setPanel, () => setPanel(null)),
    }),
    EditorView.contentAttributes.of({
      'aria-keyshortcuts': 'Control+/ Meta+/',
      ...(invalid && { 'aria-invalid': 'true', 'aria-describedby': 'host-kernel-problem' }),
    }),
  ], [invalid]);
  const saved = kernelText(parameters, t);
  const text = edits ?? saved;
  const change = (next: string) => update(next === saved && !parameters.some(field => field.conflict) ? null : next);
  const editable = parameters.some(field => !field.unavailable || (field.managed && !field.baseline));
  const canRecommend = parameters.some(field => !field.unavailable && field.recommended);
  const title = t('node.host.kernel');

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      toast.add({ title: t('node.host.copied'), type: 'success' });
    } catch {
      toast.add({ title: t('node.host.copyFailed'), type: 'error' });
    }
  }

  return (
    <>
      <FileToolbar
        toolsClassName='sm:-me-2 max-sm:me-1 @max-[21rem]:basis-auto @max-[27rem]:pointer-coarse:basis-auto'
        tools={(
          <>
            <IconAction
              aria-keyshortcuts='Control+f Meta+f'
              label={t('configuration.advanced.search')}
              onClick={() => editorRef.current && openSearchPanel(editorRef.current)}
              variant='flat'
            >
              <Search aria-hidden />
            </IconAction>
            <IconAction
              disabled={disabled || invalid || !canRecommend}
              label={t('node.host.recommend')}
              onClick={() => change(recommendedText(parameters, text))}
              variant='flat'
            >
              <WandSparkles aria-hidden />
            </IconAction>
            <IconAction
              disabled={disabled || !editable}
              label={t('node.host.restore')}
              onClick={() => change(kernelText(parameters, t, true))}
              variant='flat'
            >
              <RotateCcw aria-hidden />
            </IconAction>
          </>
        )}
        copy={(
          <IconAction disabled={!text.trim()} label={t('node.host.copy')} onClick={() => void copy()} variant='flat'>
            <Copy aria-hidden />
          </IconAction>
        )}
      >
        <div className='flex min-w-0 flex-1 items-center gap-1 max-sm:ps-3'>
          <h3 className='min-w-0 truncate text-sm font-medium' title={title}>{title}</h3>
          <InfoTooltip label={title}>{t('node.host.kernelHelp')}</InfoTooltip>
        </div>
      </FileToolbar>
      <div
        className='relative isolate min-h-56 min-w-0 flex-1 text-compact [contain:size] [--kernel-inset:var(--space-sm)] @max-lg/field-group:[--kernel-inset:var(--space-xs)] after:pointer-events-none after:absolute after:inset-0 after:z-10 focus-within:after:border focus-within:after:border-[var(--color-border-strong)] data-invalid:after:border data-invalid:after:border-destructive pointer-coarse:text-base'
        data-invalid={invalid || undefined}
      >
        <CodeEditor
          disabled={disabled || !editable}
          extensions={extensions}
          label={title}
          language='plain'
          onChange={change}
          ref={editorRef}
          value={edits === null && !saved ? `# ${t('node.host.noKernelReadings')}` : text}
        />
        {panel && createPortal(<EditorSearchPanel host={panel} />, panel.dom)}
      </div>
    </>
  );
}

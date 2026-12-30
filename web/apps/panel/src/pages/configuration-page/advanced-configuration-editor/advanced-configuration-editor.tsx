import { Braces } from 'lucide-react';
import { basicSetup } from 'codemirror';
import { createPortal } from 'react-dom';
import { search } from '@codemirror/search';
import { json } from '@codemirror/lang-json';
import { useTranslation } from 'react-i18next';
import { indentUnit } from '@codemirror/language';
import { isolateHistory } from '@codemirror/commands';
import { EditorView, keymap } from '@codemirror/view';
import { useLayoutEffect, useRef, useState } from 'react';
import { Compartment, EditorState, Transaction } from '@codemirror/state';

import { IconAction } from '@/components/icon-action';
import { ErrorNotice } from '@/components/error-notice';
import { ToolbarActions } from '@/components/workspace-toolbar';
import { chineseEditorPhrases, EditorSearchPanel, editorTheme, EditorTools, SearchPanelHost } from '@/components/code-editor';

import { encodeCanonicalDraft, parseCanonicalDraft } from '../use-canonical-configuration';

const configurationTheme = EditorView.theme({
  '&.cm-editor': { backgroundColor: 'transparent' },
  '&.cm-editor .cm-scroller': { lineHeight: '1.65em' },
  // Keep the fixed gutter opaque when long lines scroll behind it.
  '&.cm-editor .cm-gutters': { backgroundColor: 'var(--color-surface)', borderInlineEnd: '1px solid var(--border)', paddingInline: '8px 4px' },
  '&.cm-editor .cm-lineNumbers': { color: 'var(--color-text-faint)', fontSize: 'var(--text-xs)' },
  '&.cm-editor .cm-activeLineGutter': { backgroundColor: 'transparent' },
  '&.cm-focused .cm-activeLineGutter': { color: 'var(--foreground)' },
  '&:not(.cm-focused) .cm-activeLine': { backgroundColor: 'transparent' },
  '&.cm-editor .cm-line': { paddingInlineStart: '12px' },
});

export interface AdvancedConfigurationEditorProps {
  text: string;
  error: unknown;
  disabled: boolean;
  onChange: (text: string) => void;
  toolbarTarget?: HTMLElement | null;
}

function formatDocument(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  try {
    const text = view.state.doc.toString();
    const formatted = encodeCanonicalDraft(parseCanonicalDraft(text), 2);
    if (formatted !== text) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: formatted },
        annotations: [Transaction.userEvent.of('input.format'), isolateHistory.of('full')],
      });
    }
    return true;
  } catch {
    // Keep incomplete input intact; the canonical editor displays its parse error.
    return false;
  }
}

export function AdvancedConfigurationEditor({
  disabled, text, error, onChange, toolbarTarget,
}: AdvancedConfigurationEditorProps) {
  const { t, i18n } = useTranslation();
  const hostRef = useRef<HTMLDivElement>(null);
  const [searchPanel, setSearchPanel] = useState<SearchPanelHost | null>(null);
  const editorRef = useRef<EditorView | null>(null);
  const optionsRef = useRef(new Compartment());
  const latestRef = useRef({ text, onChange });
  useLayoutEffect(() => {
    latestRef.current = { text, onChange };
  });

  useLayoutEffect(() => {
    if (!hostRef.current) return;
    let disposed = false;
    const view = new EditorView({
      parent: hostRef.current,
      doc: latestRef.current.text,
      extensions: [
        EditorView.cspNonce.of(document.querySelector<HTMLMetaElement>('meta[name="sing-box-panel-style-nonce"]')?.content ?? ''),
        keymap.of([{ key: 'Mod-Shift-f', run: formatDocument }]),
        search({
          top: true, literal: true,
          createPanel: view => new SearchPanelHost(view, setSearchPanel, () => {
            if (!disposed) setSearchPanel(null);
          }),
        }),
        basicSetup, json(), indentUnit.of('  '), editorTheme, configurationTheme,
        optionsRef.current.of([]),
        EditorView.updateListener.of(update => {
          if (update.docChanged) latestRef.current.onChange(update.state.doc.toString());
        }),
      ],
    });
    editorRef.current = view;
    return () => {
      disposed = true;
      editorRef.current = null;
      view.destroy();
    };
  }, []);

  useLayoutEffect(() => {
    const view = editorRef.current;
    if (!view) return;
    view.dispatch({ effects: optionsRef.current.reconfigure([
      EditorState.readOnly.of(disabled),
      EditorView.editable.of(!disabled),
      EditorView.contentAttributes.of({
        'aria-label': t('configuration.advanced.document'),
        'aria-invalid': String(error !== null),
        'aria-disabled': String(disabled),
        ...(error !== null ? { 'aria-describedby': 'configuration-json-error' } : {}),
      }),
      EditorState.phrases.of(i18n.language.startsWith('zh') ? chineseEditorPhrases : {}),
    ]) });
  }, [disabled, error, i18n.language, t]);

  useLayoutEffect(() => {
    const view = editorRef.current;
    if (view && view.state.doc.toString() !== text) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        annotations: Transaction.addToHistory.of(false),
      });
    }
  }, [text]);

  return (
    <div className='flex h-full min-h-0 min-w-0 flex-col'>
      <ToolbarActions target={toolbarTarget}>
        <EditorTools editorRef={editorRef} searchLabel={t('configuration.advanced.search')}>
          <IconAction
            aria-keyshortcuts='Control+Shift+f Meta+Shift+f'
            disabled={disabled || error !== null}
            label={t('configuration.advanced.format')}
            onClick={() => {
              const view = editorRef.current;
              if (!view) return;
              view.focus();
              formatDocument(view);
            }}
            variant='flat'
          >
            <Braces aria-hidden />
          </IconAction>
        </EditorTools>
      </ToolbarActions>
      <div className='min-h-0 min-w-0 flex-1 overflow-hidden' ref={hostRef} />
      {searchPanel && createPortal(<EditorSearchPanel host={searchPanel} />, searchPanel.dom)}
      {error === null ? null : <ErrorNotice id='configuration-json-error' error={error instanceof Error ? error.message : t('configuration.advanced.invalidJSON')} />}
    </div>
  );
}

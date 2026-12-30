import type { Ref } from 'react';
import type { Extension } from '@codemirror/state';

import { basicSetup } from 'codemirror';
import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { EditorView } from '@codemirror/view';
import { useTranslation } from 'react-i18next';
import { indentUnit } from '@codemirror/language';
import { useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { Compartment, EditorState, Transaction } from '@codemirror/state';

import { chineseEditorPhrases, editorTheme } from './editor-theme';

/** The languages the editor highlights; plain text has line numbers alone. */
export type CodeEditorLanguage = 'json' | 'yaml' | 'plain';

const languages = { json: () => [json()], yaml: () => [yaml()], plain: () => [] };

/**
 * A code editor in the panel's theme with the language's highlighting.
 * Its text follows value, which it reports on every change.
 */
export function CodeEditor({
  value, onChange, language, label, disabled = false, setup = basicSetup, extensions, ref,
}: {
  value: string;
  /** Without a change handler the document is read-only and still searchable. */
  onChange?: (value: string) => void;
  language: CodeEditorLanguage;
  /** The editor's accessible name. */
  label: string;
  disabled?: boolean;
  /** A smaller editor can supply its own base keymap and tools. */
  setup?: Extension;
  /** More of the editor's setup, such as a language of the caller's own. */
  extensions?: Extension;
  /** The editor's view, to move its selection from outside. */
  ref?: Ref<EditorView | null>;
}) {
  const { i18n } = useTranslation();
  const readOnly = !onChange;
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<EditorView | null>(null);
  const optionsRef = useRef(new Compartment());
  const latestRef = useRef({ value, onChange });
  useLayoutEffect(() => {
    latestRef.current = { value, onChange };
  });

  useLayoutEffect(() => {
    if (!hostRef.current) return;
    const view = new EditorView({
      parent: hostRef.current,
      doc: latestRef.current.value,
      extensions: [
        EditorView.cspNonce.of(document.querySelector<HTMLMetaElement>('meta[name="sing-box-panel-style-nonce"]')?.content ?? ''),
        optionsRef.current.of([]),
        EditorView.updateListener.of(update => {
          if (update.transactions.some(tr => tr.docChanged && !tr.annotation(Transaction.remote))) {
            latestRef.current.onChange?.(update.state.doc.toString());
          }
        }),
      ],
    });
    editorRef.current = view;
    return () => {
      editorRef.current = null;
      view.destroy();
    };
  }, []);
  // After the view is made, which happens in the effect above.
  useImperativeHandle<EditorView | null, EditorView | null>(ref, () => editorRef.current, []);

  useLayoutEffect(() => {
    editorRef.current?.dispatch({ effects: optionsRef.current.reconfigure([
      setup, indentUnit.of('  '), editorTheme,
      languages[language](),
      extensions ?? [],
      EditorState.readOnly.of(disabled || readOnly),
      EditorView.editable.of(!disabled && !readOnly),
      EditorView.contentAttributes.of({ 'aria-label': label, 'aria-disabled': String(disabled), ...(readOnly ? { tabindex: '0' } : {}) }),
      EditorState.phrases.of(i18n.language.startsWith('zh') ? chineseEditorPhrases : {}),
    ]) });
  }, [disabled, extensions, i18n.language, label, language, readOnly, setup]);

  // A value set from outside, such as the default restored, replaces the text without an undo step.
  useLayoutEffect(() => {
    const view = editorRef.current;
    if (view && view.state.doc.toString() !== value) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
        annotations: [Transaction.addToHistory.of(false), Transaction.remote.of(true)],
      });
    }
  }, [value]);

  return <div className='h-full min-h-0 min-w-0 overflow-hidden' ref={hostRef} />;
}

import type { ChangeSpec } from '@codemirror/state';

import { tags } from '@lezer/highlight';
import { EditorState } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { EditorView, highlightActiveLine, highlightActiveLineGutter, lineNumbers } from '@codemirror/view';

const assignment = /^((?:[#;][ \t]*)?net\.[\w.]+)[ \t]*=[ \t]*/;

/** Edit only the separators, keeping values, comments and selection in place. */
export function formatKernel(view: EditorView) {
  view.focus();
  const insert = ' = ';
  const changes: ChangeSpec[] = [];
  for (const line of view.state.doc.toString().matchAll(new RegExp(assignment, 'gm'))) {
    const length = line[1]!.length;
    if (line[0].slice(length) !== insert) {
      changes.push({ from: line.index + length, to: line.index + line[0].length, insert });
    }
  }
  if (changes.length) view.dispatch({ changes, userEvent: 'input.format', annotations: isolateHistory.of('full') });
}

/** A system reading is a commented assignment. Keep its value legible and the # editable. */
export const kernelEditor = [
  lineNumbers(),
  highlightActiveLine(),
  highlightActiveLineGutter(),
  EditorView.lineWrapping,
  // Deleting the marker by hand takes its separator with it, just like the comment shortcut.
  EditorState.transactionFilter.of((tr) => {
    if (!tr.isUserEvent('delete')) return tr;
    const spaces: ChangeSpec[] = [];
    tr.changes.iterChangedRanges((from, to) => {
      if (to !== from + 1) return;
      const line = tr.startState.doc.lineAt(from);
      if (from === line.from && /^[#;] /.test(line.text) && assignment.test(line.text)) {
        spaces.push({ from: to, to: to + 1 });
      }
    });
    return spaces.length ? [tr, { changes: spaces }] : tr;
  }),
  StreamLanguage.define({
    name: 'sysctl',
    languageData: { commentTokens: { line: '#' } },
    tokenTable: { systemKey: tags.special(tags.propertyName) },
    token(stream) {
      if (stream.eatSpace()) return null;
      if (stream.sol() && assignment.test(stream.string) && stream.eat(/[#;]/)) return 'comment';
      if (stream.eat(/[#;]/)) {
        stream.skipToEnd();
        return 'comment';
      }
      if (stream.match(/^net\.(?:ipv4|core)\.(?=[\w.]+\s*=)/, true)) return 'namespace';
      if (stream.match(/^[\w.]+(?=\s*=)/, true)) return /^[#;]/.test(stream.string) ? 'systemKey' : 'propertyName';
      if (stream.eat('=')) return 'punctuation';
      if (stream.eatWhile(/\d/)) return 'number';
      stream.eatWhile(/[^\s#;=]/);
      return 'string';
    },
  }),
  syntaxHighlighting(HighlightStyle.define([
    { tag: tags.namespace, class: 'cm-sysctl-scope' },
    { tag: tags.propertyName, class: 'cm-sysctl-key' },
    { tag: tags.special(tags.propertyName), class: 'cm-sysctl-system' },
  ])),
  EditorView.theme({
    '&.cm-editor': { fontSize: 'inherit', backgroundColor: 'transparent' },
    '&.cm-editor .cm-scroller': { lineHeight: 'inherit' },
    '&.cm-editor .cm-gutters': { backgroundColor: 'var(--color-surface)', borderInlineEnd: '1px solid var(--border)' },
    '&.cm-editor .cm-lineNumbers': { color: 'var(--color-text-faint)', fontSize: 'var(--text-xs)' },
    '&.cm-editor .cm-lineNumbers .cm-gutterElement': { paddingInline: 'var(--kernel-inset)' },
    '&.cm-editor .cm-activeLineGutter': { backgroundColor: 'transparent' },
    '&.cm-focused .cm-activeLineGutter': { color: 'var(--foreground)' },
    '&:not(.cm-focused) .cm-activeLine': { backgroundColor: 'transparent' },
    '&.cm-editor .cm-line': { paddingInline: 'var(--kernel-inset)' },
    '.cm-sysctl-scope': { color: 'var(--muted-foreground)' },
    '.cm-sysctl-system': { color: 'var(--color-text-secondary)' },
  }),
];

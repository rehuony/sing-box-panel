import { tags } from '@lezer/highlight';
import { Decoration, EditorView } from '@codemirror/view';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';

// One column for the longest supported key (34 characters) plus "# ". Search
// and selection may split a syntax token, so align the whole name outside them.
const column = 'break-all @min-[34rem]/field-group:inline-block @min-[34rem]/field-group:min-w-[36ch]';
const system = Decoration.mark({ class: `${column} cm-sysctl-system` });
const managed = Decoration.mark({ class: `${column} @min-[34rem]/field-group:ps-[2ch]` });
const value = Decoration.mark({ class: 'inline-block max-w-full align-top' });
const assignment = /^(?:[#;]\s*)?net\.[\w.]+(?=\s*=)/;

/** A system reading is a commented assignment. Keep its value legible and the # editable. */
export const kernelEditor = [
  EditorView.lineWrapping,
  EditorView.outerDecorations.compute(['doc'], ({ doc }) => {
    const ranges = [];
    let from = 0;
    for (const line of doc.iterLines()) {
      const key = assignment.exec(line)?.[0];
      if (key) {
        ranges.push((key.startsWith('net.') ? managed : system).range(from, from + key.length));
        // A TCP buffer has three values. Wrap the assignment at = before splitting that triplet.
        const start = line.indexOf('=');
        const end = line.indexOf('#', start);
        ranges.push(value.range(from + start, from + (end < 0 ? line.length : end)));
      }
      from += line.length + 1;
    }
    return Decoration.set(ranges);
  }),
  StreamLanguage.define({
    name: 'sysctl',
    languageData: { commentTokens: { line: '#' } },
    token(stream) {
      if (stream.eatSpace()) return null;
      if (stream.sol() && assignment.test(stream.string) && stream.eat(/[#;]/)) return 'comment';
      if (stream.eat(/[#;]/)) {
        stream.skipToEnd();
        return 'comment';
      }
      if (stream.match(/^net\.(?:ipv4|core)\.(?=[\w.]+\s*=)/, true)) return 'namespace';
      if (stream.match(/^[\w.]+(?=\s*=)/, true)) return 'propertyName';
      if (stream.eat('=')) return 'punctuation';
      if (stream.eatWhile(/\d/)) return 'number';
      stream.eatWhile(/[^\s#;=]/);
      return 'string';
    },
  }),
  syntaxHighlighting(HighlightStyle.define([
    { tag: tags.namespace, class: 'cm-sysctl-scope' },
    { tag: tags.propertyName, class: 'cm-sysctl-key' },
  ])),
  EditorView.theme({
    '&.cm-editor': { fontSize: 'inherit', backgroundColor: 'transparent' },
    '&.cm-editor .cm-scroller': { lineHeight: 'inherit' },
    '&.cm-editor .cm-gutters': { backgroundColor: 'var(--color-surface)', borderInlineEnd: '1px solid var(--border)' },
    '&.cm-editor .cm-lineNumbers': { color: 'var(--color-text-faint)', fontSize: 'var(--text-xs)' },
    '&.cm-editor .cm-lineNumbers .cm-gutterElement': { paddingInline: 'var(--kernel-inset)' },
    '&.cm-editor .cm-foldGutter': { display: 'none' },
    '&.cm-editor .cm-activeLineGutter': { backgroundColor: 'transparent' },
    '&.cm-focused .cm-activeLineGutter': { color: 'var(--foreground)' },
    '&:not(.cm-focused) .cm-activeLine': { backgroundColor: 'transparent' },
    '&.cm-editor .cm-line': { paddingInline: 'var(--kernel-inset)' },
    '&.cm-editor .cm-panels.cm-panels-top': { position: 'static', width: '100%' },
    '.cm-sysctl-scope': { color: 'var(--muted-foreground)' },
    '.cm-sysctl-system .cm-sysctl-key': { color: 'var(--color-text-secondary)' },
  }),
];

import type { Ref } from 'react';
import type { Extension } from '@codemirror/state';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';

import { useTranslation } from 'react-i18next';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { Prec, RangeSetBuilder } from '@codemirror/state';
import { Decoration, EditorView, keymap, placeholder, ViewPlugin } from '@codemirror/view';

import type { RuleLine } from '@/api/api-client';

import { CodeEditor } from '@/components/code-editor';

import type { PlainKind, TypedLine } from './rule-lines';

import { readTyped } from './rule-lines';
import { ruleText } from './rule-text-language';

/** A set as rule text, one rule a line, with line numbers and the rules' colours. */
export function RuleText({ label, onChange, ref, value }: {
  value: string;
  label: string;
  ref: Ref<EditorView | null>;
  onChange: (value: string) => void;
}) {
  return (
    <div className='min-h-0 flex-1 border-t'>
      <CodeEditor extensions={ruleText} label={label} language='plain' onChange={onChange} ref={ref} value={value} />
    </div>
  );
}

/** What each choice looks like typed, shown while the field is empty. */
const EXAMPLES: Record<PlainKind, string> = {
  auto: 'example.com\nDOMAIN-KEYWORD,tracker\n203.0.113.0/24\ngeosite:netflix\nhttps://example.org/list',
  domain: 'example.com\napi.example.com',
  domain_suffix: 'example.com\nexample.org',
  domain_keyword: 'tracker\nanalytics',
  ip_cidr: '203.0.113.0/24\n2001:db8::/32',
  list: 'geosite:netflix\ngeoip:telegram\nhttps://example.com/list.txt',
};

/** The syntax role a line's reading takes, its value's: a list a property, an address a number, a domain a string. */
function tone(kind: RuleLine['kind']): string {
  if (kind === 'list') return 'property';
  return kind === 'ip_cidr' ? 'number' : 'string';
}

/**
 * Reads each line at its start, in the column its row leaves free: its kind
 * in its value's colour, a line the set has faint, one that does not read in danger.
 */
function lineMarks(read: (text: string) => TypedLine[], reading: (line: TypedLine) => string): Extension {
  const build = (view: EditorView): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    read(view.state.doc.toString()).forEach((line, index) => {
      if (line.state === 'blank') return;
      const at = view.state.doc.line(index + 1);
      let mark = `cm-line-${line.state}`;
      if (line.state === 'new') {
        const tones = new Set(line.lines.map(each => tone(each.kind)));
        if (tones.size === 1) mark += ` cm-reading-${[...tones][0]}`;
        // The definition highlighter expects a single rule, but a paste can hold several values on one line.
        if (line.lines.length + line.repeats > 1) mark += ' cm-line-values';
      }
      builder.add(at.from, at.from, Decoration.line({ attributes: { 'data-reading': reading(line) }, class: mark }));
    });
    return builder.finish();
  };
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged) this.decorations = build(update.view);
    }
  }, { decorations: plugin => plugin.decorations });
}

/**
 * The chosen type's examples as rows like the lines they stand for, each read
 * in the first column; the placeholder's first child, so the caret takes the
 * first row's line.
 */
function exampleRows(lines: readonly string[], readings: readonly string[]): HTMLElement {
  const rows = document.createElement('span');
  rows.className = 'cm-examples';
  lines.forEach((line, index) => {
    const row = document.createElement('span');
    row.className = 'cm-example';
    row.dataset.reading = readings[index];
    row.textContent = line;
    rows.append(row);
  });
  return rows;
}

/**
 * The editor as rows under the field's header, over the editor theme: no
 * gutters, each line a 28px row divided from the next by a hairline, its
 * reading in the first column at the text's size, the row being edited washed
 * once there is text; the examples drawn as the same rows, faint and light.
 */
const fieldTheme = EditorView.theme({
  '&': { backgroundColor: 'transparent', fontSize: 'var(--text-xs)' },
  '.cm-scroller': { lineHeight: '20px' },
  '.cm-gutters': { display: 'none' },
  '.cm-content': { padding: '0' },
  '.cm-line': { position: 'relative', padding: '4px 12px 4px calc(var(--kind-width) + 16px)' },
  '.cm-line:not(:last-child)': { boxShadow: 'inset 0 -1px 0 var(--border)' },
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '&.cm-focused .cm-activeLine:not(:has(.cm-placeholder))': { backgroundColor: 'var(--color-hover)' },
  '.cm-placeholder': { width: '100%', color: 'var(--color-text-faint)', fontWeight: '300' },
  '.cm-examples, .cm-example': { display: 'block' },
  '.cm-example': { position: 'relative' },
  '.cm-example + .cm-example': { marginTop: '8px' },
  '.cm-example:not(:last-child)::after': {
    content: '""', position: 'absolute', bottom: '-4px', insetInlineStart: 'calc(-16px - var(--kind-width))', insetInlineEnd: '-12px',
    borderBottom: '1px solid var(--border)',
  },
  '.cm-line[data-reading]::before, .cm-example::before': {
    content: 'attr(data-reading)', position: 'absolute', width: 'calc(var(--kind-width) - 8px)',
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--font-body)',
  },
  '.cm-line[data-reading]::before': { top: '4px', insetInlineStart: '12px' },
  '.cm-example::before': { top: '0', insetInlineStart: 'calc(-4px - var(--kind-width))' },
  '.cm-line::before': { color: 'var(--color-text-secondary)' },
  '.cm-line-values span': { color: 'inherit' },
  '.cm-reading-string, .cm-reading-string::before': { color: 'var(--color-syntax-string)' },
  '.cm-reading-number, .cm-reading-number::before': { color: 'var(--color-syntax-number)' },
  '.cm-reading-property, .cm-reading-property::before': { color: 'var(--color-syntax-property)' },
  '.cm-line-held, .cm-line-held span, .cm-line-held::before': { color: 'var(--color-text-faint)' },
  '.cm-line-unread, .cm-line-unread span, .cm-line-unread::before': { color: 'var(--color-danger-text)' },
});

export function RuleLinesEditor({ held, importing, onChange, onSubmit, plain, ref, value }: {
  held: ReadonlySet<string>;
  importing: boolean;
  plain: PlainKind;
  value: string;
  ref: Ref<EditorView | null>;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation();
  const submitRef = useRef(onSubmit);
  useLayoutEffect(() => {
    submitRef.current = onSubmit;
  });
  const extensions = useMemo(() => {
    const reading = (line: TypedLine): string => {
      if (line.state === 'unread') return t('rules.addLines.unread');
      if (line.state === 'held') return importing ? t('rules.entries.repeat') : t('rules.addLines.held');
      return line.lines.length > 1 ? t('rules.addLines.several', { count: line.lines.length }) : t(`rules.kind.${line.lines[0]!.kind}`);
    };
    const examples = importing ? t('rules.import.placeholder') : EXAMPLES[plain];
    return [
      ruleText,
      Prec.highest(fieldTheme),
      placeholder(exampleRows(examples.split('\n'), readTyped(examples, plain, new Set()).map(reading))),
      EditorView.contentAttributes.of({ 'aria-placeholder': examples }),
      Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => {
        submitRef.current();
        return true;
      } }])),
      lineMarks(value => readTyped(value, plain, held), reading),
    ];
  }, [held, importing, plain, t]);

  return (
    <CodeEditor extensions={extensions} label={importing ? t('rules.import.text') : t('rules.addLines.text')} language='plain' onChange={onChange} ref={ref} value={value} />
  );
}

import type { Extension } from '@codemirror/state';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';

import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/button';
import { Prec, RangeSetBuilder } from '@codemirror/state';
import { toast } from '@shared/components/ui/toast-manager';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Decoration, EditorView, keymap, placeholder, ViewPlugin } from '@codemirror/view';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@shared/components/ui/dialog';

import type { RuleLine } from '@/api/api-client';

import { CodeEditor } from '@/components/code-editor';
import { StripAction } from '@/components/title-strip';
import { SelectField } from '@/components/select-field';

import type { PlainKind, TypedLine } from './rule-lines';

import { ruleText } from './rule-text-language';
import { lineKey, readTyped, selectLine } from './rule-lines';

const PLAIN_KINDS: readonly PlainKind[] = ['auto', 'domain', 'domain_suffix', 'domain_keyword', 'ip_cidr', 'list'];

/** What each choice looks like typed, shown while the field is empty. */
const EXAMPLES: Record<PlainKind, string> = {
  auto: 'example.com\nDOMAIN-KEYWORD,tracker\n203.0.113.0/24\ngeosite:netflix',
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
      const tones = new Set(line.lines.map(each => tone(each.kind)));
      const mark = line.state === 'new' ? (tones.size === 1 ? `cm-reading-${[...tones][0]}` : undefined) : `cm-line-${line.state}`;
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
  '.cm-line': { position: 'relative', padding: '4px 12px 4px 108px' },
  '.cm-line:not(:last-child)': { boxShadow: 'inset 0 -1px 0 var(--border)' },
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '&.cm-focused .cm-activeLine:not(:has(.cm-placeholder))': { backgroundColor: 'var(--color-hover)' },
  '.cm-placeholder': { width: '100%', color: 'var(--color-text-faint)', fontWeight: '300' },
  '.cm-examples, .cm-example': { display: 'block' },
  '.cm-example': { position: 'relative' },
  '.cm-example + .cm-example': { marginTop: '8px' },
  '.cm-example:not(:last-child)::after': {
    content: '""', position: 'absolute', bottom: '-4px', insetInlineStart: '-108px', insetInlineEnd: '-12px',
    borderBottom: '1px solid var(--border)',
  },
  '.cm-line[data-reading]::before, .cm-example::before': {
    content: 'attr(data-reading)', position: 'absolute', width: '84px',
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--font-body)',
  },
  '.cm-line[data-reading]::before': { top: '4px', insetInlineStart: '12px' },
  '.cm-example::before': { top: '0', insetInlineStart: '-96px' },
  '.cm-line::before': { color: 'var(--color-text-secondary)' },
  '.cm-reading-string::before': { color: 'var(--color-syntax-string)' },
  '.cm-reading-number::before': { color: 'var(--color-syntax-number)' },
  '.cm-reading-property::before': { color: 'var(--color-syntax-property)' },
  '.cm-line-held, .cm-line-held span, .cm-line-held::before': { color: 'var(--color-text-faint)' },
  '.cm-line-unread, .cm-line-unread span, .cm-line-unread::before': { color: 'var(--color-danger-text)' },
});

/**
 * Adds typed or pasted lines to a set, from an action that opens a dialog:
 * one field of rows under a header whose first column picks the type a line
 * with none of its own reads as, each row read in that column as it is typed.
 * A line that does not read is selected and the dialog stays open; lines the
 * set has are skipped.
 */
export function RuleAddDialog({ current, label, listsOnly = false, onAdd }: {
  /** The lines the set holds. */
  current: readonly RuleLine[];
  /** The action's label and the dialog's title. */
  label: string;
  /** Whether only lists are added, as to the set's sources. */
  listsOnly?: boolean;
  onAdd: (lines: RuleLine[]) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [choice, setChoice] = useState<PlainKind>('auto');
  const editorRef = useRef<EditorView | null>(null);
  const plain = listsOnly ? 'list' : choice;
  const held = useMemo(() => new Set(current.map(lineKey)), [current]);
  const typed = useMemo(() => readTyped(text, plain, held, listsOnly), [held, listsOnly, plain, text]);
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
      toast.add({ title: t('rules.entries.nothingNew'), type: 'warning' });
      return;
    }
    const skipped = typed.reduce((sum, line) => sum + line.repeats, 0);
    onAdd(lines);
    toast.add({
      title: skipped > 0 ? t('rules.addLines.addedSkipped', { count: lines.length, skipped }) : t('rules.entries.added', { count: lines.length }),
      type: 'success',
    });
    setText('');
    setOpen(false);
  }

  const submitRef = useRef(submit);
  useLayoutEffect(() => {
    submitRef.current = submit;
  });
  const extensions = useMemo(() => {
    const reading = (line: TypedLine): string => {
      if (line.state === 'unread') return t('rules.addLines.unread');
      if (line.state === 'held') return t('rules.addLines.held');
      return line.lines.length > 1 ? t('rules.addLines.several', { count: line.lines.length }) : t(`rules.kind.${line.lines[0]!.kind}`);
    };
    const examples = EXAMPLES[plain];
    return [
      ruleText,
      Prec.highest(fieldTheme),
      placeholder(exampleRows(examples.split('\n'), readTyped(examples, plain, new Set(), listsOnly).map(reading))),
      EditorView.contentAttributes.of({ 'aria-placeholder': examples }),
      Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => {
        submitRef.current();
        return true;
      } }])),
      lineMarks(value => readTyped(value, plain, held, listsOnly), reading),
    ];
  }, [held, listsOnly, plain, t]);

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger render={<StripAction icon={<Plus aria-hidden='true' data-icon='inline-start' />} label={label} />} />
      <DialogContent className='gap-4 [--dialog-inset:1.25rem]' initialFocus={() => editorRef.current?.contentDOM ?? true} size='wide'>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
        </DialogHeader>
        <div className='min-w-0 overflow-hidden rounded-[var(--radius-control)] border border-input transition-colors focus-within:border-[var(--color-border-strong)]'>
          <div className='flex min-h-9 items-center gap-3 border-b border-border bg-[var(--color-surface-raised)] ps-1 pe-3 text-xs text-[var(--color-text-faint)]'>
            <div className='flex w-23 flex-none'>
              {listsOnly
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
                      onValueChange={setChoice}
                      value={choice}
                      variant='flat'
                    />
                  )}
            </div>
            <span className='truncate'>{listsOnly ? t('rules.sources.head.source') : t('rules.entries.head.value')}</span>
            <span className='ms-auto flex flex-none gap-3 tabular-nums'>
              {written > 0 ? <span>{t('rules.addLines.lines', { count: written })}</span> : null}
              {unread > 0 ? <span className='text-[var(--color-danger-text)]'>{t('rules.addLines.unreadCount', { count: unread })}</span> : null}
            </span>
          </div>
          <div className='h-64 min-w-0'>
            <CodeEditor extensions={extensions} label={t('rules.addLines.text')} language='plain' onChange={setText} ref={editorRef} value={text} />
          </div>
        </div>
        <DialogFooter className='mt-0'>
          <Button onClick={() => setOpen(false)} type='button' variant='outline'>{t('common.cancel')}</Button>
          <Button aria-keyshortcuts='Meta+Enter' onClick={submit} type='button'>
            {count > 0 ? t('rules.addLines.action', { count }) : t('rules.entries.add')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

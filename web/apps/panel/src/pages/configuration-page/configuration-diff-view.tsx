import type { ReactNode } from 'react';
import type { StateCommand } from '@codemirror/state';

import { json } from '@codemirror/lang-json';
import { useTranslation } from 'react-i18next';
import { EditorState, Text } from '@codemirror/state';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { EditorView, lineNumbers } from '@codemirror/view';
import { Chunk, goToNextChunk, goToPreviousChunk, unifiedMergeView } from '@codemirror/merge';

import { IconAction } from '@/components/icon-action';
import { editorTheme } from '@/components/code-editor';

import { ConfigurationDiffPanel } from './configuration-diff-panel';

/** Removed and added lines in the state colours, so a difference reads the same in both themes. */
const diffTheme = EditorView.theme({
  '.cm-changedLine': { backgroundColor: 'var(--color-success-soft)' },
  '.cm-changedText': { backgroundColor: 'color-mix(in srgb, var(--color-success) 24%, transparent)' },
  '.cm-deletedChunk': { backgroundColor: 'var(--color-danger-soft)', paddingLeft: '8px' },
  '.cm-deletedChunk del': { backgroundColor: 'color-mix(in srgb, var(--color-danger) 24%, transparent)', textDecoration: 'none' },
  '.cm-insertedLine': { backgroundColor: 'var(--color-success-soft)' },
});

/** The lines a chunk covers in one document, none when it is empty there. */
function chunkLines(document: Text, from: number, to: number, end: number): number {
  return from === to ? 0 : document.lineAt(end).number - document.lineAt(from).number + 1;
}

/** How many lines replacing `original` with `next` adds and removes. */
function lineCounts(original: string, next: string): { added: number; removed: number } {
  const before = Text.of(original.split('\n'));
  const after = Text.of(next.split('\n'));
  return Chunk.build(before, after).reduce((counts, chunk) => ({
    added: counts.added + chunkLines(after, chunk.fromB, chunk.toB, chunk.endB),
    removed: counts.removed + chunkLines(before, chunk.fromA, chunk.toA, chunk.endA),
  }), { added: 0, removed: 0 });
}

/**
 * What replacing `original` with `next` changes, as one read-only document:
 * the next text with the removed lines shown where they were, under a bar
 * counting the lines added and removed and moving between the changes.
 */
export function ConfigurationDiffView({ next, original, source }: {
  next: string;
  original: string;
  source: ReactNode;
}) {
  const { t } = useTranslation();
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const counts = useMemo(() => lineCounts(original, next), [next, original]);
  useLayoutEffect(() => {
    if (!hostRef.current) return;
    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: next,
        extensions: [
          EditorView.cspNonce.of(document.querySelector<HTMLMetaElement>('meta[name="sing-box-panel-style-nonce"]')?.content ?? ''),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          lineNumbers(),
          json(),
          editorTheme,
          diffTheme,
          unifiedMergeView({ mergeControls: false, original }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [next, original]);
  function move(command: StateCommand) {
    if (viewRef.current) command(viewRef.current);
  }
  return (
    <ConfigurationDiffPanel
      end={(
        <>
          <span className='sr-only'>{t('configuration.copy.changes', counts)}</span>
          <span aria-hidden='true' className='flex gap-2 font-[family-name:var(--font-data)] tabular-nums'>
            <span className='text-[var(--color-success-text)]'>{`+${counts.added}`}</span>
            <span className='text-[var(--color-danger-text)]'>{`−${counts.removed}`}</span>
          </span>
          <span className='flex'>
            <IconAction label={t('configuration.copy.previousChange')} onClick={() => move(goToPreviousChunk)} size='icon-xs'>
              <ChevronUp aria-hidden='true' />
            </IconAction>
            <IconAction label={t('configuration.copy.nextChange')} onClick={() => move(goToNextChunk)} size='icon-xs'>
              <ChevronDown aria-hidden='true' />
            </IconAction>
          </span>
        </>
      )}
      source={source}
    >
      <div className='min-h-0 flex-1 overflow-hidden' ref={hostRef} />
    </ConfigurationDiffPanel>
  );
}

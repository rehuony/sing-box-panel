import type { ReactNode, RefObject } from 'react';
import type { EditorView } from '@codemirror/view';

import { useTranslation } from 'react-i18next';
import { openSearchPanel } from '@codemirror/search';
import { foldAll, unfoldAll } from '@codemirror/language';
import { FoldVertical, Search, UnfoldVertical } from 'lucide-react';

import { IconAction } from '@/components/icon-action';

/** The middle action belongs to the file, e.g. format JSON or wrap a preview. */
export function EditorTools({ editorRef, searchLabel, disabled = false, children }: {
  editorRef: RefObject<EditorView | null>;
  searchLabel: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  function run(command: (view: EditorView) => boolean) {
    const view = editorRef.current;
    if (!view) return;
    view.focus();
    command(view);
  }

  return (
    <>
      <IconAction
        aria-keyshortcuts='Control+f Meta+f'
        disabled={disabled}
        label={searchLabel}
        onClick={() => run(openSearchPanel)}
        variant='flat'
      >
        <Search aria-hidden />
      </IconAction>
      {children}
      <IconAction disabled={disabled} label={t('configuration.advanced.fold')} onClick={() => run(foldAll)} variant='flat'>
        <FoldVertical aria-hidden />
      </IconAction>
      <IconAction disabled={disabled} label={t('configuration.advanced.unfold')} onClick={() => run(unfoldAll)} variant='flat'>
        <UnfoldVertical aria-hidden />
      </IconAction>
    </>
  );
}

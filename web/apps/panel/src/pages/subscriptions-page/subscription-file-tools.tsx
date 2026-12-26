import type { RefObject } from 'react';
import type { EditorView } from '@codemirror/view';

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { openSearchPanel } from '@codemirror/search';
import { foldAll, unfoldAll } from '@codemirror/language';
import { FoldVertical, Search, UnfoldVertical, WrapText } from 'lucide-react';

import { IconAction } from '@/components/icon-action';

export function SubscriptionFileTools({ active, disabled, editorRef, wrapping, onWrap }: {
  active: boolean;
  disabled: boolean;
  editorRef: RefObject<EditorView | null>;
  wrapping: boolean;
  onWrap: (value: boolean) => void;
}) {
  const { t } = useTranslation();

  // CodeMirror handles this while focused. Also accept it from the tabs and outline.
  useEffect(() => {
    if (!active || disabled) return;
    const find = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() !== 'f' || !editorRef.current) return;
      event.preventDefault();
      openSearchPanel(editorRef.current);
    };
    document.addEventListener('keydown', find);
    return () => document.removeEventListener('keydown', find);
  }, [active, disabled, editorRef]);

  return (
    <>
      <IconAction
        aria-keyshortcuts='Control+f Meta+f'
        disabled={disabled}
        label={t('configuration.advanced.find')}
        onClick={() => editorRef.current && openSearchPanel(editorRef.current)}
        variant='flat'
      >
        <Search aria-hidden />
      </IconAction>
      <IconAction
        aria-pressed={wrapping}
        disabled={disabled}
        label={t('subscriptions.profile.wrap')}
        onClick={() => onWrap(!wrapping)}
        variant='flat'
      >
        <WrapText aria-hidden />
      </IconAction>
      <IconAction
        disabled={disabled}
        label={t('configuration.advanced.fold')}
        onClick={() => editorRef.current && foldAll(editorRef.current)}
        variant='flat'
      >
        <FoldVertical aria-hidden />
      </IconAction>
      <IconAction
        disabled={disabled}
        label={t('configuration.advanced.unfold')}
        onClick={() => editorRef.current && unfoldAll(editorRef.current)}
        variant='flat'
      >
        <UnfoldVertical aria-hidden />
      </IconAction>
    </>
  );
}

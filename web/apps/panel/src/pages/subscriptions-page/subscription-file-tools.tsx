import type { RefObject } from 'react';
import type { EditorView } from '@codemirror/view';

import { useEffect } from 'react';
import { WrapText } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { openSearchPanel } from '@codemirror/search';

import { IconAction } from '@/components/icon-action';
import { EditorTools } from '@/components/code-editor';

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
    <EditorTools disabled={disabled} editorRef={editorRef} searchLabel={t('configuration.advanced.find')}>
      <IconAction
        aria-pressed={wrapping}
        disabled={disabled}
        label={t('subscriptions.profile.wrap')}
        onClick={() => onWrap(!wrapping)}
        variant='flat'
      >
        <WrapText aria-hidden />
      </IconAction>
    </EditorTools>
  );
}

import { Check, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Input } from '@shared/components/ui/input';
import { useId, useLayoutEffect, useRef, useState } from 'react';

import type { RuleLine } from '@/api/api-client';
import type { Entry } from '@/utils/rule-overlaps';

import { IconAction } from '@/components/icon-action';

import { replaceManualRule } from './rule-lines';

export function RuleEntryEditor({ lines, onEdit, onEditing, row }: {
  lines: RuleLine[];
  row: Entry;
  onEditing: () => void;
  onEdit: (lines: RuleLine[] | null) => void;
}) {
  const { t } = useTranslation();
  const fieldRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [value, setValue] = useState(row.value);
  const [issue, setIssue] = useState<'invalid' | 'duplicate' | null>(null);
  const composingRef = useRef(false);
  useLayoutEffect(() => {
    fieldRef.current?.focus({ preventScroll: true });
    fieldRef.current?.select();
  }, []);

  function apply() {
    if (composingRef.current) return;
    const next = replaceManualRule(lines, row, value);
    if (typeof next === 'string') {
      setIssue(next);
      return;
    }
    onEdit(next);
  }

  return (
    <div
      className='col-span-3 flex min-w-0 items-center gap-1'
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) apply();
      }}
      onKeyDown={(event) => {
        if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onEdit(null);
        }
      }}
    >
      <Input
        aria-describedby={issue ? errorId : undefined}
        aria-invalid={!!issue}
        aria-label={t('rules.entries.edit', { value: row.value })}
        autoComplete='off'
        className='h-7 min-h-0 min-w-0 flex-1 px-2 py-0 font-[family-name:var(--font-data)] md:text-compact pointer-coarse:h-10'
        enterKeyHint='done'
        onChange={(event) => {
          if (value === row.value) onEditing();
          setValue(event.target.value);
          setIssue(null);
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
        }}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          apply();
        }}
        ref={fieldRef}
        spellCheck={false}
        value={value}
      />
      {issue && (
        <span className='max-w-2/5 truncate text-xs text-[var(--color-danger-text)]' id={errorId} role='alert'>
          {t(`rules.entries.${issue}`, { kind: t(`rules.kind.${row.kind}`) })}
        </span>
      )}
      <IconAction label={t('rules.entries.apply')} onClick={apply} onMouseDown={event => event.preventDefault()} size='icon-xs'>
        <Check aria-hidden='true' />
      </IconAction>
      <IconAction label={t('common.cancel')} onClick={() => onEdit(null)} onMouseDown={event => event.preventDefault()} size='icon-xs'>
        <X aria-hidden='true' />
      </IconAction>
    </div>
  );
}

import { useState } from 'react';
import { Plus } from 'lucide-react';
import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/button';
import { Textarea } from '@shared/components/ui/textarea';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover';

import { StripAction } from '@/components/title-strip';

/**
 * Adds lines typed or pasted into a set, as entries or as lists to subscribe
 * to: an action that opens a field under it, which ⌘↩ or the add button
 * takes. A text that adds nothing keeps the field open.
 */
export function RuleAddPopover({ label, onAdd, placeholder }: {
  label: string;
  placeholder: string;
  /** Takes the text, and says whether it was added. */
  onAdd: (text: string) => boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');

  function add() {
    if (onAdd(text)) {
      setText('');
      setOpen(false);
    }
  }

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger render={<StripAction icon={<Plus aria-hidden='true' data-icon='inline-start' />} label={label} />} />
      <PopoverContent align='end' className='w-96 max-w-[calc(100vw-1rem)] gap-2.5 p-3'>
        <Textarea
          aria-label={label}
          autoFocus
          className={cn('h-37 resize-none font-[family-name:var(--font-data)] text-compact leading-5')}
          onChange={event => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              add();
            }
          }}
          placeholder={placeholder}
          spellCheck={false}
          value={text}
          wrap='off'
        />
        <div className='flex justify-end gap-2'>
          <Button onClick={() => setOpen(false)} size='sm' type='button' variant='outline'>{t('common.cancel')}</Button>
          <Button aria-keyshortcuts='Meta+Enter' onClick={add} size='sm' type='button'>{t('rules.entries.add')}</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

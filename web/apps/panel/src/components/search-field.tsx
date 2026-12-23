import type { KeyboardEvent, Ref } from 'react';

import { cn } from '@shared/lib/utils';
import { Search, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Input } from '@shared/components/ui/input';
import { Button } from '@shared/components/ui/button';

interface SearchFieldProps {
  id?: string;
  /** Names the field and shows while it is empty. */
  label: string;
  value: string;
  className?: string;
  disabled?: boolean;
  ref?: Ref<HTMLInputElement>;
  onValueChange: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
}

/**
 * The one search, in a bar, a dialog or a menu: an icon and a flat field
 * that takes the room it is given. As a text field it answers with its
 * hairline, not a wash: the hairline shows on hover and deepens to the
 * strong border while focused, over the field surface, and its icon steps
 * up to the secondary and then the text colour. A clear action shows while
 * it holds text, and Escape clears it before it closes anything around it.
 */
export function SearchField(
  { className, disabled, id, label, onKeyDown, onValueChange, ref, value }: SearchFieldProps,
) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        'flex h-(--control-height-sm) min-w-0 flex-1 cursor-text items-center gap-2 rounded-[var(--radius-control)] border border-transparent ps-2.5 pe-0.5 text-muted-foreground transition-colors',
        'not-focus-within:hover:border-border not-focus-within:hover:text-[var(--color-text-secondary)] focus-within:border-[var(--color-border-strong)] focus-within:bg-[var(--color-field)] focus-within:text-foreground',
        'has-disabled:cursor-default has-disabled:opacity-50 has-disabled:hover:border-transparent',
        className,
      )}
      onPointerDown={(event) => {
        // A press on the icon or the free space puts the caret in the field.
        if (event.target === event.currentTarget || !(event.target instanceof Element) || event.target.closest('svg')) {
          event.preventDefault();
          event.currentTarget.querySelector('input')?.focus();
        }
      }}
    >
      <Search aria-hidden='true' className='size-4 flex-none' />
      <Input
        aria-label={label}
        autoComplete='off'
        className='h-full min-h-0 border-0 bg-transparent px-0 py-0 text-ellipsis text-foreground placeholder:text-[var(--color-text-faint)] focus-visible:outline-none disabled:bg-transparent md:text-compact dark:bg-transparent [&::-webkit-search-cancel-button]:appearance-none'
        disabled={disabled}
        id={id}
        onChange={event => onValueChange(event.target.value)}
        onKeyDown={(event) => {
          // Escape that gives up an input method's composition is that alone: left to it, the browser empties the whole
          // field. Safari ends the composition before it sends the key, and marks the key with the code 229.
          if (event.key === 'Escape' && (event.nativeEvent.isComposing || event.keyCode === 229)) {
            event.preventDefault();
            return;
          }
          if (event.key === 'Escape' && value !== '') {
            event.preventDefault();
            event.stopPropagation();
            onValueChange('');
            return;
          }
          onKeyDown?.(event);
        }}
        placeholder={label}
        ref={ref}
        spellCheck={false}
        type='search'
        value={value}
      />
      {value === '' || disabled
        ? null
        : (
            <Button
              aria-label={t('common.clearSearch')}
              className='flex-none'
              onClick={({ currentTarget }) => {
                // The action goes with the text, so the keyboard goes back into the field.
                currentTarget.parentElement?.querySelector('input')?.focus();
                onValueChange('');
              }}
              size='icon-xs'
              variant='ghost'
            >
              <X aria-hidden='true' />
            </Button>
          )}
    </div>
  );
}

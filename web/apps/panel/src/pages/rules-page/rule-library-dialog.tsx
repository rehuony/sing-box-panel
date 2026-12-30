import { cn } from '@shared/lib/utils';
import { useMemo, useState } from 'react';
import { Check, SearchX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/button';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@shared/components/ui/dialog';

import { RegionState } from '@/components/region-state';
import { SearchField } from '@/components/search-field';
import { ruleSetIcon } from '@/constants/rule-set-icons';
import { HeightTransition } from '@/components/height-transition';

import type { LibrarySet } from './rule-library';

import { RULE_LIBRARY } from './rule-library';

/**
 * Adds rule sets from the library, several at once. A set whose name the
 * list already uses cannot be picked, even when its sources differ.
 */
export function RuleLibraryDialog({ onAdd, onClose, taken }: {
  /** Names the list uses, compared ignoring case. */
  taken: readonly string[];
  onAdd: (sets: { set: LibrarySet; name: string }[]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const used = useMemo(() => new Set(taken.map(name => name.toLowerCase())), [taken]);
  const nameOf = (set: LibrarySet) => t(`rules.library.${set.key}`);
  const query = search.trim().toLowerCase();
  const shown = RULE_LIBRARY.filter(set => nameOf(set).toLowerCase().includes(query)
    || set.key.includes(query) || set.lines.some(line => line.value.includes(query)));

  function toggle(key: string) {
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  function renderSet(set: LibrarySet) {
    const name = nameOf(set);
    const reserved = used.has(name.toLowerCase());
    const checked = picked.has(set.key);
    const icon = ruleSetIcon(set.icon);
    const sources = set.lines.map(line => line.value);
    return (
      <button
        aria-checked={checked}
        aria-description={sources.join(', ')}
        aria-label={reserved ? `${name} ${t('rules.libraryNameTaken')}` : name}
        className={cn(
          'grid min-h-14 min-w-0 grid-cols-[1rem_minmax(0,1fr)_auto] content-start items-center gap-x-2 gap-y-0.5 border-t px-3 py-2 text-start text-sm transition-colors outline-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary max-sm:content-center sm:odd:border-e',
          checked ? 'bg-accent' : 'enabled:hover:bg-[var(--color-hover)]',
        )}
        disabled={reserved}
        key={set.key}
        onClick={() => toggle(set.key)}
        role='checkbox'
        type='button'
      >
        <icon.Icon aria-hidden='true' className={cn('size-4', checked ? 'text-primary' : 'text-[var(--color-text-secondary)]')} />
        <span className='truncate font-medium'>{name}</span>
        {reserved
          ? <span className='text-xs'>{t('rules.libraryNameTaken')}</span>
          : (
              <span
                aria-hidden='true'
                className={cn(
                  'flex size-3.5 items-center justify-center rounded-[4px] border',
                  checked ? 'border-primary bg-primary text-primary-foreground' : 'border-[var(--color-border-strong)]',
                )}
              >
                {checked && <Check className='size-3' strokeWidth={3} />}
              </span>
            )}
        <span className='col-span-2 col-start-2 flex flex-wrap gap-x-2 font-[family-name:var(--font-data)] text-2xs text-muted-foreground'>
          {sources.map(source => <span className='wrap-anywhere' key={source}>{source}</span>)}
        </span>
      </button>
    );
  }

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      {/* Keep search in place as the matching rows change the height below it. */}
      <DialogContent className='top-[max(1rem,calc(50dvh-25rem))] flex translate-y-0 flex-col sm:max-w-[min(52rem,calc(100%-2rem))]' size='wide'>
        <DialogHeader>
          <DialogTitle>{t('rules.libraryTitle')}</DialogTitle>
          <DialogDescription>{t('rules.libraryDescription')}</DialogDescription>
        </DialogHeader>
        <div className='flex min-h-0 flex-col overflow-hidden rounded-md border'>
          <div className='flex flex-none items-center gap-3 bg-[var(--color-surface-raised)] p-2 pe-3'>
            <SearchField label={t('rules.librarySearch')} onValueChange={setSearch} value={search} />
            <span className='flex-none text-xs text-muted-foreground tabular-nums max-[520px]:hidden'>
              {t('rules.libraryCount', { count: shown.length })}
            </span>
          </div>
          <ScrollArea className='max-h-[38rem]'>
            <HeightTransition>
              {shown.length === 0
                ? <RegionState className='border-t' icon={SearchX} title={t('rules.noMatch')} />
                : (
                    <div className={cn('grid auto-rows-fr sm:grid-cols-2', shown.length % 2 === 1 && 'sm:after:border-t sm:after:border-border')}>
                      {shown.map(renderSet)}
                    </div>
                  )}
            </HeightTransition>
          </ScrollArea>
        </div>
        <DialogFooter className='flex-nowrap'>
          <Button onClick={onClose} type='button' variant='outline'>{t('common.cancel')}</Button>
          <Button
            onClick={() => onAdd(RULE_LIBRARY
              .filter(set => picked.has(set.key))
              .map(set => ({ set, name: nameOf(set) })))}
            type='button'
          >
            {picked.size > 0 ? t('rules.addCount', { count: picked.size }) : t('rules.addSetsAction')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import { cn } from '@shared/lib/utils';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Plus, Search } from 'lucide-react';
import { Button } from '@shared/components/ui/button';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@shared/components/ui/input-group';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@shared/components/ui/dialog';

import { ruleSetIcon } from '@/constants/rule-set-icons';

import type { LibrarySet } from './rule-library';

import { RULE_LIBRARY } from './rule-library';

/**
 * Adds rule sets from the library, several at once, or one blank set. A set
 * whose name the list already uses shows as added and cannot be picked.
 */
export function RuleLibraryDialog({ onAdd, onBlank, onClose, taken }: {
  /** Names the list uses, compared ignoring case. */
  taken: readonly string[];
  onAdd: (sets: { set: LibrarySet; name: string }[]) => void;
  onBlank: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const used = useMemo(() => new Set(taken.map(name => name.toLowerCase())), [taken]);
  const nameOf = (set: LibrarySet) => t(`rules.library.${set.key}`);
  const query = search.trim().toLowerCase();
  const shown = RULE_LIBRARY.filter(set => nameOf(set).toLowerCase().includes(query) || set.key.includes(query));

  function toggle(key: string) {
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent size='wide'>
        <DialogHeader>
          <DialogTitle>{t('rules.addSets')}</DialogTitle>
        </DialogHeader>
        <InputGroup>
          <InputGroupAddon><Search aria-hidden='true' /></InputGroupAddon>
          <InputGroupInput aria-label={t('rules.librarySearch')} autoComplete='off' onChange={event => setSearch(event.target.value)} spellCheck={false} value={search} />
        </InputGroup>
        <ScrollArea className='h-80 max-sm:h-[50dvh]'>
          {shown.length === 0
            ? <p className='flex h-80 items-center justify-center text-sm text-muted-foreground max-sm:h-[50dvh]'>{t('rules.noMatch')}</p>
            : (
                <div className='grid grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-1.5'>
                  {shown.map((set) => {
                    const name = nameOf(set);
                    const added = used.has(name.toLowerCase());
                    const checked = added || picked.has(set.key);
                    const icon = ruleSetIcon(set.icon);
                    return (
                      <button
                        aria-checked={checked}
                        aria-disabled={added || undefined}
                        className={cn(
                          'flex h-10 min-w-0 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border px-3 text-start text-sm outline-none select-none hover:bg-[var(--color-hover)] focus-visible:border-primary',
                          checked && !added && 'bg-accent',
                          added && 'cursor-default text-[var(--color-text-secondary)] hover:bg-transparent',
                        )}
                        key={set.key}
                        onClick={() => !added && toggle(set.key)}
                        role='checkbox'
                        type='button'
                      >
                        <icon.Icon aria-hidden='true' className='size-4 flex-none text-[var(--color-text-secondary)]' />
                        <span className='min-w-0 flex-1 truncate font-medium'>{name}</span>
                        {added
                          ? <span className='flex-none text-xs'>{t('rules.added')}</span>
                          : checked ? <Check aria-hidden='true' className='size-4 flex-none text-primary' /> : null}
                      </button>
                    );
                  })}
                </div>
              )}
        </ScrollArea>
        <DialogFooter className='flex-nowrap'>
          <Button className='me-auto' onClick={onBlank} type='button' variant='ghost'>
            <Plus aria-hidden='true' data-icon='inline-start' />
            {t('rules.blankSet')}
          </Button>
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

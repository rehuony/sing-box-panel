import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { useMemo, useRef, useState } from 'react';
import { Button } from '@shared/components/ui/button';
import { ArrowUpRight, Check, SearchX } from 'lucide-react';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@shared/components/ui/dialog';

import type { RulesSave } from '@/api/api-client';

import { RegionState } from '@/components/region-state';
import { SearchField } from '@/components/search-field';
import { ruleSetIcon } from '@/constants/rule-set-icons';

import type { LibrarySet } from './rule-library';

import { RULE_LIBRARY } from './rule-library';

/**
 * Adds rule sets from the library, several at once. A set whose name the
 * list already uses cannot be picked, even when its sources differ.
 */
export function RuleLibraryDialog({ busy, onAdd, onClose, taken }: {
  busy: boolean;
  /** Names the list uses, compared ignoring case. */
  taken: readonly string[];
  onAdd: (sets: RulesSave['sets']) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const searchRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const used = useMemo(() => new Set(taken.map(name => name.toLowerCase())), [taken]);
  const nameOf = (set: LibrarySet) => t(`rules.library.${set.key}`);
  // A reload after a version conflict can reserve a name while the dialog is open.
  const selected = RULE_LIBRARY.filter(set => picked.has(set.key) && !used.has(nameOf(set).toLowerCase()));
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
    const checked = !reserved && picked.has(set.key);
    const icon = ruleSetIcon(set.icon);
    const sources = set.lines.map(line => line.value);
    return (
      <button
        aria-checked={checked}
        aria-description={sources.join(', ')}
        aria-label={reserved ? `${name} ${t('rules.libraryNameTaken')}` : name}
        className={cn(
          'grid min-h-16.5 min-w-0 grid-cols-[1rem_minmax(0,1fr)_auto] content-start items-center gap-x-2 gap-y-0.5 px-2 py-1.5 text-start text-sm ring-1 ring-border transition-colors outline-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary max-sm:content-center max-sm:px-3',
          checked ? 'bg-accent' : 'enabled:hover:bg-[var(--color-hover)]',
        )}
        disabled={reserved || busy}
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
        <span className='col-span-full flex flex-wrap gap-x-1 font-[family-name:var(--font-data)] text-2xs text-muted-foreground max-sm:col-start-2'>
          {sources.map(source => <span className='wrap-anywhere' key={source}>{source}</span>)}
        </span>
      </button>
    );
  }

  return (
    <Dialog open onOpenChange={open => !open && !busy && onClose()}>
      <DialogContent
        className='flex w-[calc(100%-2rem)] flex-col'
        initialFocus={type => type === 'touch' ? true : searchRef.current}
        showCloseButton={!busy}
        size='workspace'
      >
        <DialogHeader>
          <div className='flex flex-wrap items-center gap-x-3 gap-y-1 pe-9'>
            <DialogTitle className='pr-0'>{t('rules.libraryTitle')}</DialogTitle>
            <a
              className='inline-flex h-6 items-center gap-0.5 rounded-sm text-xs text-primary underline-offset-2 hover:underline focus-visible:underline'
              href='https://github.com/MetaCubeX/meta-rules-dat#数据内容说明'
              rel='noopener noreferrer'
              target='_blank'
            >
              {t('rules.libraryDocs')}
              <ArrowUpRight aria-hidden className='size-3.5' />
            </a>
          </div>
          <DialogDescription>{t('rules.libraryDescription')}</DialogDescription>
        </DialogHeader>
        <div className='flex min-h-0 flex-col overflow-hidden rounded-md border'>
          <div className='flex flex-none items-center gap-3 bg-[var(--color-surface-raised)] p-2 pe-3'>
            <SearchField label={t('rules.librarySearch')} onValueChange={setSearch} ref={searchRef} value={search} />
            <span className='flex-none text-xs text-muted-foreground tabular-nums max-[520px]:hidden'>
              {t('rules.libraryCount', { count: shown.length })}
            </span>
          </div>
          <ScrollArea className='h-[21.5rem] border-t' contentClassName='flex flex-col'>
            {shown.length === 0
              ? <RegionState icon={SearchX} title={t('rules.noMatch')} />
              : (
                  <div className='grid shrink-0 auto-rows-fr gap-px sm:grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]'>
                    {shown.map(renderSet)}
                  </div>
                )}
          </ScrollArea>
        </div>
        <DialogFooter className='flex-nowrap'>
          <Button disabled={busy} onClick={onClose} type='button' variant='outline'>{t('common.cancel')}</Button>
          <Button
            aria-busy={busy || undefined}
            disabled={busy || !selected.length}
            onClick={() => onAdd(selected.map(set => ({ name: nameOf(set), icon: set.icon, lines: set.lines })))}
            type='button'
          >
            {selected.length > 0 ? t('rules.addCount', { count: selected.length }) : t('rules.addSetsAction')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

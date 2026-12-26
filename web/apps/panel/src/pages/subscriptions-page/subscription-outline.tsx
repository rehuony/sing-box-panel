import { cn } from '@shared/lib/utils';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@shared/components/ui/button';
import { ScrollArea } from '@shared/components/ui/scroll-area';

import type { SubscriptionClient } from '@/api/api-client';

import type { DocumentSection } from './subscription-document';

const formats = { 'sing-box': 'JSON', 'mihomo': 'YAML', 'loon': 'Loon' };

export function SubscriptionOutline({ client, sections, current, onJump }: {
  client: SubscriptionClient;
  sections: DocumentSection[];
  current: DocumentSection;
  onJump: (section: DocumentSection) => void;
}) {
  const { t } = useTranslation();
  const selectedRef = useRef<HTMLButtonElement>(null);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const hidden = current.parent && collapsed.includes(current.parent);
  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [current, hidden]);

  return (
    <ScrollArea className='w-56 flex-none border-e max-sm:w-full max-sm:flex-auto max-sm:border-0'>
      <nav aria-label={t('subscriptions.profile.outline')} className='p-2'>
        <div className='flex h-8 items-center justify-between px-2.5 text-xs font-medium text-muted-foreground'>
          {t('subscriptions.profile.outline')}
          <span className='font-[family-name:var(--font-data)]'>{formats[client]}</span>
        </div>
        {sections.map((section, index) => {
          const { name, parent } = section;
          if (parent && collapsed.includes(parent)) return null;
          const branch = sections[index + 1]?.parent === name;
          const open = !collapsed.includes(name);
          const selected = hidden ? !parent && name === current.parent : section === current;
          return (
            <div
              className={cn(
                'flex items-center rounded-[var(--radius-control)]',
                selected ? 'bg-accent' : 'hover:bg-[var(--color-hover)]',
              )}
              key={section.line}
            >
              {branch && (
                <Button
                  aria-expanded={open}
                  aria-label={t(open ? 'subscriptions.profile.collapse' : 'subscriptions.profile.expand', { name })}
                  className='h-auto w-6 self-stretch text-muted-foreground hover:bg-transparent aria-expanded:bg-transparent'
                  onClick={() => setCollapsed(open ? [...collapsed, name] : collapsed.filter(key => key !== name))}
                  size='icon-xs'
                  type='button'
                  variant='flat'
                >
                  <ChevronRight aria-hidden className={cn('size-3.5', open && 'rotate-90')} />
                </Button>
              )}
              <Button
                aria-current={selected ? 'location' : undefined}
                aria-label={parent ? `${parent}.${name}` : undefined}
                className={cn(
                  'min-w-0 flex-1 justify-between gap-2 rounded-[var(--radius-control)] ps-6 pe-2.5 font-[family-name:var(--font-data)] text-[var(--color-text-secondary)] hover:bg-transparent aria-[current=location]:text-foreground',
                  branch && 'ps-0', parent && 'ps-3 font-normal text-muted-foreground',
                )}
                onClick={() => onJump(section)}
                ref={selected ? selectedRef : undefined}
                size='sm'
                type='button'
                variant='flat'
              >
                {parent && <span aria-hidden className='h-[calc(100%+2px)] w-5 shrink-0 border-s' />}
                <span className='me-auto truncate'>{name || t('subscriptions.profile.general')}</span>
                <span aria-hidden className='text-xs text-[var(--color-text-faint)]'>{section.line}</span>
              </Button>
            </div>
          );
        })}
      </nav>
    </ScrollArea>
  );
}

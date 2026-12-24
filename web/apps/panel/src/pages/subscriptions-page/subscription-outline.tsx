import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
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
  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  return (
    <ScrollArea className='w-56 flex-none border-e border-[var(--color-border-strong)] max-sm:w-full max-sm:flex-auto max-sm:border-0'>
      <nav aria-label={t('subscriptions.profile.outline')} className='p-2'>
        <div className='flex h-8 items-center justify-between px-2.5 text-xs font-medium text-muted-foreground'>
          {t('subscriptions.profile.outline')}
          <span className='font-[family-name:var(--font-data)]'>{formats[client]}</span>
        </div>
        {sections.map(section => (
          <Button
            aria-current={section === current ? 'location' : undefined}
            aria-label={section.parent ? `${section.parent}.${section.name}` : undefined}
            className='w-full justify-between rounded-[var(--radius-control)] px-2.5 font-[family-name:var(--font-data)] font-normal text-[var(--color-text-secondary)] aria-[current=location]:bg-accent aria-[current=location]:text-foreground'
            key={section.line}
            onClick={() => onJump(section)}
            ref={section === current ? selectedRef : undefined}
            size='sm'
            variant='ghost'
          >
            {section.parent && <span aria-hidden='true' className='ms-1 h-[calc(100%+2px)] w-3 shrink-0 border-s' />}
            <span className='me-auto truncate'>{section.name || t('subscriptions.profile.general')}</span>
            <span aria-hidden='true' className='text-xs text-muted-foreground'>{section.line}</span>
          </Button>
        ))}
      </nav>
    </ScrollArea>
  );
}

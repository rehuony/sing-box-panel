import { useState } from 'react';
import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@shared/components/ui/tabs';

import { useHashTab } from '@/hooks/use-hash-tab';
import { StripDivider, TitleStrip } from '@/components/title-strip';
import { WorkspaceToolbarActions } from '@/components/workspace-toolbar';

import { useSubscriptionTokens } from './use-subscription-tokens';
import { SubscriptionTokenPanel } from './subscription-token-panel';
import { SubscriptionProfilePanel } from './subscription-profile-panel';

const AREAS = ['keys', 'profile'] as const;

/**
 * The subscriptions window: the keys that may download the subscription,
 * and the one configuration every key downloads, rendered for each client
 * from the nodes and the rules.
 */
export function SubscriptionsPage() {
  const { t } = useTranslation();
  const [area, selectArea] = useHashTab('subscription-', AREAS, 'keys');
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null);
  const tokens = useSubscriptionTokens(area === 'keys');

  // Size containment keeps the areas' content out of the workspace's height, so
  // the window fills it exactly and each area scrolls in its own region.
  return (
    <div className='@container flex w-full min-h-0 min-w-0 flex-1 flex-col [contain:size] *:min-w-0'>
      <h1 className='sr-only'>{t('subscriptions.title')}</h1>
      <Tabs className='min-h-0 flex-1 gap-[var(--workspace-content-gap)]' onValueChange={selectArea} value={area}>
        <TitleStrip>
          <TabsList aria-label={t('subscriptions.tabs.label')} className='max-w-full flex-none justify-start overflow-x-auto [scrollbar-width:none] *:data-[slot=tabs-trigger]:flex-none' variant='pill'>
            {AREAS.map(value => <TabsTrigger key={value} value={value}>{t(`subscriptions.tabs.${value}`)}</TabsTrigger>)}
          </TabsList>
          <StripDivider className='max-sm:hidden' />
          <WorkspaceToolbarActions className={area === 'keys' ? 'max-sm:contents' : undefined} ref={setToolbarTarget} />
        </TitleStrip>
        {/* The keys share one card; the configuration lays out its own form and preview. */}
        <div className={cn('flex min-h-0 flex-1 flex-col', area === 'keys' && 'overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-surface-translucent)]')}>
          <TabsContent className='min-h-0 flex-1 overflow-auto' value='keys'><SubscriptionTokenPanel list={tokens} active={area === 'keys'} toolbarTarget={toolbarTarget} /></TabsContent>
          <TabsContent className='min-h-0 flex-1' value='profile'><SubscriptionProfilePanel active={area === 'profile'} toolbarTarget={toolbarTarget} /></TabsContent>
        </div>
      </Tabs>
    </div>
  );
}

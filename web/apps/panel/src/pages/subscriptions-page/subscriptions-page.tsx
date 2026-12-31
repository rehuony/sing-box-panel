import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@shared/components/ui/tabs';

import type { SubscriptionClient } from '@/api/api-client';

import { useHashTab } from '@/hooks/use-hash-tab';
import { useApiClient } from '@/api/api-client-context';
import { usePageVisible } from '@/hooks/use-page-visible';
import { StripDivider, TitleStrip } from '@/components/title-strip';
import { WorkspaceToolbarActions } from '@/components/workspace-toolbar';
import { SubscriptionContentState } from '@/components/subscription-content-state';

import { useSubscriptionTokens } from './use-subscription-tokens';
import { SubscriptionTokenPanel } from './subscription-token-panel';

const SubscriptionProfilePanel = lazy(() => import('./subscription-profile-panel')
  .then(module => ({ default: module.SubscriptionProfilePanel })));

const AREAS = ['keys', 'profile'] as const;

/** Request the selected file while the editor loads, only on the configuration tab. */
function SubscriptionPreview({ active, toolbarTarget }: { active: boolean; toolbarTarget: HTMLElement | null }) {
  const client = useApiClient();
  const visible = usePageVisible();
  const [previewClient, setPreviewClient] = useState<SubscriptionClient>('sing-box');
  const preview = useQuery({
    queryKey: ['preview', previewClient],
    queryFn: ({ signal }) => client.previewSubscription(previewClient, signal),
    enabled: active && visible,
    staleTime: 5_000,
  });
  return (
    <Suspense fallback={<SubscriptionContentState loading />}>
      <SubscriptionProfilePanel
        active={active}
        onClientChange={setPreviewClient}
        preview={preview}
        previewClient={previewClient}
        toolbarTarget={toolbarTarget}
      />
    </Suspense>
  );
}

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
          {area === 'keys' && <StripDivider className='max-sm:hidden' />}
          <WorkspaceToolbarActions className='min-w-0' ref={setToolbarTarget} />
        </TitleStrip>
        <div className='flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-surface-translucent)]'>
          <TabsContent className='min-h-0 flex-1 overflow-auto' value='keys'><SubscriptionTokenPanel list={tokens} active={area === 'keys'} toolbarTarget={toolbarTarget} /></TabsContent>
          <TabsContent className='min-h-0 flex-1' value='profile'>
            <SubscriptionPreview active={area === 'profile'} toolbarTarget={toolbarTarget} />
          </TabsContent>
        </div>
      </Tabs>
    </div>
  );
}

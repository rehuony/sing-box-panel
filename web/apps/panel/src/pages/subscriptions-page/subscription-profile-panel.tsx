import { cn } from '@shared/lib/utils';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@shared/components/ui/input';
import { Button } from '@shared/components/ui/button';
import { Switch } from '@shared/components/ui/switch';
import { toast } from '@shared/components/ui/toast-manager';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { Copy, Save, TriangleAlert, Undo2 } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@shared/components/ui/popover';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@shared/components/ui/select';

import type { IssueItem } from '@/components/issue-list';
import type { SubscriptionClient, SubscriptionPreviewDiagnostic, SubscriptionProfile, SubscriptionProfileSave } from '@/api/api-client';

import { queries } from '@/api/queries';
import { IssueList } from '@/components/issue-list';
import { IconAction } from '@/components/icon-action';
import { useApiClient } from '@/api/api-client-context';
import { RegionError } from '@/components/region-state';
import { remindRestart } from '@/components/status-line';
import { usePageVisible } from '@/hooks/use-page-visible';
import { ToolbarActions } from '@/components/workspace-toolbar';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { StripAction, StripDivider } from '@/components/title-strip';
import { ApiRequestError, subscriptionClients } from '@/api/api-client';
import { SettingsCard, SettingsField } from '@/components/settings-field';
import { describeRequestError, toastFailure } from '@/components/error-notice';
import { SubscriptionContentState } from '@/components/subscription-content-state';

import { PoolDiagnostics } from './pool-diagnostics';

type Field = keyof SubscriptionProfileSave;
const FIELDS: readonly Field[] = ['name', 'entries', 'entry_selection', 'update_hours', 'direct_dns', 'lan_direct', 'block_stun'];
const HOURS = [6, 12, 24, 72] as const;
const DNS = ['alidns', 'dnspod', 'system'] as const;
const dataFace = 'font-[family-name:var(--font-data)]';

function writable({ updated_at: _version, ...fields }: SubscriptionProfile): SubscriptionProfileSave {
  return fields;
}

function same(field: Field, a: SubscriptionProfileSave, b: SubscriptionProfileSave): boolean {
  return field === 'entries' ? a.entries.join('\n') === b.entries.join('\n') : a[field] === b[field];
}

/** The nodes a client cannot take, grouped by why, each named with the field that stops it. */
function PreviewIssues({ diagnostics }: { diagnostics: SubscriptionPreviewDiagnostic[] }) {
  const { i18n, t } = useTranslation();
  const byReason = new Map<string, IssueItem[]>();
  diagnostics.forEach((item, index) => {
    const reason = item.reason ?? item.code;
    byReason.set(reason, [...byReason.get(reason) ?? [], {
      key: `${index}`,
      name: item.node_name ?? item.origin_node_name ?? t('subscriptions.pool.diagnostics.unknownNode'),
      detail: item.field_path,
    }]);
  });
  const groups = [...byReason].map(([reason, items]) => ({
    key: reason,
    title: i18n.exists(`subscriptions.issues.${reason}`) ? t(`subscriptions.issues.${reason}`) : t('subscriptions.issues.unknown', { code: reason }),
    items,
  }));
  const label = t('subscriptions.profile.left', { count: diagnostics.length });
  return (
    <Popover>
      <PopoverTrigger render={<Button aria-label={label} className='flex-none' size='sm' variant='flat' />}>
        <TriangleAlert aria-hidden='true' className='text-[var(--color-warning)]' data-icon='inline-start' />
        <span className={cn(dataFace, 'tabular-nums')}>{diagnostics.length}</span>
      </PopoverTrigger>
      <PopoverContent align='end' className='max-h-[min(22.5rem,var(--available-height))] w-[min(22.5rem,calc(100vw-2rem),var(--available-width))] gap-0 overflow-hidden p-0'>
        <PopoverTitle className='sr-only'>{label}</PopoverTitle>
        <ScrollArea><IssueList groups={groups} /></ScrollArea>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The one subscription configuration every key downloads, beside what a
 * key downloads for each client. The form saves as a whole from the strip;
 * the preview shows the saved configuration, the nodes the client cannot
 * take, and copies the configuration. The fleet nodes that publish nothing
 * show as a warning in the strip, since the entries come from them.
 */
export function SubscriptionProfilePanel({ active = true, toolbarTarget }: {
  active?: boolean;
  toolbarTarget?: HTMLElement | null;
}) {
  const { t } = useTranslation();
  const client = useApiClient();
  const cache = useQueryClient();
  const visible = usePageVisible();
  const enabled = active && visible;
  const profile = useQuery({ ...queries.profile(client), enabled });
  const pool = useQuery({ ...queries.nodes(client), enabled });
  const [draft, setDraft] = useState<SubscriptionProfileSave | null>(null);
  const [previewClient, setPreviewClient] = useState<SubscriptionClient>('sing-box');
  const preview = useQuery({
    queryKey: ['preview', previewClient],
    queryFn: ({ signal }) => client.previewSubscription(previewClient, signal),
    enabled,
    staleTime: 5_000,
  });
  const saved = useMemo(() => profile.data ? writable(profile.data) : null, [profile.data]);
  const value = draft ?? saved;
  const changed = new Set(value && saved ? FIELDS.filter(field => !same(field, value, saved)) : []);
  const entryNodes = useMemo(() => (pool.data?.items ?? []).filter(node => node.origin.kind === 'inbound'), [pool.data]);
  const entryNames = new Map(entryNodes.map(node => [node.id, node.display_name]));

  const save = useMutation({
    mutationFn: (next: SubscriptionProfileSave) => client.saveSubscriptionProfile(next, profile.data!.updated_at),
    onSuccess: (result) => {
      cache.setQueryData(['profile'], result);
      setDraft(null);
      toast.add({ title: t('subscriptions.profile.saved'), type: 'success' });
      // The entries decide which nodes the network links.
      void remindRestart({ cache, client, t });
    },
    onError: (error) => {
      if (error instanceof ApiRequestError && error.status === 412) {
        toast.add({ title: t('subscriptions.profile.stale'), type: 'warning' });
        void profile.refetch();
        return;
      }
      toastFailure(t('subscriptions.profile.saveFailed'), error);
    },
  });
  const discard = () => setDraft(null);
  useUnsavedChanges(changed.size > 0, discard, save.isPending);

  function update<K extends Field>(field: K, next: SubscriptionProfileSave[K]) {
    if (!value || !saved) return;
    const result = { ...value, [field]: next };
    setDraft(FIELDS.every(each => same(each, result, saved)) ? null : result);
  }

  function submit() {
    if (!value || changed.size === 0 || save.isPending) return;
    if (!value.name.trim()) {
      document.getElementById('profile-name')?.focus();
      toast.add({ title: t('subscriptions.profile.nameMissing'), type: 'error' });
      return;
    }
    save.mutate({ ...value, name: value.name.trim() });
  }

  async function copyPreview() {
    if (!preview.data) return;
    try {
      await navigator.clipboard.writeText(preview.data.content);
      toast.add({ title: t('subscriptions.profile.copied'), type: 'success' });
    } catch (reason) {
      toast.add({ title: t('subscriptions.profile.copyFailed'), description: describeRequestError(reason), type: 'error' });
    }
  }

  const diagnostics = pool.data?.diagnostics ?? [];
  const field = (id: string, name: Field) => ({ id, changed: changed.has(name) });

  let form;
  if (!value) {
    form = profile.isPending
      ? <SubscriptionContentState loading />
      : <RegionError className='flex-1' error={profile.error} reload={() => void profile.refetch()} title={t('subscriptions.profile.loadFailed')} />;
  } else {
    form = (
      <>
        <SettingsField {...field('profile-name', 'name')} help={t('subscriptions.profile.nameHelp')} label={t('subscriptions.profile.name')}>
          <Input autoComplete='off' id='profile-name' maxLength={128} onChange={event => update('name', event.target.value)} spellCheck={false} value={value.name} />
        </SettingsField>
        <SettingsField {...field('profile-entries', 'entries')} help={t('subscriptions.profile.entriesHelp')} label={t('subscriptions.profile.entries')}>
          <Select<string, true> multiple onValueChange={next => update('entries', next)} value={value.entries}>
            <SelectTrigger className='w-full min-w-0 justify-between' id='profile-entries'>
              <span className={cn('min-w-0 truncate', value.entries.length > 0 && dataFace)}>
                {value.entries.length > 0
                  ? value.entries.map(id => entryNames.get(id) ?? id).join(t('subscriptions.profile.entrySeparator'))
                  : t('subscriptions.profile.allEntries')}
              </span>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {entryNodes.length === 0
                  ? <p className='px-2.5 py-2 text-sm text-muted-foreground'>{t('subscriptions.profile.noEntries')}</p>
                  : entryNodes.map(node => (
                      <SelectItem key={node.id} value={node.id}>
                        <span className={cn('min-w-0 flex-1 truncate', dataFace)}>{node.display_name}</span>
                        <span className={cn('flex-none text-xs text-[var(--color-text-faint)]', dataFace)}>{node.protocol}</span>
                      </SelectItem>
                    ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingsField>
        <SettingsField {...field('profile-selection', 'entry_selection')} label={t('subscriptions.profile.selection')}>
          <Select<SubscriptionProfileSave['entry_selection']>
            items={(['auto', 'manual'] as const).map(each => ({ value: each, label: t(`subscriptions.profile.selectionChoice.${each}`) }))}
            onValueChange={next => next && update('entry_selection', next)}
            value={value.entry_selection}
          >
            <SelectTrigger id='profile-selection'><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {(['auto', 'manual'] as const).map(each => <SelectItem key={each} value={each}>{t(`subscriptions.profile.selectionChoice.${each}`)}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingsField>
        <SettingsField {...field('profile-hours', 'update_hours')} label={t('subscriptions.profile.interval')}>
          <Select<SubscriptionProfileSave['update_hours']>
            items={HOURS.map(each => ({ value: each, label: t('subscriptions.profile.hours', { count: each }) }))}
            onValueChange={next => next && update('update_hours', next)}
            value={value.update_hours}
          >
            <SelectTrigger id='profile-hours'><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {HOURS.map(each => <SelectItem key={each} value={each}>{t('subscriptions.profile.hours', { count: each })}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingsField>
        <SettingsField {...field('profile-dns', 'direct_dns')} help={t('subscriptions.profile.dnsHelp')} label={t('subscriptions.profile.dns')}>
          <Select<SubscriptionProfileSave['direct_dns']>
            items={DNS.map(each => ({ value: each, label: t(`subscriptions.profile.dnsChoice.${each}`) }))}
            onValueChange={next => next && update('direct_dns', next)}
            value={value.direct_dns}
          >
            <SelectTrigger id='profile-dns'><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {DNS.map(each => <SelectItem key={each} value={each}>{t(`subscriptions.profile.dnsChoice.${each}`)}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingsField>
        <SettingsField {...field('profile-lan', 'lan_direct')} help={t('subscriptions.profile.lanHelp')} label={t('subscriptions.profile.lan')}>
          <Switch checked={value.lan_direct} id='profile-lan' onCheckedChange={checked => update('lan_direct', checked)} />
        </SettingsField>
        <SettingsField {...field('profile-stun', 'block_stun')} help={t('subscriptions.profile.stunHelp')} label={t('subscriptions.profile.stun')}>
          <Switch checked={value.block_stun} id='profile-stun' onCheckedChange={checked => update('block_stun', checked)} />
        </SettingsField>
      </>
    );
  }

  let previewBody;
  if (preview.data) {
    previewBody = (
      <ScrollArea className='min-h-0 flex-1'>
        <pre className={cn('px-4 py-3 text-compact leading-5 whitespace-pre', dataFace)} tabIndex={0}>{preview.data.content}</pre>
      </ScrollArea>
    );
  } else if (preview.isPending) {
    previewBody = <SubscriptionContentState loading />;
  } else {
    previewBody = <RegionError className='flex-1' error={preview.error} reload={() => void preview.refetch()} title={t('subscriptions.profile.previewFailed')} />;
  }

  return (
    <div className='flex h-full min-h-0 min-w-0 flex-col'>
      <ToolbarActions active={active} target={toolbarTarget}>
        <div className='flex w-full min-w-0 flex-1 items-center justify-end gap-2'>
          {diagnostics.length > 0
            ? (
                <>
                  <PoolDiagnostics diagnostics={diagnostics} publications={pool.data?.node_publications ?? []} />
                  <StripDivider />
                </>
              )
            : null}
          <span className='me-auto' />
          <span className='text-compact whitespace-nowrap text-[var(--color-text-faint)] tabular-nums max-sm:hidden' role='status'>
            {changed.size > 0 ? t('subscriptions.profile.unsaved', { count: changed.size }) : null}
          </span>
          {changed.size > 0
            ? <StripAction disabled={save.isPending} icon={<Undo2 aria-hidden='true' data-icon='inline-start' />} label={t('subscriptions.profile.discard')} onClick={discard} />
            : null}
          <StripAction
            disabled={save.isPending || changed.size === 0}
            icon={<Save aria-hidden='true' data-icon='inline-start' />}
            label={t(save.isPending ? 'subscriptions.profile.saving' : 'subscriptions.profile.save')}
            onClick={submit}
          />
        </div>
      </ToolbarActions>
      {/* Wide: side by side, each scrolling in place. Narrow: one scrolling column, the preview at a fixed height. */}
      <ScrollArea className='min-h-0 flex-1' contentClassName='lg:h-full'>
        <div className='grid gap-3 lg:h-full lg:grid-cols-[minmax(0,36rem)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]'>
          <ScrollArea className='lg:min-h-0'>
            <SettingsCard title={t('subscriptions.profile.title')}>{form}</SettingsCard>
          </ScrollArea>
          <section
            aria-label={t('subscriptions.profile.preview')}
            className='flex h-[28rem] min-h-0 min-w-0 flex-col overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-surface-translucent)] lg:h-auto'
          >
            <div className='flex h-11 flex-none items-center gap-2 border-b ps-4 pe-2'>
              <h2 className='min-w-0 flex-1 truncate text-sm font-medium'>{t('subscriptions.profile.preview')}</h2>
              {changed.size > 0 ? <span className='text-xs whitespace-nowrap text-[var(--color-text-faint)] max-sm:hidden'>{t('subscriptions.profile.previewSaved')}</span> : null}
              {preview.data && preview.data.diagnostics.length > 0
                ? <PreviewIssues diagnostics={preview.data.diagnostics} />
                : null}
              <Tabs onValueChange={next => setPreviewClient(next as SubscriptionClient)} value={previewClient}>
                <TabsList aria-label={t('subscriptions.profile.client')} className='flex-none' variant='pill'>
                  {subscriptionClients.map(each => (
                    <TabsTrigger key={each} value={each}>{each}</TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              <IconAction label={t('subscriptions.profile.copy')} onClick={() => void copyPreview()}>
                <Copy aria-hidden='true' />
              </IconAction>
            </div>
            {previewBody}
          </section>
        </div>
      </ScrollArea>
    </div>
  );
}

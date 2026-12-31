import type { ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/button';
import { Switch } from '@shared/components/ui/switch';
import { formatDateTime } from '@shared/lib/format-time';
import { toast } from '@shared/components/ui/toast-manager';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Field, FieldLabel } from '@shared/components/ui/field';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, CircleAlert, RefreshCw, TriangleAlert } from 'lucide-react';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@shared/components/ui/popover';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@shared/components/ui/alert-dialog';

import type { FleetNode, HostNetworkPlan, HostNetworkPreview } from '@/api/api-client';

import { queries } from '@/api/queries';
import { IconAction } from '@/components/icon-action';
import { useApiClient } from '@/api/api-client-context';
import { FormActions } from '@/components/form-actions';
import { InfoTooltip } from '@/components/info-tooltip';
import { RegionError } from '@/components/region-state';
import { LoadingState } from '@/components/loading-state';
import { SettingsCard } from '@/components/settings-field';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { describeRequestError } from '@/components/error-notice';
import { useHeldQueryError } from '@/hooks/use-held-query-error';

import { kernelChanges } from './kernel-policy';

const KernelParameters = lazy(() => import('./kernel-parameters').then(module => ({ default: module.KernelParameters })));

/** The heading holds the most urgent message. Long and concurrent notices stay readable on demand. */
function NetworkNotices({ messages, failed }: { messages: string[]; failed: boolean }) {
  const { t } = useTranslation();
  if (!messages.length) return null;
  return (
    <div className='max-w-2/3 min-w-0 @max-3xl/settings:max-w-1/3' role={failed ? 'alert' : 'status'}>
      <Popover>
        <PopoverTrigger
          render={<Button className='max-w-full gap-1 px-1 font-normal' size='sm' type='button' variant='flat' />}
        >
          <TriangleAlert aria-hidden className={failed ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-warning-text)]'} />
          <span className='min-w-0 truncate text-[var(--color-text-secondary)] max-sm:sr-only'>{messages[0]}</span>
          <ChevronDown aria-hidden className='text-muted-foreground max-sm:hidden' />
        </PopoverTrigger>
        <PopoverContent align='end' className='w-80 max-w-[calc(100vw-1.5rem)] gap-2 p-3'>
          <PopoverTitle>{t('node.host.title')}</PopoverTitle>
          <div className='max-h-64 divide-y overflow-y-auto text-compact wrap-anywhere'>
            {messages.map(line => <p className='py-2 first:pt-0 last:pb-0' key={line}>{line}</p>)}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function TrialActions({ plan, disabled, resolve }: {
  plan: HostNetworkPlan;
  disabled: boolean;
  resolve: (action: 'confirm' | 'cancel') => void;
}) {
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  const seconds = Math.ceil((Date.parse(plan.expires_at) - now) / 1000);
  // Only a node report can say that the trial has actually ended.
  return (
    <footer className='@container/trial flex-none border-t'>
      <div className='flex items-center gap-3 px-4 py-2 @max-[32rem]/trial:flex-col @max-[32rem]/trial:items-stretch @max-[32rem]/trial:gap-1.5'>
        <span className='min-w-0 flex-1 text-sm text-[var(--color-warning-text)] tabular-nums @max-[32rem]/trial:text-xs'>
          {seconds > 0 ? t('node.host.countdown', { seconds }) : t('node.host.waiting')}
        </span>
        <div className='grid grid-cols-2 gap-3 @max-[32rem]/trial:gap-1.5'>
          <Button disabled={disabled} onClick={() => resolve('cancel')} type='button' variant='outline'>{t('node.host.undo')}</Button>
          <Button disabled={disabled} onClick={() => resolve('confirm')} type='button'>{t('node.host.keep')}</Button>
        </div>
      </div>
    </footer>
  );
}

function PreviewDialog({ name, plan, busy, disabled, close, apply }: {
  name: string;
  plan: HostNetworkPlan;
  busy: boolean;
  disabled: boolean;
  close: () => void;
  apply: () => void;
}) {
  const { t } = useTranslation();
  const kernel = plan.tun === undefined;
  return (
    <AlertDialog onOpenChange={(open) => {
      if (!open && !busy) close();
    }} open>
      <AlertDialogContent className={kernel ? 'grid-rows-[auto_minmax(2.25rem,1fr)_auto] data-[size=default]:max-w-[40rem]' : undefined}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(kernel ? 'node.host.review' : plan.tun ? 'node.host.enable' : 'node.host.disable', { name })}</AlertDialogTitle>
          <AlertDialogDescription className='wrap-anywhere'>
            {t(kernel ? 'node.host.kernelImpact' : 'node.host.tunImpact', { name })}
            {kernel && plan.changes?.some(change => change.release) && ` ${t('node.host.releaseImpact')}`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {kernel && (
          <dl className='min-h-0 min-w-0 divide-y overflow-y-auto overscroll-contain text-xs sm:grid sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-x-2 sm:text-compact'>
            {plan.changes?.map(({ key, before, after, release }) => {
              const changed = before !== after;
              return (
                <div className='col-span-full grid min-w-0 items-center gap-y-1 py-2 sm:grid-cols-subgrid' key={key}>
                  <dt className='font-mono wrap-anywhere'>{key}</dt>
                  <dd className={cn(
                    'flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:col-span-2 sm:grid sm:grid-cols-subgrid',
                    before?.includes(' ') && 'max-sm:flex-col max-sm:items-start',
                  )}>
                    {before && <span className='font-mono text-muted-foreground sm:text-end'>{before}</span>}
                    {changed && (
                      <span className='flex items-center gap-2 font-mono'>
                        <span aria-hidden='true' className='text-muted-foreground'>→</span>
                        {after}
                      </span>
                    )}
                    {(release || !changed) && (
                      <span className='text-xs sm:col-start-2'>{t(release ? 'node.host.release' : 'node.host.manage')}</span>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction disabled={disabled || busy} onClick={apply}>
            {t(kernel ? 'node.host.apply' : 'node.host.try')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function HostNetworkCard({ node, picker, visible }: { node: FleetNode; picker: ReactNode; visible: boolean }) {
  const { t, i18n } = useTranslation();
  const client = useApiClient();
  const cache = useQueryClient();
  const options = queries.hostNetwork(client);
  const read = useQuery({ ...options, enabled: visible });
  const readError = useHeldQueryError(read, node.id);
  const status = read.data;
  const [edits, setEdits] = useState<string | null>(null);
  const [plan, setPlan] = useState<HostNetworkPlan>();
  const [error, setError] = useState('');
  const draft = edits === null || !status ? null : kernelChanges(status.parameters, edits, t);
  const count = draft?.count ?? 0;
  const invalid = draft?.invalid;
  const dirty = count > 0 || !!invalid;
  const update = (next: string | null) => {
    setEdits(next);
    setError('');
  };
  const preview = useMutation({
    mutationFn: (input: HostNetworkPreview) => client.previewHostNetwork(input),
    networkMode: 'always',
    retry: false,
    onSuccess: (result) => {
      if (result.preview) setPlan(result.preview);
      else setError(t('node.host.noPlan'));
    },
    onError: reason => setError(describeRequestError(reason)),
  });
  const change = useMutation({
    mutationFn: ({ action, id }: { action: 'apply' | 'cancel' | 'confirm'; id: string }) => client.changeHostNetwork(action, id),
    networkMode: 'always',
    retry: false,
    onSuccess: async (result) => {
      // Apply returns a fresh kernel reading. An earlier poll must not overwrite it.
      await cache.cancelQueries({ queryKey: options.queryKey });
      if (result.last_result === 'applied') update(null);
      setError('');
      setPlan(undefined);
      cache.setQueryData(options.queryKey, result);
      if (!result.pending) toast.add({ title: t(actionResult(result.last_result)), type: 'success' });
      void cache.invalidateQueries({ queryKey: ['fleetStatus'] });
    },
    onError: (reason) => {
      setPlan(undefined);
      setError(describeRequestError(reason));
      void read.refetch();
    },
  });
  const busy = preview.isPending || change.isPending;
  useUnsavedChanges(dirty, () => update(null), busy, { allowSamePathNavigation: true });
  const title = t('node.host.title');
  const refresh = (
    <IconAction disabled={busy || read.isFetching} label={t('node.host.refresh')} onClick={() => {
      setError('');
      void read.refetch();
    }} variant='flat'>
      <RefreshCw aria-hidden='true' />
    </IconAction>
  );
  if (!status) {
    if (!visible) return null;
    return (
      <SettingsCard
        actions={refresh}
        footer={<FormActions dirty={false} onRevert={() => update(null)} saving={false} status={null} />}
        picker={picker}
        title={title}
      >
        {readError
          ? <RegionError className='min-h-0 flex-1' error={readError} reload={() => void read.refetch()} title={t('node.host.readFailed')} />
          : <LoadingState className='min-h-0 flex-1' label={t('node.host.loading')} fullScreen={false} />}
      </SettingsCard>
    );
  }

  const offline = !status.online || node.state === 'offline';
  const disabled = offline || read.isError || busy;
  const conflict = status.last_result === 'conflict';
  const blocked = disabled || !!status.pending || conflict;
  const reason = status.tun_unavailable;
  const tunState = reason
    ? t(`node.host.reason.${reason}`, { defaultValue: t('node.host.unavailable') })
    : t(status.tun_active ? 'node.host.active' : status.tun_enabled ? 'node.host.inactive' : 'node.host.direct');
  const message = error || (read.isError ? describeRequestError(read.error) : status.warning);
  const notices = [
    conflict && t('node.host.recovery'),
    message,
    offline && t('node.host.offline', { time: formatDateTime(status.reported_at, i18n.resolvedLanguage ?? i18n.language) }),
    ...status.parameters.filter(field => field.conflict && field.current).map(field => t('node.host.conflict', { key: field.key, value: field.current })),
    status.legacy_sysctl && t('node.host.legacy'),
  ].filter((notice): notice is string => !!notice);
  const managed = status.parameters.filter(field => field.managed).length;
  const inherited = status.parameters.filter(field => !field.managed && field.current).length;
  const summary = [
    managed && t('node.host.managedCount', { count: managed }),
    inherited && t('node.host.systemCount', { count: inherited }),
  ].filter(Boolean).join(' · ');
  const pending = status.pending;

  return (
    <>
      <SettingsCard
        actions={refresh}
        mark={<NetworkNotices failed={!!message || conflict} messages={notices} />}
        footer={pending
          ? (
              <TrialActions
                disabled={disabled}
                plan={pending}
                resolve={action => change.mutate({ action, id: pending.id })}
              />
            )
          : (
              <FormActions
                canSave={!blocked && count > 0 && !invalid}
                dirty={edits !== null}
                onRevert={() => update(null)}
                onSave={() => {
                  if (draft?.kernel) preview.mutate({ kernel: draft.kernel });
                }}
                saving={busy && !!preview.variables && 'kernel' in preview.variables}
                status={invalid
                  ? (
                      <span className='flex min-w-0 items-center gap-2' id='host-kernel-problem'>
                        <span className='flex shrink-0 items-center gap-1.5 font-medium text-[var(--color-danger-text)]'>
                          <CircleAlert aria-hidden className='size-4' />
                          {t('node.host.lineError', { line: invalid.line })}
                        </span>
                        <span aria-hidden className='h-3 w-px shrink-0 bg-border' />
                        {' '}
                        <span className='truncate text-[var(--color-text-secondary)]' title={invalid.reason}>{invalid.reason}</span>
                      </span>
                    )
                  : count > 0
                    ? t('common.pendingChanges', { count })
                    : status.last_result === 'rolled_back' ? t('node.host.reverted') : summary}
              />
            )}
        picker={picker}
        title={title}
      >
        <Field className='items-center gap-1' orientation='horizontal'>
          <div className='grid min-w-0 flex-1 items-center @lg/field-group:grid-cols-[var(--settings-label)_minmax(0,1fr)] @lg/field-group:gap-4'>
            <div className='flex items-center gap-1'>
              <FieldLabel className='font-normal text-[var(--color-text-secondary)]' htmlFor='host-tun'>{t('node.host.tun')}</FieldLabel>
              <InfoTooltip label={t('node.host.tun')}>{t('node.host.tunHelp')}</InfoTooltip>
            </div>
            <span className='text-compact wrap-anywhere text-muted-foreground @max-lg/field-group:text-xs @lg/field-group:text-end' id='host-tun-state'>{tunState}</span>
          </div>
          <Switch
            aria-describedby='host-tun-state'
            aria-haspopup='dialog'
            checked={status.tun_enabled}
            className='-me-3 h-(--control-height) data-disabled:opacity-75 data-unchecked:[&>span:first-child]:bg-muted-foreground/55'
            disabled={blocked || (!!reason && !status.tun_enabled)}
            id='host-tun'
            onCheckedChange={tun => preview.mutate({ tun })}
          />
        </Field>
        <Suspense fallback={<LoadingState className='min-h-0 flex-1' label={t('node.host.loading')} fullScreen={false} />}>
          <KernelParameters
            disabled={blocked}
            edits={edits}
            invalid={!!invalid}
            parameters={status.parameters}
            update={update}
          />
        </Suspense>
      </SettingsCard>
      {visible && plan && !pending && (
        <PreviewDialog
          apply={() => change.mutate({ action: 'apply', id: plan.id })}
          busy={change.isPending}
          close={() => setPlan(undefined)}
          disabled={blocked}
          name={node.name}
          plan={plan}
        />
      )}
    </>
  );
}

function actionResult(result?: string) {
  if (result === 'rolled_back') return 'node.host.reverted';
  if (result === 'confirmed') return 'node.host.confirmed';
  return 'node.host.applied';
}

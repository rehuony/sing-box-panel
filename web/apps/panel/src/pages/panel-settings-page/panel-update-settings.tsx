import type { ReactNode } from 'react';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleArrowUp, RefreshCw } from 'lucide-react';
import { formatDateTime } from '@shared/lib/format-time';
import { toast } from '@shared/components/ui/toast-manager';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { InputGroupButton } from '@shared/components/ui/input-group';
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

import type { SystemUpdate } from '@/api/api-client';

import { queries } from '@/api/queries';
import { useApiClient } from '@/api/api-client-context';
import { InfoTooltip } from '@/components/info-tooltip';
import { usePanelUpdate } from '@/hooks/use-panel-update';
import { useDialogProblem } from '@/hooks/use-dialog-problem';
import { describeRequestError, toastFailure } from '@/components/error-notice';
import { ReadOnlySetting, SettingsCard, SettingsField } from '@/components/settings-field';

const releaseAction = 'h-(--control-height-xs) min-w-28';

/** Keep progress and failures in the title bar, with details available even on a phone. */
function UpdateStatus({ status, error }: { status?: SystemUpdate; error: unknown }) {
  const { t } = useTranslation();
  let label: string;
  let detail: string;
  if (status && status.state !== 'idle') {
    label = status.state === 'restart_required' ? t('panelSettings.restartPending') : t('shell.update.running');
    detail = t(`panelSettings.updateState.${status.state}`, { version: status.target_version ?? '' });
  } else if (status?.last_attempt && !status.last_attempt.succeeded) {
    label = t('panelSettings.updateError');
    detail = t('panelSettings.updateFailed', { version: status.last_attempt.version, code: status.last_attempt.code });
  } else if (status?.check_failure || error) {
    label = t('panelSettings.checkError');
    detail = status?.check_failure ? t('panelSettings.checkFailed', { code: status.check_failure }) : describeRequestError(error);
  } else {
    return null;
  }
  const running = status?.state === 'updating' || status?.state === 'restarting';
  return (
    <span className='me-2 flex shrink-0 items-center gap-1 text-compact text-muted-foreground' role='status'>
      <InfoTooltip label={label} tone={running ? undefined : 'warning'}>{detail}</InfoTooltip>
      {label}
    </span>
  );
}

/**
 * Every build can check for releases. Only supported builds with a newer
 * release offer Update in place of Check. Neither action changes its label
 * while pending, and checking never adds a line to the field.
 */
export function PanelUpdateSettings({ children, picker }: { children: ReactNode; picker: ReactNode }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en';
  const client = useApiClient();
  const cache = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const { report } = useDialogProblem(confirming);
  const status = usePanelUpdate();
  const check = useMutation({
    mutationFn: () => client.checkSystemUpdate(),
    onSuccess: (data) => {
      cache.setQueryData(queries.systemUpdate(client).queryKey, data);
      toast.add({ title: t('panelSettings.checkComplete'), type: 'success' });
    },
    onError: cause => toastFailure(t('panelSettings.checkError'), cause),
  });
  const start = useMutation({
    mutationFn: () => client.startSystemUpdate(),
    onSuccess: (data) => {
      setConfirming(false);
      cache.setQueryData(queries.systemUpdate(client).queryKey, data);
    },
    onError: cause => report(t('panelSettings.updateError'), { description: describeRequestError(cause) }),
  });
  const value = status.data;
  const busy = check.isPending || start.isPending || (value !== undefined && value.state !== 'idle');
  const help = [
    value?.supported === false ? t('panelSettings.updateUnsupportedHelp') : t('panelSettings.checkHelp'),
    value?.checked_at && t('panelSettings.checkedAt', { time: formatDateTime(value.checked_at, locale) }),
  ].filter(Boolean).join(' ');
  return (
    <SettingsCard
      mark={<UpdateStatus error={status.error} status={value} />}
      picker={picker}
      title={t('panelSettings.updates')}
    >
      <SettingsField id='panel-version' label={t('panelSettings.currentVersion')}>
        <ReadOnlySetting id='panel-version' value={value?.current_version ?? '—'} />
      </SettingsField>
      <SettingsField help={help} id='panel-latest-version' label={t('panelSettings.latestVersion')}>
        <ReadOnlySetting
          id='panel-latest-version'
          value={value?.latest_version ?? '—'}
          action={value?.update_available
            ? (
                <InputGroupButton
                  aria-label={t('panelSettings.updateTo', { version: value.latest_version })}
                  className={releaseAction}
                  disabled={busy}
                  onClick={() => setConfirming(true)}
                >
                  <CircleArrowUp aria-hidden='true' data-icon='inline-start' />
                  {t('panelSettings.update')}
                </InputGroupButton>
              )
            : (
                <InputGroupButton
                  aria-busy={check.isPending}
                  className={releaseAction}
                  disabled={busy}
                  onClick={() => check.mutate()}
                >
                  <RefreshCw aria-hidden='true' className={check.isPending ? 'animate-spin motion-reduce:animate-none' : undefined} data-icon='inline-start' />
                  {t('panelSettings.checkUpdate')}
                </InputGroupButton>
              )}
        />
      </SettingsField>
      {children}
      <AlertDialog open={confirming} onOpenChange={(open) => {
        if (!open && !start.isPending) setConfirming(false);
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('panelSettings.updateConfirmTitle', { version: value?.latest_version ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('panelSettings.updateConfirm', { current: value?.current_version ?? '', version: value?.latest_version ?? '' })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={start.isPending}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction aria-busy={start.isPending} disabled={start.isPending} onClick={() => start.mutate()}>
              {t('panelSettings.updateAction')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsCard>
  );
}

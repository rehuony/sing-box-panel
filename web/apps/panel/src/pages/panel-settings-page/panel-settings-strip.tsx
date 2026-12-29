import type { ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Box, Clock3, RefreshCw } from 'lucide-react';
import { Spinner } from '@shared/components/ui/spinner';
import { formatUptime } from '@shared/lib/telemetry-format';
import { formatDateTime, formatShortDateTime } from '@shared/lib/format-time';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';

import { queries } from '@/api/queries';
import { useClock } from '@/hooks/use-clock';
import { useApiClient } from '@/api/api-client-context';
import { compactVersion } from '@/utils/compact-version';
import { usePanelRestart } from '@/stores/panel-restart.store';
import { describeRequestError } from '@/components/error-notice';
import { usePanelSettings } from '@/stores/panel-settings.store';
import { StripAction, TitleStrip } from '@/components/title-strip';

/** The running panel and any saved configuration still waiting for a restart. */
export function PanelSettingsStrip() {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const { section } = useParams();
  const { view } = usePanelSettings();
  const client = useApiClient();
  const { data, error, refetch, isFetching } = useQuery(queries.systemStatus(client));
  const restarting = usePanelRestart(state => state.restarting);
  const now = useClock();
  let status: ReactNode;
  if (restarting) {
    status = (
      <span className='flex items-center gap-2 text-muted-foreground'>
        <Spinner aria-hidden='true' />
        {t('shell.restart.running')}
      </span>
    );
  } else if (error) {
    status = (
      <>
        <span className='min-w-0 flex-1 truncate text-[var(--color-warning-text)]' title={describeRequestError(error)}>{t('panelSettings.statusUnavailable')}</span>
        <StripAction aria-busy={isFetching} icon={<RefreshCw aria-hidden='true' data-icon='inline-start' />} label={t('panelSettings.retry')} onClick={() => void refetch()} />
      </>
    );
  } else if (!data) {
    status = <Spinner className='text-muted-foreground' />;
  } else {
    // Service access already marks the saved settings that need a restart.
    const pending = view?.restart_required && section !== 'service';
    const icon = cn('size-4 shrink-0 text-muted-foreground', pending && '@max-sm/settings:hidden');
    const units = { day: t('telemetry.unit.day'), hour: t('telemetry.unit.hour'), minute: t('telemetry.unit.minute'), second: t('telemetry.unit.second') };
    status = (
      <>
        <span className='flex min-w-0 items-center gap-2'>
          <Box aria-hidden='true' className={icon} />
          <span className='shrink-0 text-muted-foreground @max-lg/settings:sr-only'>{t('panelSettings.currentVersion')}</span>
          <Tooltip>
            <TooltipTrigger render={<span className='truncate font-[family-name:var(--font-data)]' tabIndex={0} />}>
              {compactVersion(data.panel_version)}
            </TooltipTrigger>
            <TooltipContent align='start' className='wrap-anywhere' side='bottom'>
              {`${data.panel_version} · ${data.platform.os}/${data.platform.arch}`}
            </TooltipContent>
          </Tooltip>
        </span>
        {pending && (
          <span className='shrink-0 text-[var(--color-warning-text)]' role='status' title={t('panelSettings.settingsPending')}>
            <span className='@max-3xl/settings:sr-only'>{t('panelSettings.settingsPending')}</span>
            <span aria-hidden='true' className='@3xl/settings:hidden'>{t('panelSettings.restartPending')}</span>
          </span>
        )}
        <span className='ms-auto flex shrink-0 items-center gap-2 font-[family-name:var(--font-data)]' title={t('telemetry.startedAt', { value: formatDateTime(data.started_at, locale) })}>
          <Clock3 aria-hidden='true' className={icon} />
          <time className='text-muted-foreground @max-4xl/settings:sr-only' dateTime={data.started_at}>
            {t('telemetry.startedAt', { value: formatShortDateTime(data.started_at, locale, now) })}
            <span aria-hidden='true'>{' ·'}</span>
          </time>
          {t('fleet.pane.uptime', { value: formatUptime(data.started_at, now, units) })}
        </span>
      </>
    );
  }
  return (
    <TitleStrip className='flex-nowrap gap-3 text-compact whitespace-nowrap tabular-nums @max-sm/settings:gap-2 @max-sm/settings:px-3'>
      <h1 className='sr-only'>{t('panelSettings.title')}</h1>
      {status}
    </TitleStrip>
  );
}

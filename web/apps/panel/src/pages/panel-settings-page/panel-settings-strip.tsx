import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Spinner } from '@shared/components/ui/spinner';
import { formatDateTime } from '@shared/lib/format-time';
import { Box, Clock3, Cpu, RefreshCw } from 'lucide-react';
import { formatUptime } from '@shared/lib/telemetry-format';

import { queries } from '@/api/queries';
import { useClock } from '@/hooks/use-clock';
import { useApiClient } from '@/api/api-client-context';
import { usePanelRestart } from '@/stores/panel-restart.store';
import { describeRequestError } from '@/components/error-notice';
import { StripAction, StripDivider, TitleStrip } from '@/components/title-strip';

/** The platform and uptime belong to the panel host, independent of the selected section. */
export function PanelSettingsStrip() {
  const { t, i18n } = useTranslation();
  const client = useApiClient();
  const { data, error, refetch, isFetching } = useQuery(queries.systemStatus(client));
  const restarting = usePanelRestart(state => state.restarting);
  const now = useClock();
  const units = { day: t('telemetry.unit.day'), hour: t('telemetry.unit.hour'), minute: t('telemetry.unit.minute'), second: t('telemetry.unit.second') };
  return (
    <TitleStrip className='flex-nowrap gap-3 @max-sm/settings:gap-2 @max-sm/settings:px-3'>
      <h1 className='shrink-0 text-xl font-semibold @max-sm/settings:text-base'>{t('panelSettings.title')}</h1>
      <StripDivider />
      {restarting
        ? (
            <span className='flex items-center gap-2 text-sm text-muted-foreground'>
              <Spinner aria-hidden='true' />
              {t('shell.restart.running')}
            </span>
          )
        : error
          ? (
              <>
                <span className='min-w-0 flex-1 truncate text-sm text-[var(--color-warning-text)]' title={describeRequestError(error)}>{t('panelSettings.statusUnavailable')}</span>
                <StripAction aria-busy={isFetching} icon={<RefreshCw aria-hidden='true' data-icon='inline-start' />} label={t('panelSettings.retry')} onClick={() => void refetch()} />
              </>
            )
          : data && (
            <div className='flex min-w-0 flex-1 items-center gap-4 font-mono text-sm tabular-nums @max-sm/settings:gap-2 @max-sm/settings:text-xs [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground'>
              <span className='flex min-w-0 items-center gap-2' title={`${t('panelSettings.currentVersion')} · ${data.panel_version}`}>
                <Box aria-hidden='true' className='@max-sm/settings:hidden' />
                <span className='truncate'>{data.panel_version}</span>
              </span>
              <span className='flex shrink-0 items-center gap-2 @max-xl/settings:sr-only'>
                <Cpu aria-hidden='true' />
                {`${data.platform.os}/${data.platform.arch}`}
              </span>
              <span className='ms-auto flex shrink-0 items-center gap-2 whitespace-nowrap' title={t('telemetry.startedAt', { value: formatDateTime(data.started_at, i18n.resolvedLanguage ?? i18n.language) })}>
                <Clock3 aria-hidden='true' className='@max-sm/settings:hidden' />
                {t('fleet.pane.uptime', { value: formatUptime(data.started_at, now, units) })}
              </span>
            </div>
          )}
    </TitleStrip>
  );
}

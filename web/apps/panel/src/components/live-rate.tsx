import type { TrafficDirection } from '@shared/lib/telemetry-format';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { formatRate, trafficDirectionText, trafficValueText } from '@shared/lib/telemetry-format';

/**
 * One live rate of a headline after its arrow in its direction's colour: the
 * number large, in that colour unless it is zero, reading 0 when not known;
 * the unit small.
 */
export function LiveRate({ direction, value }: { direction: TrafficDirection; value: number | null }) {
  const { i18n, t } = useTranslation();
  const text = formatRate(value, i18n.resolvedLanguage ?? i18n.language ?? 'en');
  const at = text.lastIndexOf(' ');
  return (
    <span className='min-w-0'>
      <span aria-hidden='true' className={cn('me-1', trafficDirectionText[direction])}>{direction === 'download' ? '↓' : '↑'}</span>
      <span className='sr-only'>{t(`telemetry.metric.${direction}`)}</span>
      <span className={cn('text-xl font-semibold tabular-nums', trafficValueText(direction, value))}>{text.slice(0, at)}</span>
      <span className='ms-1 text-xs text-muted-foreground'>{text.slice(at + 1)}</span>
    </span>
  );
}

import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDuration, numberFormat } from '@shared/lib/telemetry-format';

import { useClock } from '@/hooks/use-clock';
import { attentionItems } from '@/utils/fleet-summary';

import type { Tone } from './map-marks';
import type { NetNode } from './network-model';

/** What a node's mark says, and why in a few words; a node that is well needs none. */
export interface NodeState {
  tone: Tone;
  text: string;
}

/** Tells a node's state by what the fleet page says needs a look, the most severe first. */
export function useNodeState(): (node: NetNode) => NodeState {
  const { i18n, t } = useTranslation();
  const now = useClock();
  return useCallback((node) => {
    if (node.imported) return { text: t('network.legend.imported'), tone: 'imported' };
    const worst = node.status ? attentionItems([node.status])[0] : undefined;
    if (!node.online) {
      const seen = node.status?.node.last_seen_at;
      const units = { day: t('telemetry.unit.day'), hour: t('telemetry.unit.hour'), minute: t('telemetry.unit.minute'), second: t('telemetry.unit.second') };
      return { text: seen ? t('network.state.offline', { time: formatDuration(now - Date.parse(seen), units, 1) }) : t('network.state.never'), tone: 'off' };
    }
    if (!worst) return { text: '', tone: 'ok' };
    const percent = worst.percent === undefined
      ? undefined
      : numberFormat(i18n.language, { maximumFractionDigits: 0, style: 'percent' }).format(worst.percent / 100);
    return { text: t(`network.state.${worst.kind}`, { percent, time: '' }), tone: worst.tone === 'danger' ? 'down' : 'warn' };
  }, [i18n.language, now, t]);
}

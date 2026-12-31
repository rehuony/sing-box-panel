import { useTranslation } from 'react-i18next';
import { formatBytes } from '@shared/lib/telemetry-format';
import { formatShortDateTime } from '@shared/lib/format-time';
import { Cable, Clock, Gauge, Globe, Import } from 'lucide-react';

import { nodeWindowPath } from '@/utils/shell-windows';
import { percentOf, periodUsage } from '@/utils/fleet-summary';

import type { NetNode } from './network-model';

import { StateMark } from './map-mark';
import { toneText } from './panel-text';
import { placeOf } from './network-model';
import { ProxyIcon } from './routing-icons';
import { useNodeState } from './use-node-state';
import { CarrierDetail, Detail, Details, PanelHead } from './panel-parts';

/** A node's head: how it is and where, in the words the map has. A fleet node's name opens it. */
export function NodeHead({ node, onClose }: { node: NetNode; onClose: () => void }) {
  const { i18n, t } = useTranslation();
  const { text, tone } = useNodeState()(node);
  return (
    <PanelHead
      address={node.address}
      mark={node.imported ? <ProxyIcon manual={false} /> : <StateMark tone={tone} />}
      onClose={onClose}
      open={node.imported ? undefined : nodeWindowPath(node.id, 'overview')}
      place={node.place ? placeOf(node.place, i18n.language) : null}
      state={node.imported ? t('network.panel.imported') : text || t('fleet.pane.healthy')}
      stateColor={toneText[tone]}
      title={node.name}
    />
  );
}

/** What there is to know of a node besides its readings; of an imported one where it comes from too. */
export function NodeDetails({ className, imported, node }: {
  className?: string;
  imported?: { protocol: string; source: string };
  node: NetNode;
}) {
  const { i18n, t } = useTranslation();
  const language = i18n.language;
  const { address, online, status } = node;
  const quota = status?.metrics.quota_bytes;
  const used = status ? periodUsage(status.metrics) : 0;
  const seen = status?.node.last_seen_at;
  return (
    <Details className={className}>
      {!online && seen ? <Detail icon={Clock} label={t('network.panel.lastSeen')}>{formatShortDateTime(seen, language)}</Detail> : null}
      {imported ? <Detail icon={Import} label={t('network.panel.source')}>{imported.source || '—'}</Detail> : null}
      {imported ? <Detail icon={Cable} label={t('network.panel.protocol')}>{imported.protocol}</Detail> : null}
      {status
        ? (
            <Detail
              icon={Gauge}
              label={t('network.panel.period')}
              meter={quota ? { limits: { danger: 100, warning: 90 }, percent: percentOf(used, quota) ?? 0 } : undefined}
            >
              <span className='tabular-nums'>
                {formatBytes(used, language)}
                {quota ? <span className='text-muted-foreground'>{` / ${formatBytes(quota, language)}`}</span> : null}
              </span>
            </Detail>
          )
        : null}
      <Detail copy={address} data={address !== undefined} icon={Globe} label={t('network.panel.address')}>{address ?? '—'}</Detail>
      <CarrierDetail place={node.place} />
    </Details>
  );
}

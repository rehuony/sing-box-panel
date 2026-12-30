import type { ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { ArrowRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatRate } from '@shared/lib/telemetry-format';

import { LiveRate } from '@/components/live-rate';

import type { NetLink, NetModel } from './network-model';

import { LineMark } from './map-mark';
import { cityOf } from './network-model';
import { dataFace, faint, warning } from './panel-text';
import { Headline, Name, PanelHead, SmallRate } from './panel-parts';
import { latencyText, lossOf, useLinkState } from './use-link-state';

/** The two ends of a link. Short of room the longer one gives way first. */
export function LinkName({ from, to }: { from: string; to: string }) {
  const { t } = useTranslation();
  return (
    <span className='grid min-w-0 grid-cols-[minmax(0,max-content)_max-content_minmax(0,max-content)] items-center gap-1'>
      <Name>{from}</Name>
      <ArrowRight aria-label={t('network.panel.to')} className='size-3.5 text-muted-foreground' />
      <Name>{to}</Name>
    </span>
  );
}

/** A link's head: its two ends, how it is and which cities it joins. */
export function LinkHead({ actions, from, link, model, onClose, to }: {
  actions?: ReactNode;
  from: string;
  /** Absent for a line of the topology that stands for none, or for several. */
  link: NetLink | undefined;
  model: NetModel;
  onClose: () => void;
  to: string;
}) {
  const { i18n } = useTranslation();
  const stateOf = useLinkState(model);
  const title = <span className='flex min-w-0' title={`${from} → ${to}`}><LinkName from={from} to={to} /></span>;
  if (!link) return <PanelHead actions={actions} onClose={onClose} title={title} />;
  const { color, text } = stateOf(link);
  const [here, there] = [link.from, link.to].map(id => cityOf(model.nodes.get(id)?.place, i18n.language));
  return (
    <PanelHead
      actions={actions}
      mark={<LineMark kind={link.preview ? 'preview' : link.broken ? 'cut' : 'link'} />}
      onClose={onClose}
      place={here && there ? (here === there ? here : `${here} → ${there}`) : undefined}
      state={text}
      stateColor={color}
      title={title}
    />
  );
}

/** What a link's row ends in: its time, or in colour why it has none. */
export function LinkEnd({ link }: { link: NetLink }) {
  const { t } = useTranslation();
  const { offline, reading } = link;
  if (link.preview) return <span className={faint}>{t('network.map.newLink')}</span>;
  if (offline) return <span className={warning}>{t('network.legend.offline')}</span>;
  if (!reading) return <span className={faint}>—</span>;
  const color = reading.stale ? faint : warning;
  if (reading.roundTripMs === undefined) return <span className={color}>{t('network.panel.unreachable')}</span>;
  if (reading.proxyTCP === false || reading.proxyUDP === false) return <span className={color}>{t('network.panel.proxyFailed')}</span>;
  const loss = lossOf(link);
  return (
    <>
      {loss > 0 ? <span className={cn('me-2', color)}>{t('network.panel.lossOf', { percent: loss })}</span> : null}
      <span className={cn(dataFace, reading.stale && faint)}>{`${latencyText(reading.roundTripMs)} ms`}</span>
    </>
  );
}

/**
 * A link's headline: how long its entry takes to reach the exit, with the
 * live download at the end, both ways on hover; one that is not timed says
 * what it carries. One with no way there leaves it to its state.
 */
export function LinkHeadline({ link }: { link: NetLink }) {
  const { t } = useTranslation();
  const { reading } = link;
  if (link.offline || link.problem || link.preview) return null;
  return (
    <>
      <LinkMetrics link={link} />
      {link.protocol && (
        <div className='flex flex-wrap gap-x-4 gap-y-1 px-4 pb-2 text-xs text-muted-foreground'>
          {([['TCP', reading?.proxyTCP], ['UDP', reading?.proxyUDP]] as const).map(([label, passed]) => (
            <span className={cn(reading?.stale ? faint : passed === false && warning)} key={label}>
              {label}
              {' '}
              {reading?.stale || passed === undefined ? t('network.panel.untested') : t(passed ? 'network.panel.passed' : 'network.panel.failed')}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

function LinkMetrics({ link }: { link: NetLink }) {
  const { i18n, t } = useTranslation();
  const { rate, reading } = link;
  if (reading?.roundTripMs === undefined) {
    if (!rate) return null;
    return (
      <Headline>
        <LiveRate direction='download' value={rate.download} />
        <LiveRate direction='upload' value={rate.upload} />
      </Headline>
    );
  }
  return (
    <Headline
      end={rate && (
        <span title={`↓ ${formatRate(rate.download, i18n.language)}  ↑ ${formatRate(rate.upload, i18n.language)}`}>
          <SmallRate direction='download' value={rate.download} />
        </span>
      )}
    >
      <span title={reading.stale ? t('network.panel.staleReading') : undefined}>
        <span className={cn('text-xl font-semibold tabular-nums', reading.stale && faint)}>{latencyText(reading.roundTripMs)}</span>
        <span className='ms-1 text-xs text-muted-foreground'>ms</span>
      </span>
      {/* What it loses its state says. */}
      {lossOf(link) === 0 ? <span className='text-xs text-muted-foreground'>{t('network.panel.lossOf', { percent: 0 })}</span> : null}
    </Headline>
  );
}

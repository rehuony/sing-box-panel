import type { ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@shared/components/ui/button';
import { ArrowRight, ArrowUpRight, X } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { formatBytes, formatRate, trafficDirectionText, trafficValueText } from '@shared/lib/telemetry-format';

import type { GeoPlace, Network, NetworkTrace } from '@/api/api-client';

import { queries } from '@/api/queries';
import { periodUsage } from '@/utils/fleet-summary';
import { nodeWindowPath } from '@/utils/shell-windows';
import { useApiClient } from '@/api/api-client-context';
import { ruleSetIcon } from '@/constants/rule-set-icons';
import { formatLogTimeCompact } from '@/utils/format-time';

import type { Focus, LinkReading, NetLink, NetModel, NetNode } from './network-model';

import { LinkRoute } from './link-route';
import { Section } from './panel-section';
import { Chain } from './topology-panels';
import { SetIcon } from './topology-sheet';
import { LatencyChart } from './latency-chart';
import { CLIENT, DIRECT } from './routing-graph';
import { cityOf, placeName } from './network-model';

/** A header action named by its tooltip. */
type ActionTarget = { onClick: () => void } | { to: string };

export function HeaderAction({ children, danger, label, ...props }: {
  children: ReactNode;
  danger?: boolean;
  label: string;
} & ActionTarget) {
  const tone = danger ? 'text-[var(--color-danger-text)] hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger-text)]' : undefined;
  return (
    <Tooltip>
      <TooltipTrigger
        render={'to' in props
          ? <Button aria-label={label} className={tone} nativeButton={false} render={<Link to={props.to} />} size='icon-sm' variant='ghost' />
          : <Button aria-label={label} className={tone} onClick={props.onClick} size='icon-sm' variant='ghost' />}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function Header({ actions, children, onClose, open }: {
  actions?: ReactNode;
  children: ReactNode;
  onClose: () => void;
  open?: string;
}) {
  const { t } = useTranslation();
  return (
    <header className='flex h-12 flex-none items-center gap-2 ps-4 pe-2 text-base whitespace-nowrap'>
      {children}
      <span className='flex-1' />
      {open ? <HeaderAction label={t('network.panel.open')} to={open}><ArrowUpRight aria-hidden='true' /></HeaderAction> : null}
      {actions}
      <HeaderAction label={t('common.close')} onClick={onClose}><X aria-hidden='true' /></HeaderAction>
    </header>
  );
}

/** Three key figures under the header. */
export function Figures({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className='grid flex-none grid-cols-3 border-y border-border'>
      {items.map(([label, value], index) => (
        <div className={cn('min-w-0 py-2.5 ps-4 pe-3 max-sm:ps-3 max-sm:pe-2', index > 0 && 'border-s border-border')} key={label}>
          <dt className='text-xs text-muted-foreground'>{label}</dt>
          <dd className='truncate font-[family-name:var(--font-data)] text-sm/[22px] font-semibold tabular-nums'>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Facts as label and value rows. */
export function Facts({ rows }: { rows: ([string, ReactNode, boolean?] | null)[] }) {
  const shown = rows.filter(row => row !== null);
  if (shown.length === 0) return null;
  return (
    <div className='px-4 py-2'>
      {shown.map(([label, value, data]) => (
        <div className='grid h-7 grid-cols-[5.5rem_minmax(0,1fr)] items-center text-compact whitespace-nowrap' key={label}>
          <span className='text-muted-foreground'>{label}</span>
          <span className={cn('truncate', data && 'font-[family-name:var(--font-data)] text-xs')}>{value}</span>
        </div>
      ))}
    </div>
  );
}

/** A live rate with its direction's arrow, in its series' colour unless zero. */
export function Rate({ direction, value }: { direction: 'download' | 'upload'; value: number }) {
  const { i18n } = useTranslation();
  return (
    <>
      <span aria-hidden='true' className={trafficDirectionText[direction]}>{direction === 'download' ? '↓ ' : '↑ '}</span>
      <span className={trafficValueText(direction, value)}>{formatRate(value, i18n.language)}</span>
    </>
  );
}

/** The entry's live traffic over a link: download, its busier way, with both ways on hover. */
export function LinkTraffic({ link }: { link: NetLink }) {
  const { i18n } = useTranslation();
  const { download, upload } = link.rate ?? { download: 0, upload: 0 };
  return (
    <span title={`↓ ${formatRate(download, i18n.language)} · ↑ ${formatRate(upload, i18n.language)}`}>
      <Rate direction='download' value={download} />
    </span>
  );
}

const warning = 'text-[var(--color-warning-text)]';

/** Loss in whole percent of the connections the entry tried. */
function lossOf(reading: LinkReading): number {
  return Math.round(((reading.sent - reading.received) / reading.sent) * 100);
}

/**
 * How long the entry took to reach the exit: offline, unreachable, a time, or
 * — while it has not measured; a reading the entry has not renewed is faint.
 */
export function Latency({ link, withLoss }: { link: NetLink; withLoss?: boolean }) {
  const { t } = useTranslation();
  const { offline, reading } = link;
  if (offline) return <span className={warning}>{t('network.legend.offline')}</span>;
  if (!reading) return '—';
  const faint = reading.stale ? 'text-[var(--color-text-faint)]' : undefined;
  const title = reading.stale ? t('network.panel.staleReading') : undefined;
  if (reading.roundTripMs === undefined) {
    return <span className={faint ?? warning} title={title}>{t('network.panel.unreachable')}</span>;
  }
  const loss = lossOf(reading);
  const time = reading.roundTripMs < 10 ? reading.roundTripMs.toFixed(1) : Math.round(reading.roundTripMs);
  return (
    <span className={faint} title={title}>
      {`${time} ms`}
      {withLoss && loss > 0 ? <span className={faint ?? warning}>{` · ${t('network.panel.loss')} ${loss}%`}</span> : null}
    </span>
  );
}

/** The share of the entry's connections that did not open, in warning colour when any. */
export function Loss({ link }: { link: NetLink }) {
  const { t } = useTranslation();
  const { offline, reading } = link;
  if (offline || !reading) return '—';
  const loss = lossOf(reading);
  const faint = reading.stale ? 'text-[var(--color-text-faint)]' : undefined;
  return <span className={faint ?? (loss > 0 ? warning : undefined)} title={reading.stale ? t('network.panel.staleReading') : undefined}>{`${loss}%`}</span>;
}

export function Dot({ className }: { className: string }) {
  return <span aria-hidden='true' className={cn('size-2 flex-none rounded-full', className)} />;
}

const nodeDot = (node: NetNode | undefined) => (node?.online === false ? 'bg-[var(--color-danger)]' : 'bg-[var(--color-success)]');

export function Carrier({ place }: { place: GeoPlace | undefined }) {
  if (!place?.organization && !place?.asn) return null;
  return (
    <>
      {place.organization}
      {place.asn ? <span className='ms-2 font-[family-name:var(--font-data)] text-xs text-muted-foreground'>{`AS${place.asn}`}</span> : null}
    </>
  );
}

const rowClass = 'grid h-9 w-full cursor-pointer grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-2 rounded-[var(--radius-control)] px-2 text-start text-compact whitespace-nowrap outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)]';

function NodePanel({ model, node, onFocus }: {
  model: NetModel;
  node: NetNode;
  onFocus: (focus: Focus | null) => void;
}) {
  const { i18n, t } = useTranslation();
  const language = i18n.language;
  const links = model.links.filter(link => link.from === node.id || link.to === node.id);
  const live = node.status?.metrics.live_sample;
  const rates = { download: live?.download_bytes_per_second ?? 0, upload: live?.upload_bytes_per_second ?? 0 };
  return (
    <>
      <Header onClose={() => onFocus(null)} open={node.imported ? undefined : nodeWindowPath(node.id, 'overview')}>
        <Dot className={nodeDot(node)} />
        <b className='min-w-0 truncate font-semibold'>{node.name}</b>
        <span className='truncate text-compact text-muted-foreground'>{cityOf(node.place, language)}</span>
      </Header>
      {node.imported
        ? null
        : (
            <Figures
              items={[
                [t('telemetry.metric.download'), <Rate direction='download' key='download' value={rates.download} />],
                [t('telemetry.metric.upload'), <Rate direction='upload' key='upload' value={rates.upload} />],
                [t('network.panel.connections'), live?.active_connections ?? 0],
              ]}
            />
          )}
      <div className='min-h-0 flex-1 overflow-y-auto pb-3'>
        <Facts
          rows={[
            node.imported && node.pool ? [t('network.panel.source'), node.pool.origin_name] : null,
            node.imported && node.pool ? [t('network.panel.protocol'), node.pool.protocol, true] : null,
            [t('network.panel.address'), node.address ?? '—', true],
            node.status ? [t('network.panel.period'), formatBytes(periodUsage(node.status.metrics), language), true] : null,
            node.place?.organization || node.place?.asn ? [t('network.panel.network'), <Carrier key='network' place={node.place} />] : null,
            node.place ? [t('network.panel.place'), [placeName(node.place.city, language), placeName(node.place.country, language)].filter(Boolean).join(', ')] : null,
          ]}
        />
        {links.length > 0
          ? (
              <Section count={links.length} title={t('network.panel.links')}>
                <div className='px-2'>
                  {links.map((link) => {
                    const outward = link.from === node.id;
                    const other = model.nodes.get(outward ? link.to : link.from);
                    return (
                      <button className={rowClass} key={link.key} onClick={() => onFocus({ key: link.key, kind: 'link' })} type='button'>
                        <span aria-label={t(outward ? 'network.panel.to' : 'network.panel.from')} className='text-muted-foreground'>{outward ? '→' : '←'}</span>
                        <span className='truncate'>{other?.name}</span>
                        <span className='text-xs text-muted-foreground tabular-nums'>
                          <Latency link={link} withLoss />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </Section>
            )
          : null}
      </div>
    </>
  );
}

function UserPanel({ id, model, onClose }: { id: string; model: NetModel; onClose: () => void }) {
  const { i18n, t } = useTranslation();
  const user = model.users.find(each => each.id === id);
  if (!user) return <Header onClose={onClose}>{null}</Header>;
  const { key } = user;
  return (
    <>
      <Header onClose={onClose}>
        <Dot className='bg-[var(--color-network-user)]' />
        <b className='min-w-0 truncate font-semibold'>{key.label}</b>
        <span className='truncate text-compact text-muted-foreground'>{cityOf(user.place, i18n.language)}</span>
      </Header>
      <Figures
        items={[
          [t('network.panel.downloads'), key.successful_request_count],
          [t('network.panel.client'), key.last_client ?? '—'],
          [t('network.panel.served'), formatBytes(key.bytes_served, i18n.language)],
        ]}
      />
      <div className='min-h-0 flex-1 overflow-y-auto pb-3'>
        <Facts
          rows={[
            [t('network.panel.sourceAddress'), user.address, true],
            user.place?.organization || user.place?.asn ? [t('network.panel.network'), <Carrier key='network' place={user.place} />] : null,
            user.place ? [t('network.panel.place'), [placeName(user.place.city, i18n.language), placeName(user.place.country, i18n.language)].filter(Boolean).join(', ')] : null,
            [t('network.panel.lastDownload'), key.last_used_at ? formatLogTimeCompact(key.last_used_at, i18n.language, { seconds: false }) : '—', true],
          ]}
        />
      </div>
    </>
  );
}

function LinkPanel({ linkKey, model, network, onClose }: {
  linkKey: string;
  model: NetModel;
  network: Network | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useApiClient();
  const link = model.links.find(each => each.key === linkKey);
  // The history is read only for a link its entry measures, and again with every few of its rounds.
  const history = useQuery({
    ...queries.networkProbeHistory(client, link?.from ?? '', link?.to ?? ''),
    enabled: link?.reading !== undefined,
    refetchInterval: 60_000,
  });
  if (!link) return <Header onClose={onClose}>{null}</Header>;
  const from = model.nodes.get(link.from);
  const to = model.nodes.get(link.to);
  const inbound = network?.inbounds.find(each => each.node_id === link.to);
  return (
    <>
      <Header onClose={onClose}>
        <b className='min-w-0 truncate font-semibold'>{from?.name}</b>
        <ArrowRight aria-label={t('network.panel.to')} className='size-4 flex-none text-muted-foreground' />
        <b className='min-w-0 truncate font-semibold'>{to?.name}</b>
      </Header>
      <Figures
        items={[
          [t('network.panel.latency'), <Latency key='latency' link={link} />],
          [t('network.panel.loss'), <Loss key='loss' link={link} />],
          [t('network.panel.live'), <LinkTraffic key='live' link={link} />],
        ]}
      />
      <div className='min-h-0 flex-1 overflow-y-auto pb-3'>
        {history.data?.items.length
          ? (
              <Section title={t('network.panel.history')}>
                <LatencyChart history={history.data} label={t('network.panel.history')} now={history.dataUpdatedAt} />
              </Section>
            )
          : null}
        {link.problem
          ? <p className='px-4 pt-3 text-compact text-[var(--color-warning-text)]'>{t(`network.problem.${link.problem}`, { from: from?.name ?? link.from, node: to?.name ?? link.to })}</p>
          : null}
        {from?.online
          ? <LinkRoute back={!!to?.online && !to.imported} entry={link.from} exit={link.to} key={link.key} />
          : null}
        <Facts
          rows={[
            [t('network.panel.kind'), to?.imported ? t('network.panel.imported') : 'VLESS Reality'],
            inbound ? [t('network.panel.reaches'), inbound.host ? `${inbound.host}:${inbound.port}` : '—', true] : null,
            inbound ? [t('network.panel.handshake'), inbound.server_name, true] : null,
          ]}
        />
      </div>
    </>
  );
}

function TracePanel({ model, nameOf, onClose, onFocus, trace }: {
  model: NetModel;
  nameOf: (id: string) => string;
  onClose: () => void;
  onFocus: (focus: Focus) => void;
  trace: NetworkTrace;
}) {
  const { i18n, t } = useTranslation();
  const language = i18n.language;
  const matched = trace.matches[0];
  const set = matched ? model.sets.get(matched.set_id) : undefined;
  const icon = ruleSetIcon(set?.icon);
  const last = trace.steps.at(-1);
  const stops = [
    { id: CLIENT, name: nameOf(CLIENT), stop: false },
    ...trace.steps.map((step) => {
      const through = step.set_id ? model.sets.get(step.set_id) : undefined;
      const hop = step.set_id
        ? <span className='flex' title={through?.name ?? step.set_id}><SetIcon className='size-3.5 flex-none text-[var(--color-text-secondary)]' icon={through?.icon} /></span>
        : <span className='text-xs text-muted-foreground'>{t('network.topology.rest')}</span>;
      return { hop, id: step.target, name: nameOf(step.target), stop: model.nodes.has(step.target) };
    }),
  ];
  let result = '—';
  if (last) result = nameOf(last.target === DIRECT && last.unit !== CLIENT ? last.unit : last.target);
  return (
    <>
      <Header onClose={onClose}>
        <icon.Icon aria-hidden='true' className='size-4 flex-none text-[var(--color-text-secondary)]' stroke={1.75} />
        <b className='min-w-0 truncate font-[family-name:var(--font-data)] text-sm font-semibold'>{trace.target}</b>
      </Header>
      <Figures
        items={[
          [t('network.trace.matched'), set?.name ?? t('network.trace.noSet')],
          [t('network.trace.hops'), trace.steps.length],
          [t('network.trace.result'), result],
        ]}
      />
      <div className='min-h-0 flex-1 overflow-y-auto pb-3'>
        <Facts
          rows={[
            matched?.line ? [t(`rules.kind.${matched.line.kind}`), matched.line.value, true] : null,
            matched?.list ? [t('rules.kind.list'), matched.list, true] : null,
            [t('network.trace.address'), trace.address ?? '—', true],
            trace.place ? [t('network.panel.place'), [placeName(trace.place.city, language), placeName(trace.place.country, language)].filter(Boolean).join(', ')] : null,
            trace.place?.organization || trace.place?.asn ? [t('network.panel.network'), <Carrier key='network' place={trace.place} />] : null,
          ]}
        />
        <Section title={t('network.panel.route')}>
          <Chain onStop={id => onFocus({ id, kind: 'node' })} stops={stops} />
        </Section>
        <p className='px-4 pt-3 text-xs text-[var(--color-text-faint)]'>{t('network.trace.resolver')}</p>
      </div>
    </>
  );
}

/** The one panel of the network window: what is in focus, beside the view on wide screens and below it on phones. */
export function NetworkPanel({ focus, model, nameOf, network, onFocus }: {
  focus: Focus;
  model: NetModel;
  /** A node's or a group's name, the client's role and direct or reject. */
  nameOf: (id: string) => string;
  network: Network | undefined;
  onFocus: (focus: Focus | null) => void;
}) {
  const close = () => onFocus(null);
  let body: ReactNode;
  if (focus.kind === 'node') {
    const node = model.nodes.get(focus.id);
    body = node ? <NodePanel model={model} node={node} onFocus={onFocus} /> : <Header onClose={close}>{null}</Header>;
  } else if (focus.kind === 'user') {
    body = <UserPanel id={focus.id} model={model} onClose={close} />;
  } else if (focus.kind === 'link') {
    body = <LinkPanel linkKey={focus.key} model={model} network={network} onClose={close} />;
  } else {
    body = <TracePanel model={model} nameOf={nameOf} onClose={close} onFocus={onFocus} trace={focus.trace} />;
  }
  return (
    <aside
      aria-label={focus.kind === 'trace' ? focus.trace.target : undefined}
      className={cn(
        'absolute z-10 flex flex-col overflow-hidden rounded-[var(--radius-window)] border border-border bg-popover shadow-[var(--shadow-popover)] dark:border-t-[var(--color-border-strong)]',
        'end-3 top-3 bottom-16 w-90 max-sm:inset-x-2 max-sm:top-auto max-sm:bottom-16 max-sm:h-[46%] max-sm:w-auto',
      )}
    >
      {body}
    </aside>
  );
}

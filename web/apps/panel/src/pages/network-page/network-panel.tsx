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
import { LatencyChart } from './latency-chart';
import { cityOf, exitOf, placeName } from './network-model';

/** A header action named by its tooltip. */
type ActionTarget = { onClick: () => void } | { to: string };

function HeaderAction({ children, label, ...props }: { children: ReactNode; label: string } & ActionTarget) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={'to' in props
          ? <Button aria-label={label} nativeButton={false} render={<Link to={props.to} />} size='icon-sm' variant='ghost' />
          : <Button aria-label={label} onClick={props.onClick} size='icon-sm' variant='ghost' />}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function Header({ children, onClose, open }: { children: ReactNode; onClose: () => void; open?: string }) {
  const { t } = useTranslation();
  return (
    <header className='flex h-12 flex-none items-center gap-2 ps-4 pe-2 text-base whitespace-nowrap'>
      {children}
      <span className='flex-1' />
      {open ? <HeaderAction label={t('network.panel.open')} to={open}><ArrowUpRight aria-hidden='true' /></HeaderAction> : null}
      <HeaderAction label={t('common.close')} onClick={onClose}><X aria-hidden='true' /></HeaderAction>
    </header>
  );
}

/** Three key figures under the header. */
function Figures({ items }: { items: [string, ReactNode][] }) {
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
function Facts({ rows }: { rows: ([string, ReactNode, boolean?] | null)[] }) {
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
function Rate({ direction, value }: { direction: 'download' | 'upload'; value: number }) {
  const { i18n } = useTranslation();
  return (
    <>
      <span aria-hidden='true' className={trafficDirectionText[direction]}>{direction === 'download' ? '↓ ' : '↑ '}</span>
      <span className={trafficValueText(direction, value)}>{formatRate(value, i18n.language)}</span>
    </>
  );
}

/** The entry's live traffic over a link: download, its busier way, with both ways on hover. */
function LinkTraffic({ link }: { link: NetLink }) {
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
function Latency({ link, withLoss }: { link: NetLink; withLoss?: boolean }) {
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
function Loss({ link }: { link: NetLink }) {
  const { t } = useTranslation();
  const { offline, reading } = link;
  if (offline || !reading) return '—';
  const loss = lossOf(reading);
  const faint = reading.stale ? 'text-[var(--color-text-faint)]' : undefined;
  return <span className={faint ?? (loss > 0 ? warning : undefined)} title={reading.stale ? t('network.panel.staleReading') : undefined}>{`${loss}%`}</span>;
}

function Dot({ className }: { className: string }) {
  return <span aria-hidden='true' className={cn('size-2 flex-none rounded-full', className)} />;
}

const nodeDot = (node: NetNode | undefined) => (node?.online === false ? 'bg-[var(--color-danger)]' : 'bg-[var(--color-success)]');

function Carrier({ place }: { place: GeoPlace | undefined }) {
  if (!place?.organization && !place?.asn) return null;
  return (
    <>
      {place.organization}
      {place.asn ? <span className='ms-2 font-[family-name:var(--font-data)] text-xs text-muted-foreground'>{`AS${place.asn}`}</span> : null}
    </>
  );
}

/** The rule sets a node or link carries, as icon and name. */
function SetChips({ model, sets }: { model: NetModel; sets: (string | null)[] }) {
  const { t } = useTranslation();
  return (
    <div className='flex flex-wrap gap-x-3.5 gap-y-1.5 px-4 py-1'>
      {sets.map((id) => {
        const set = id === null ? undefined : model.sets.get(id);
        const icon = ruleSetIcon(set?.icon);
        return (
          <span className='inline-flex min-w-0 items-center gap-1.5 text-compact' key={id ?? 'rest'}>
            <icon.Icon aria-hidden='true' className='size-[15px] flex-none text-[var(--color-text-secondary)]' stroke={1.75} />
            <span className='truncate'>{set?.name ?? t('rules.rest')}</span>
          </span>
        );
      })}
    </div>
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
        {node.entry ? <Section title={t('network.panel.entry')}><p className='px-4 py-1 text-compact text-muted-foreground'>{t('network.panel.entryDetail')}</p></Section> : null}
        {node.exitSets.length > 0
          ? <Section count={node.exitSets.length} title={t('network.panel.leaving')}><SetChips model={model} sets={node.exitSets} /></Section>
          : null}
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
                          {link.offline || link.reading ? <Latency link={link} withLoss /> : t('network.panel.setCount', { count: link.sets.length })}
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
        <Section count={link.sets.length} title={t('network.panel.carries')}><SetChips model={model} sets={link.sets} /></Section>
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

function TracePanel({ model, onClose, onFocus, trace }: {
  model: NetModel;
  onClose: () => void;
  onFocus: (focus: Focus) => void;
  trace: NetworkTrace;
}) {
  const { i18n, t } = useTranslation();
  const language = i18n.language;
  const set = trace.match.set_id ? model.sets.get(trace.match.set_id) : undefined;
  const icon = ruleSetIcon(set?.icon);
  const target = trace.match.target;
  const handled = target.kind === 'direct' || target.kind === 'block';
  const exits = [...new Set(trace.ways.map(way => exitOf(way.entry_node_id, way.route)).filter(each => each !== null))];
  let result: ReactNode = exits.length === 1 ? model.nodes.get(exits[0]!)?.name ?? exits[0] : exits.length;
  if (exits.length === 0) result = '—';
  if (handled && trace.ways.every(way => way.route.kind === 'client')) {
    result = t(target.kind === 'block' ? 'network.trace.blocked' : 'network.trace.direct');
  }
  const line = trace.match.line;
  return (
    <>
      <Header onClose={onClose}>
        <icon.Icon aria-hidden='true' className='size-4 flex-none text-[var(--color-text-secondary)]' stroke={1.75} />
        <b className='min-w-0 truncate font-[family-name:var(--font-data)] text-sm font-semibold'>{trace.target}</b>
      </Header>
      <Figures
        items={[
          [t('network.trace.matched'), set?.name ?? t('rules.rest')],
          [t('network.trace.entries'), trace.ways.length],
          [t(exits.length > 1 ? 'network.trace.exits' : 'network.trace.result'), result],
        ]}
      />
      <div className='min-h-0 flex-1 overflow-y-auto pb-3'>
        <Facts
          rows={[
            line ? [t(`rules.kind.${line.kind}`), line.value, true] : [t('network.trace.why'), t('network.trace.noSet')],
            [t('network.trace.address'), trace.address ?? '—', true],
            trace.match.list ? [t('rules.kind.list'), trace.match.list, true] : null,
            trace.place ? [t('network.panel.place'), [placeName(trace.place.city, language), placeName(trace.place.country, language)].filter(Boolean).join(', ')] : null,
            trace.place?.organization || trace.place?.asn ? [t('network.panel.network'), <Carrier key='network' place={trace.place} />] : null,
          ]}
        />
        <Section count={trace.ways.length} title={t('network.trace.ways')}>
          <ol className='space-y-3 px-4 pt-1'>
            {trace.ways.map((way) => {
              const entry = model.nodes.get(way.entry_node_id);
              const exit = exitOf(way.entry_node_id, way.route);
              const out = exit ? model.nodes.get(exit) : undefined;
              let says = t('network.trace.leavesEntry');
              if (way.route.kind === 'client') {
                says = t(target.kind === 'block' ? 'network.trace.clientBlocks' : 'network.trace.clientDirect');
              } else if (way.route.kind === 'unreachable') {
                says = t(`rules.way.unreachable.${way.route.problem ?? 'address_unavailable'}`, { node: model.nodes.get(way.route.node_id ?? '')?.name ?? way.route.node_id });
              } else if (exit && exit !== way.entry_node_id) {
                says = t(way.route.backup ? 'network.trace.backupTo' : 'network.trace.sendsTo', { node: out?.name ?? exit });
              }
              return (
                <li className='grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2 text-compact' key={way.entry_node_id}>
                  <Dot className={cn('mt-1.5', nodeDot(entry))} />
                  <button className='w-fit max-w-full cursor-pointer truncate text-start font-medium outline-none hover:underline focus-visible:underline' onClick={() => onFocus({ id: way.entry_node_id, kind: 'node' })} type='button'>
                    {entry?.name ?? way.entry_node_id}
                  </button>
                  <span />
                  <span className={cn('text-xs/[18px]', way.route.kind === 'unreachable' ? 'text-[var(--color-warning-text)]' : 'text-muted-foreground')}>{says}</span>
                </li>
              );
            })}
          </ol>
        </Section>
        <p className='px-4 pt-3 text-xs text-[var(--color-text-faint)]'>{t('network.trace.resolver')}</p>
      </div>
    </>
  );
}

/** The one panel of the network window: what is in focus, beside the view on wide screens and below it on phones. */
export function NetworkPanel({ focus, model, network, onFocus }: {
  focus: Focus;
  model: NetModel;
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
    body = <TracePanel model={model} onClose={close} onFocus={onFocus} trace={focus.trace} />;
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

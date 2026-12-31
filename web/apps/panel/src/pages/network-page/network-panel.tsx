import type { ReactNode, Ref } from 'react';

import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { formatBytes } from '@shared/lib/telemetry-format';
import { formatDateTime, formatRelativeTime } from '@shared/lib/format-time';
import { AppWindow, ArrowLeft, ArrowRight, Clock, Download, Globe, Hash, LogIn, Shapes, ShieldCheck } from 'lucide-react';

import type { Network } from '@/api/api-client';

import { queries } from '@/api/queries';
import { useClock } from '@/hooks/use-clock';
import { LiveRate } from '@/components/live-rate';
import { nodeRates } from '@/utils/fleet-summary';
import { useApiClient } from '@/api/api-client-context';

import type { RoutingGraph } from './routing-graph';
import type { Focus, NetLink, NetModel, NetNode, NetUser } from './network-model';

import { StateMark } from './map-mark';
import { LinkRoute } from './link-route';
import { placeOf } from './network-model';
import { byNeed } from './use-link-state';
import { TracePanel } from './trace-panel';
import { ProxyIcon } from './routing-icons';
import { LatencyChart } from './latency-chart';
import { NodeDetails, NodeHead } from './node-parts';
import { faint, panelRow, rowClass } from './panel-text';
import { LinkEnd, LinkHead, LinkHeadline } from './link-parts';
import { CarrierDetail, Detail, Details, Headline, Name, Panel, PanelBody, PanelHead, Part } from './panel-parts';

function NodePanel({ model, node, onFocus }: {
  model: NetModel;
  node: NetNode;
  onFocus: (focus: Focus | null) => void;
}) {
  const { t } = useTranslation();
  const { imported, online, pool, status } = node;
  const links = model.links.filter(link => link.from === node.id || link.to === node.id).sort(byNeed);
  const inbounds = [...model.inbounds.values()].filter(entry => entry.origin.node_id === node.id);
  const rates = status && online ? nodeRates(status) : undefined;
  return (
    <>
      <NodeHead node={node} onClose={() => onFocus(null)} />
      {rates
        ? (
            <Headline end={t('fleet.pane.connections', { count: status?.metrics.live_sample?.active_connections ?? 0 })}>
              <LiveRate direction='download' value={rates.download} />
              <LiveRate direction='upload' value={rates.upload} />
            </Headline>
          )
        : null}
      <PanelBody rows={links.length + inbounds.length > 0}>
        <NodeDetails
          className={rates ? 'pt-1' : 'pt-2'}
          imported={pool && { protocol: pool.protocol, source: pool.origin.source_name ?? '' }}
          node={node}
        />
        {inbounds.length > 0 && (
          <Part end={inbounds.length} title={t('network.topology.kind.inbound')}>
            <div className='px-1'>
              {inbounds.map(entry => (
                <div className={`grid h-8 items-center text-compact ${panelRow}`} key={entry.id} title={entry.display_name}>
                  <ProxyIcon manual />
                  <Name>{entry.display_name}</Name>
                  <span className='text-xs text-muted-foreground'>{entry.protocol}</span>
                </div>
              ))}
            </div>
          </Part>
        )}
        {links.length > 0
          ? (
              <Part end={links.length} title={t('network.panel.links')}>
                <div className='px-1'>
                  {links.map((link) => {
                    const outward = link.from === node.id;
                    const Way = outward ? ArrowRight : ArrowLeft;
                    return (
                      <button className={`${rowClass} ${panelRow}`} key={link.key} onClick={() => onFocus({ key: link.key, kind: 'link', whole: true })} type='button'>
                        <Way aria-label={t(outward ? 'network.panel.to' : 'network.panel.from')} className='size-3.5 justify-self-center text-muted-foreground' />
                        <Name>{model.nodes.get(outward ? link.to : link.from)!.name}</Name>
                        <span className='text-xs text-[var(--color-text-secondary)] tabular-nums'>
                          {/* That it is away itself its head has said. */}
                          {online || imported ? <LinkEnd link={link} /> : <span className={faint}>—</span>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </Part>
            )
          : null}
      </PanelBody>
    </>
  );
}

function UserPanel({ onClose, user }: { onClose: () => void; user: NetUser }) {
  const { i18n, t } = useTranslation();
  const language = i18n.language;
  const now = useClock();
  const { address, key, place } = user;
  return (
    <>
      <PanelHead
        address={address}
        mark={<StateMark tone='user' />}
        onClose={onClose}
        place={place ? placeOf(place, language) : null}
        state={t('network.map.user')}
        title={key.label}
      />
      <PanelBody>
        <Details className='pt-2'>
          <Detail icon={Clock} label={t('network.panel.lastDownload')}>
            <span title={formatDateTime(key.last_used_at, language)}>
              {formatRelativeTime(key.last_used_at, language, now)}
            </span>
          </Detail>
          <Detail icon={Hash} label={t('network.panel.downloads')}>{t('network.panel.downloadCount', { count: key.successful_request_count })}</Detail>
          <Detail icon={Download} label={t('network.panel.served')}>{formatBytes(key.bytes_served, language)}</Detail>
          <Detail icon={AppWindow} label={t('network.panel.client')}>{key.last_client ?? '—'}</Detail>
          <Detail copy={address} data icon={Globe} label={t('network.panel.sourceAddress')}>{address}</Detail>
          <CarrierDetail place={place} />
        </Details>
      </PanelBody>
    </>
  );
}

function LinkPanel({ link, model, network, onClose }: {
  link: NetLink;
  model: NetModel;
  network: Network | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useApiClient();
  // The history is read only for a link its entry measures, and again with every few of its rounds.
  const history = useQuery({
    ...queries.networkProbeHistory(client, link.from, link.to),
    enabled: link.reading !== undefined,
    refetchInterval: 60_000,
  });
  const [from, to] = [model.nodes.get(link.from)!, model.nodes.get(link.to)!];
  const inbound = network?.inbounds.find(each => each.node_id === link.to);
  const host = inbound?.host.includes(':') ? `[${inbound.host}]` : inbound?.host;
  const reaches = inbound && host ? `${host}:${inbound.advertised_port || inbound.port}` : undefined;
  return (
    <>
      <LinkHead from={from.name} link={link} model={model} onClose={onClose} to={to.name} />
      <LinkHeadline link={link} />
      <PanelBody>
        {link.problem
          ? <p className='px-4 pt-2 text-compact text-[var(--color-text-secondary)]'>{t(`network.problem.${link.problem}`, { from: from.name, node: to.name })}</p>
          : null}
        {!link.preview && history.data ? <LatencyChart history={history.data} label={t('network.panel.history')} now={history.dataUpdatedAt} /> : null}
        {/* It has its room while it is read, so nothing moves as it arrives. */}
        {history.isPending && link.reading?.roundTripMs !== undefined ? <div className='h-21' /> : null}
        <Details className='pt-2'>
          <Detail icon={Shapes} label={t('network.panel.kind')}>{to.imported ? t('network.panel.imported') : inbound?.protocol === 'shadowsocks' ? 'Shadowsocks 2022' : 'VLESS REALITY'}</Detail>
          {inbound ? <Detail copy={reaches} data={reaches !== undefined} icon={LogIn} label={t('network.panel.reaches')}>{reaches ?? '—'}</Detail> : null}
          {inbound?.protocol === 'vless' ? <Detail data icon={ShieldCheck} label={t('network.panel.handshake')}>{inbound.server_name}</Detail> : null}
        </Details>
        {from.online && !link.preview && (
          <LinkRoute back={to.online && !to.imported} entry={link.from} exit={link.to} />
        )}
      </PanelBody>
    </>
  );
}

/**
 * The map's panel: what is in focus, beside the view on wide screens and
 * below it on phones. It is as tall as what it holds and scrolls once that
 * would reach the bars at the bottom.
 */
export function NetworkPanel({ focus, graph, model, nameOf, network, onFocus, ref }: {
  /** What it shows, which the model has: the page lets go of what is gone. */
  focus: Exclude<Focus, { kind: 'selection' }>;
  model: NetModel;
  /** A node's or a group's name, the client's role and direct or reject. */
  nameOf: (id: string) => string;
  network: Network | undefined;
  onFocus: (focus: Focus | null) => void;
  ref: Ref<HTMLElement>;
  graph: RoutingGraph | null;
}) {
  const close = () => onFocus(null);
  // What it shows starts at its top, whatever it showed before.
  let body: ReactNode;
  let name: string;
  if (focus.kind === 'node') {
    const node = model.nodes.get(focus.id)!;
    name = node.name;
    body = <NodePanel key={node.id} model={model} node={node} onFocus={onFocus} />;
  } else if (focus.kind === 'user') {
    const user = model.users.find(each => each.id === focus.id)!;
    name = user.key.label;
    body = <UserPanel key={user.id} onClose={close} user={user} />;
  } else if (focus.kind === 'link') {
    const link = model.links.find(each => each.key === focus.key)!;
    name = `${model.nodes.get(link.from)?.name} → ${model.nodes.get(link.to)?.name}`;
    body = <LinkPanel key={link.key} link={link} model={model} network={network} onClose={close} />;
  } else {
    const { trace } = focus;
    name = trace.target;
    body = (
      <TracePanel
        hops={trace.steps.map(step => ({ from: step.unit, set: step.set_id, to: step.target }))}
        key={trace.target}
        model={model}
        nameOf={nameOf}
        onClose={close}
        onStop={id => onFocus({ id, kind: 'node' })}
        opens={id => model.nodes.has(id)}
        splits={unit => !!graph?.ruled(unit).length}
        trace={trace}
      />
    );
  }
  return (
    <Panel
      aria-label={name}
      // A legend with a row of its own leaves it less; in a window too short for both it covers the bars.
      className='max-h-[min(calc(100%-76px),512px)] group-has-data-[level=2]/map:max-h-[min(calc(100%-124px),512px)] max-sm:max-h-[46%]! max-sm:group-has-data-[level=3]/map:bottom-[70px] sm:[@media(max-height:500px)]:max-h-[calc(100%-24px)]!'
      // A double click on the map ends on the panel it opened; its second click opens nothing here either.
      onClickCapture={(event) => {
        if (event.detail < 2) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      ref={ref}
      tabIndex={-1}
    >
      {body}
    </Panel>
  );
}

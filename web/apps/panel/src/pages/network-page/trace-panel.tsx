import type { ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { Filter, Layers2, Waypoints } from 'lucide-react';

import type { NetworkTrace } from '@/api/api-client';

import type { NetModel } from './network-model';

import { StateMark } from './map-mark';
import { useNodeState } from './use-node-state';
import { cityOf, placeOf } from './network-model';
import { panelRow, rowClass, toneText } from './panel-text';
import { ArrowIcon, ProxyIcon, SetIcon } from './routing-icons';
import { CLIENT, DIRECT, isGroupID, REJECT } from './routing-graph';
import { CarrierDetail, Detail, Details, Name, PanelBody, PanelHead } from './panel-parts';

/** Where a unit sends traffic on, and the rule set that decides it there; without one it is the rest of it. */
export interface Hop {
  to: string;
  from: string;
  set?: string;
}

interface Way {
  model: NetModel;
  hops: readonly Hop[];
  onStop: (id: string) => void;
  /** A node's or a group's name, the client's role and direct or reject. */
  nameOf: (id: string) => string;
  /** Whether a stop has a panel of its own. */
  opens: (id: string) => boolean;
  /** Whether a unit sends some rule set its own way: one that does not sends all its traffic along, not the rest. */
  splits: (unit: string) => boolean;
}

/** The way traffic takes from the client to where it leaves, stop by stop, with what decides each hop between them. */
export function RouteChain({ hops, model, nameOf, onStop, opens, splits }: Way) {
  const { i18n, t } = useTranslation();
  const stateOf = useNodeState();
  // The last node sends it out itself, which its line says; to refuse it is a stop of its own.
  const ways = hops.filter(hop => hop.to !== DIRECT || hop.from === CLIENT);
  const stops = [CLIENT, ...ways.map(hop => hop.to)];
  const markOf = (id: string): ReactNode => {
    if (id === DIRECT || id === REJECT) return <ArrowIcon kind={id} />;
    if (isGroupID(id)) return <Layers2 aria-hidden='true' />;
    const node = model.nodes.get(id);
    const manual = model.inbounds.has(id);
    if (manual || node?.imported) return <ProxyIcon manual={manual} />;
    return <StateMark className='size-3!' tone={id === CLIENT ? 'user' : node ? stateOf(node).tone : 'imported'} />;
  };
  return (
    <ol className='px-1 pt-3'>
      {stops.map((id, index) => {
        const hop = index > 0 ? ways[index - 1] : undefined;
        const set = hop?.set ? model.sets.get(hop.set) : undefined;
        const last = hop !== undefined && index === stops.length - 1;
        const className = cn(rowClass, panelRow, last && 'font-semibold', id === REJECT && toneText.down);
        const face = (
          <>
            <span className='flex justify-self-center text-[var(--color-text-secondary)] [&_svg]:size-3.5'>{markOf(id)}</span>
            <Name>{nameOf(id)}</Name>
            <span className='flex gap-2 text-xs font-normal text-muted-foreground'>
              {cityOf(model.nodes.get(id)?.place, i18n.language)}
              {last && id !== REJECT ? <b className='font-semibold text-foreground'>{t('network.trace.result')}</b> : null}
            </span>
          </>
        );
        return (
          <li key={id}>
            {hop
              ? (
                  <div className={cn('grid h-6 items-center text-xs text-muted-foreground', panelRow)}>
                    <i aria-hidden='true' className='-my-[7px] h-[38px] w-px justify-self-center bg-[var(--color-border-strong)] pointer-coarse:-my-[13px] pointer-coarse:h-[50px]' />
                    <span className='flex min-w-0 items-center gap-1.5'>
                      {hop.set ? <SetIcon className='size-3.5 flex-none text-[var(--color-text-secondary)]' icon={set?.icon} /> : null}
                      <span className='truncate'>{hop.set ? set?.name ?? hop.set : t(splits(hop.from) ? 'network.topology.restTraffic' : 'network.topology.allTraffic')}</span>
                    </span>
                  </div>
                )
              : null}
            {opens(id)
              ? <button className={className} onClick={() => onStop(id)} type='button'>{face}</button>
              : <div className={cn(className, 'cursor-auto hover:bg-transparent')}>{face}</div>}
          </li>
        );
      })}
    </ol>
  );
}

/** A traced address: the way its traffic takes, then the rule that decided it and whose network it is in. */
export function TracePanel({ onClose, trace, ...way }: Way & { onClose: () => void; trace: NetworkTrace }) {
  const { i18n, t } = useTranslation();
  const matched = trace.matches[0];
  return (
    <>
      <PanelHead
        address={trace.address}
        copy={trace.address ? { label: t('network.trace.address'), value: trace.address } : undefined}
        mark={<StateMark tone='site' />}
        onClose={onClose}
        place={trace.place && placeOf(trace.place, i18n.language)}
        state={trace.address ?? t('network.legend.destination')}
        title={trace.target}
      />
      <PanelBody rows={way.hops.some(hop => way.opens(hop.to))}>
        <RouteChain {...way} />
        <Details className='mt-2 border-t border-border pt-2'>
          <Detail icon={Filter} label={t('network.trace.matched')}>
            {matched ? way.model.sets.get(matched.set_id)?.name ?? matched.set_id : t('network.trace.noSet')}
          </Detail>
          {matched?.line ? <Detail data icon={Waypoints} label={t(`rules.kind.${matched.line.kind}`)}>{matched.line.value}</Detail> : null}
          {matched?.list ? <Detail data icon={Waypoints} label={t('rules.kind.list')}>{matched.list}</Detail> : null}
          <CarrierDetail place={trace.place} />
        </Details>
      </PanelBody>
    </>
  );
}

import { useTranslation } from 'react-i18next';

import type { NetLink, NetModel } from './network-model';
import type { Line, Place, RoutingGraph } from './routing-graph';

import { cityOf } from './network-model';
import { CLIENT, DIRECT, REJECT, stubOf } from './routing-graph';

/** The colour each kind of place takes, set where a card, a stub or a library row reads it. */
export const kindColor = {
  client: '[--k:var(--color-network-user)]',
  direct: '[--k:var(--color-node-direct)]',
  group: '[--k:var(--primary)]',
  imported: '[--k:var(--color-node-imported)]',
  reject: '[--k:var(--color-node-reject)]',
} as const;

/** Omit the generated host prefix where the host is already shown. Keep custom names intact. */
export function inboundTitle(model: NetModel, id: string, name: string): string {
  const inbound = model.inbounds.get(id);
  return inbound && name === `${inbound.origin.node_name} · ${inbound.origin_name}` ? inbound.origin_name : name;
}

/** A place's name as the sheet shows it: the client by its role. */
export function usePlaceName() {
  const { t } = useTranslation();
  return (graph: RoutingGraph, id: string): string => {
    if (id === CLIENT) return t('network.topology.kind.client');
    const end = stubOf(id)?.end ?? id;
    if (end === DIRECT) return t('network.topology.kind.direct');
    if (end === REJECT) return t('network.topology.kind.reject');
    return graph.nameOf(id);
  };
}

/** The rules and fallback carried by a line in either view. */
export function useLineName(model: NetModel) {
  const { t } = useTranslation();
  return (line: Line) => {
    const names = line.sets.map(set => model.sets.get(set)?.name ?? set);
    if (line.rest) names.push(t(line.count === 1 && !names.length ? 'network.topology.allTraffic' : 'network.topology.restTraffic'));
    return names.join(t('common.listSeparator'));
  };
}

/** The second line of a card: how many users, how a group picks, or where a node is. */
export function usePlaceMeta() {
  const { i18n, t } = useTranslation();
  return (model: NetModel, place: Place): string => {
    if (place.issue) return t(`network.canvas.${place.issue}`);
    if (place.kind === 'client') return t('network.topology.users', { count: model.users.length });
    if (place.kind === 'group') return t(`network.topology.mode.${place.group!.mode}`);
    const node = model.nodes.get(place.id);
    if (place.kind === 'fleet' && !node?.online) return t('network.legend.offline');
    if (place.relayOnly) return t('network.topology.relayOnly');
    if (place.host) return [place.protocol, model.nodes.get(place.host)?.name].filter(Boolean).join(' · ');
    if (place.kind === 'imported') return cityOf(node?.place, i18n.language) || (place.protocol ?? '');
    return cityOf(node?.place, i18n.language);
  };
}

/** The model links a line stands for: a group's line carries its members'. */
export function linksOf(graph: RoutingGraph, model: NetModel, line: Line): NetLink[] {
  if (stubOf(line.to)) return [];
  const from = graph.group(line.unit)?.members ?? [line.unit];
  const to = graph.group(line.to)?.members ?? [line.to];
  return model.links.filter(link => from.includes(link.from) && to.includes(link.to));
}

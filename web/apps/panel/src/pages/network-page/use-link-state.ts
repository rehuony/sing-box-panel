import { useTranslation } from 'react-i18next';

import type { NetLink, NetModel } from './network-model';

import { faint, warning } from './panel-text';

export const latencyText = (ms: number) => (ms < 10 ? ms.toFixed(1) : String(Math.round(ms)));

/** The share of the entry's connections that did not open, in whole percent. */
export function lossOf({ reading }: NetLink): number {
  return reading ? Math.round(((reading.sent - reading.received) / reading.sent) * 100) : 0;
}

/** Those that need a look first, then the slowest, and last what has no time. */
export function byNeed(a: NetLink, b: NetLink): number {
  const rank = (link: NetLink) => (link.broken ? 0 : link.reading?.roundTripMs === undefined ? 2 : 1);
  return rank(a) - rank(b) || (b.reading?.roundTripMs ?? 0) - (a.reading?.roundTripMs ?? 0);
}

/** What a link's state says, and in which colour where something is wrong. */
interface LinkState {
  text?: string;
  color?: string;
}

/** Tells how a link is: which end is away, that nothing opens, or how much is lost. */
export function useLinkState(model: NetModel): (link: NetLink) => LinkState {
  const { t } = useTranslation();
  return (link) => {
    const { from, offline, problem, reading, to } = link;
    if (link.preview) return { text: t('network.map.newLink') };
    if (offline) {
      const away = [from, to].map(id => model.nodes.get(id)!).find(node => !node.online);
      return { color: warning, text: t('network.panel.away', { name: away?.name }) };
    }
    if (problem) return { color: warning, text: t('network.legend.broken') };
    if (!reading) return {};
    // The entry has not measured again for a while: what it says is old, not a warning.
    const color = reading.stale ? faint : warning;
    if (reading.received === 0) return { color, text: t('network.panel.unreachable') };
    if (reading.proxyTCP === false || reading.proxyUDP === false) return { color, text: t('network.panel.proxyFailed') };
    const loss = lossOf(link);
    if (loss > 0) return { color, text: t('network.panel.lossOf', { percent: loss }) };
    if (reading.stale) return { color: faint, text: t('network.panel.staleReading') };
    return { text: t(reading.proxyTCP && reading.proxyUDP ? 'network.panel.proxyPassed' : 'network.panel.portOpen') };
  };
}

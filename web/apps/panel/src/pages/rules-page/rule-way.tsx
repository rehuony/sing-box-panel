import { Fragment } from 'react';
import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';

import type { Way } from './rule-ways';
import type { TargetNodes } from './target-nodes';

function Stop({ at = false, name, note, warn = false }: { name: string; note: string; at?: boolean; warn?: boolean }) {
  return (
    <span className='flex-none whitespace-nowrap'>
      <span className='block truncate text-compact leading-5 font-medium'>{name}</span>
      <span className={cn('block text-xs leading-4', warn ? 'text-[var(--color-warning-text)]' : at ? 'text-foreground' : 'text-[var(--color-text-faint)]')}>{note}</span>
    </span>
  );
}

function Leg() {
  return <span aria-hidden='true' className='mx-2 mt-2.5 h-px max-w-32 min-w-8 flex-1 bg-[var(--color-border-strong)]' />;
}

/**
 * The way one entry's traffic goes, stop by stop: the client, the entry that
 * decides, the node it leaves at and the internet; traffic the client keeps
 * stops at the client.
 */
export function RuleWay({ entry, nodes, way }: { way: Way; entry: string | undefined; nodes: TargetNodes }) {
  const { t } = useTranslation();
  const name = (id: string | undefined) => (id && nodes.byID.get(id)?.name) || '—';
  const stops: { key: string; name: string; note: string; at?: boolean; warn?: boolean }[] = [];
  const client = t('rules.way.client');
  const internet = t('rules.way.internet');
  if (way.kind === 'block') {
    stops.push({ key: 'client', name: client, note: t('rules.way.blocks'), at: true });
  } else if (way.kind === 'direct') {
    stops.push(
      { key: 'client', name: client, note: t('rules.way.direct'), at: true },
      { key: 'internet', name: internet, note: t('rules.way.outside') },
    );
  } else {
    stops.push({ key: 'client', name: client, note: t('rules.way.handsOver') });
    if (entry === undefined) {
      stops.push({ key: 'entry', name: '—', note: t('rules.way.noEntry'), warn: true });
    } else if (way.kind === 'node') {
      stops.push(
        { key: 'entry', name: name(entry), note: t('rules.way.sendsOn'), at: true },
        { key: 'exit', name: name(way.node), note: t(way.backup ? 'rules.way.leavesBackup' : 'rules.way.leaves'), warn: way.backup },
        { key: 'internet', name: internet, note: '' },
      );
    } else {
      stops.push(
        way.kind === 'unreachable'
          ? {
              key: 'entry',
              name: name(entry),
              note: t(`rules.way.unreachable.${way.problem ?? 'address_unavailable'}`, { node: name(way.node) }),
              warn: true,
            }
          : { key: 'entry', name: name(entry), note: t('rules.way.leavesEntry'), at: true },
        { key: 'internet', name: internet, note: '' },
      );
    }
  }
  return (
    <div aria-label={t('rules.way.label', { entry: name(entry) })} className='flex flex-none items-start overflow-x-auto border-b px-4 py-3 [scrollbar-width:none]' role='group'>
      {stops.map(({ key, ...stop }, index) => (
        <Fragment key={key}>
          {index > 0 ? <Leg /> : null}
          <Stop {...stop} />
        </Fragment>
      ))}
    </div>
  );
}

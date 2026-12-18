import type { ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { Ban, MoveUpRight, Zap } from 'lucide-react';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger } from '@shared/components/ui/select';

import type { RuleTarget } from '@/api/api-client';

import type { TargetNode, TargetNodes } from './target-nodes';

const NONE = 'none';
const dataFace = 'font-[family-name:var(--font-data)]';

const kindIcons = { auto: Zap, direct: MoveUpRight, block: Ban } as const;

/** A target's face: the icon and name of a kind, or the node's name in the data face. */
export function TargetFace({ nodes, target }: { target: RuleTarget; nodes: TargetNodes }) {
  const { t } = useTranslation();
  if (target.kind !== 'node') {
    const Icon = kindIcons[target.kind];
    return (
      <span className='flex min-w-0 items-center gap-1.5'>
        <Icon aria-hidden='true' className='size-3.5 flex-none text-[var(--color-text-secondary)]' />
        <span className='truncate'>{t(`rules.target.${target.kind}`)}</span>
      </span>
    );
  }
  const node = nodes.byID.get(target.node_id ?? '');
  return <span className={cn('truncate', dataFace)}>{node?.name ?? '—'}</span>;
}

function nodeItems(nodes: TargetNodes, t: (key: string) => string, exclude?: string): ReactNode {
  const group = (label: string, list: TargetNode[]) => list.length > 0
    ? (
        <SelectGroup>
          <SelectLabel>{label}</SelectLabel>
          {list.filter(node => node.id !== exclude).map(node => (
            <SelectItem key={node.id} value={`node:${node.id}`}>
              <span className={cn('min-w-0 flex-1 truncate', dataFace)}>{node.name}</span>
              {node.detail ? <span className={cn('flex-none text-xs text-[var(--color-text-faint)]', dataFace)}>{node.detail}</span> : null}
            </SelectItem>
          ))}
        </SelectGroup>
      )
    : null;
  return (
    <>
      {group(t('rules.target.own'), nodes.own)}
      {group(t('rules.target.imported'), nodes.imported)}
    </>
  );
}

const trigger = 'h-(--control-height-sm) w-full min-w-0 justify-between gap-1.5 rounded-[var(--radius-control)] border-transparent bg-transparent px-2 text-compact hover:bg-[var(--color-hover)] data-popup-open:bg-[var(--color-hover)] md:text-compact dark:bg-transparent';

/**
 * Where a set's traffic goes: out of the entry the client picked, straight
 * from the client, nowhere, or out of one node, the fleet's first. Picking
 * another kind drops the backup.
 */
export function RuleTargetSelect({ boxed = false, entryOnly = false, label, nodes, onChange, value }: {
  value: RuleTarget;
  nodes: TargetNodes;
  label: string;
  /** A field's border, for the set's own pane; in a list row the trigger is flat. */
  boxed?: boolean;
  /** Offers only leaving at the entry or at a node, as for one entry's exception. */
  entryOnly?: boolean;
  onChange: (target: RuleTarget) => void;
}) {
  const { t } = useTranslation();
  const encoded = value.kind === 'node' ? `node:${value.node_id ?? ''}` : value.kind;
  return (
    <Select<string>
      onValueChange={(next) => {
        if (next === null || next === encoded) return;
        if (next.startsWith('node:')) {
          const node = next.slice('node:'.length);
          onChange({ kind: 'node', node_id: node, ...(value.backup_node_id && value.backup_node_id !== node ? { backup_node_id: value.backup_node_id } : {}) });
        } else {
          onChange({ kind: next as Exclude<RuleTarget['kind'], 'node'> });
        }
      }}
      value={encoded}
    >
      <SelectTrigger aria-label={label} className={boxed ? 'w-full min-w-0 justify-between' : trigger}>
        <TargetFace nodes={nodes} target={value} />
      </SelectTrigger>
      <SelectContent align='end' className='min-w-56'>
        <SelectGroup>
          {(entryOnly ? ['auto'] as const : ['auto', 'direct', 'block'] as const).map((kind) => {
            const Icon = kindIcons[kind];
            return (
              <SelectItem key={kind} value={kind}>
                <Icon aria-hidden='true' className='text-[var(--color-text-secondary)]' />
                {t(`rules.target.${kind}`)}
              </SelectItem>
            );
          })}
        </SelectGroup>
        {nodes.own.length + nodes.imported.length > 0 ? <SelectSeparator /> : null}
        {nodeItems(nodes, t)}
      </SelectContent>
    </Select>
  );
}

/** The node an entry turns to when it has no way to the target node; none by default. */
export function BackupSelect({ label, nodes, onChange, value }: {
  value: RuleTarget;
  nodes: TargetNodes;
  label: string;
  onChange: (target: RuleTarget) => void;
}) {
  const { t } = useTranslation();
  const backup = value.backup_node_id ?? '';
  return (
    <Select<string>
      onValueChange={(next) => {
        if (next === null) return;
        const { backup_node_id: _dropped, ...rest } = value;
        onChange(next === NONE ? rest : { ...rest, backup_node_id: next.slice('node:'.length) });
      }}
      value={backup ? `node:${backup}` : NONE}
    >
      <SelectTrigger aria-label={label} className='w-full min-w-0 justify-between'>
        {backup
          ? <span className={cn('truncate', dataFace)}>{nodes.byID.get(backup)?.name ?? '—'}</span>
          : <span className='truncate text-[var(--color-text-secondary)]'>{t('rules.backupNone')}</span>}
      </SelectTrigger>
      <SelectContent align='end' className='min-w-56'>
        <SelectGroup>
          <SelectItem value={NONE}>{t('rules.backupNone')}</SelectItem>
        </SelectGroup>
        <SelectSeparator />
        {nodeItems(nodes, t, value.node_id)}
      </SelectContent>
    </Select>
  );
}

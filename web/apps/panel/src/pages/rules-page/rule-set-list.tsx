import { Globe } from 'lucide-react';
import { cn } from '@shared/lib/utils';
import { CSS } from '@dnd-kit/utilities';
import { useTranslation } from 'react-i18next';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';

import type { RuleTarget } from '@/api/api-client';

import { ruleSetIcon } from '@/constants/rule-set-icons';
import { SortContext, SortGrip } from '@/components/sortable';
import { usePrefersReducedMotion } from '@/hooks/use-prefers-reduced-motion';
import { SubscriptionContentState } from '@/components/subscription-content-state';

import type { TargetNodes } from './target-nodes';
import type { DraftSet } from './use-rules-draft';

import { RuleTargetSelect } from './rule-target-select';

/** A row's columns: the grip, the set and its count, then where it goes. */
const rowGrid = 'grid grid-cols-[1.75rem_minmax(0,1fr)_minmax(0,9.5rem)] items-center gap-x-1 px-1.5';
const countFace = 'font-[family-name:var(--font-data)] text-xs text-[var(--color-text-faint)] tabular-nums';

type Trouble = 'unreachable' | 'backup' | null;

/** The count a set shows: its own lines, and the entries of the lists it names as last downloaded. */
export type SetSize = (set: DraftSet) => number;

function SetRow({ current, dimmed, nodes, onPick, onTarget, problem, set, size, sortable }: {
  set: DraftSet;
  problem: Trouble;
  current: boolean;
  dimmed: boolean;
  sortable: boolean;
  nodes: TargetNodes;
  size: number;
  onPick: () => void;
  onTarget: (target: RuleTarget) => void;
}) {
  const { t } = useTranslation();
  const reducedMotion = usePrefersReducedMotion();
  const { attributes, isDragging, listeners, setActivatorNodeRef, setNodeRef, transform, transition }
    = useSortable({ id: set.key, disabled: !sortable });
  const icon = ruleSetIcon(set.icon);
  return (
    <li
      className={cn(rowGrid, 'h-10 border-b transition-opacity last:border-b-0', current && 'bg-accent', dimmed && 'opacity-45', isDragging && 'opacity-0')}
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition: reducedMotion ? undefined : transition }}
    >
      <SortGrip activatorRef={setActivatorNodeRef} attributes={attributes} disabled={!sortable} label={t('rules.move', { name: set.name })} listeners={listeners} />
      <button
        aria-current={current || undefined}
        className='flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] px-1.5 text-start text-sm outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)]'
        onClick={onPick}
        type='button'
      >
        <icon.Icon aria-hidden='true' className='size-4 flex-none text-[var(--color-text-secondary)]' />
        <span className='min-w-0 flex-1 truncate font-medium'>{set.name}</span>
        {problem
          ? <span className='flex-none text-xs whitespace-nowrap text-[var(--color-warning-text)]'>{t(`rules.trouble.${problem}`)}</span>
          : <span className={countFace}>{size.toLocaleString()}</span>}
      </button>
      <RuleTargetSelect label={t('rules.targetOf', { name: set.name })} nodes={nodes} onChange={onTarget} value={set.target} />
    </li>
  );
}

/**
 * The rule sets top to bottom, the order a client tests them in, each with
 * where its traffic goes, and below them where the rest goes. Outside a
 * search the sets drag into a new order by their grips.
 */
export function RuleSetList({
  current, final, hit, nodes, onFinal, onMove, onPick, onPickRest, onTarget,
  restCurrent, searching, sets, size, trouble,
}: {
  sets: DraftSet[];
  final: RuleTarget;
  current: string | null;
  /** The rest of the traffic is what a match found. */
  restCurrent: boolean;
  /** The set a match found, which every other set dims for. */
  hit: string | null;
  searching: boolean;
  nodes: TargetNodes;
  size: SetSize;
  /** What goes wrong for a set at some entry, as the panel found for the saved rules. */
  trouble: (set: DraftSet) => Trouble;
  onPick: (key: string) => void;
  onPickRest: () => void;
  onTarget: (key: string, target: RuleTarget) => void;
  onFinal: (target: RuleTarget) => void;
  onMove: (from: string, to: string) => void;
}) {
  const { t } = useTranslation();
  const hasHit = hit !== null || restCurrent;
  return (
    <section aria-label={t('rules.sets')} className='flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-surface-translucent)]'>
      <div className={cn(rowGrid, 'h-8 flex-none border-b text-xs text-[var(--color-text-secondary)]')}>
        <span />
        <span className='truncate px-1.5'>{t('rules.order')}</span>
        <span className='truncate px-2'>{t('rules.target.label')}</span>
      </div>
      {sets.length === 0
        ? <SubscriptionContentState kind={searching ? 'search' : 'rules'} title={t(searching ? 'rules.noMatch' : 'rules.empty')} />
        : (
            <ScrollArea className='min-h-0 flex-1'>
              <SortContext
                ended={t('common.orderUpdated')}
                instructions={t('common.reorderInstructions')}
                items={sets.map(set => ({ id: set.key, label: set.name }))}
                onMove={onMove}
                renderOverlay={(key) => {
                  const set = sets.find(each => each.key === key);
                  if (!set) return null;
                  const icon = ruleSetIcon(set.icon);
                  return (
                    <div className='flex h-10 w-72 items-center gap-2 rounded-[var(--radius-control)] bg-popover px-3 text-sm font-medium shadow-[var(--shadow-popover)] ring-1 ring-foreground/10'>
                      <icon.Icon aria-hidden='true' className='size-4 text-[var(--color-text-secondary)]' />
                      <span className='truncate'>{set.name}</span>
                    </div>
                  );
                }}
                strategy={verticalListSortingStrategy}
              >
                <ul>
                  {sets.map(set => (
                    <SetRow
                      current={set.key === current}
                      dimmed={hasHit && set.key !== hit}
                      key={set.key}
                      nodes={nodes}
                      onPick={() => onPick(set.key)}
                      onTarget={target => onTarget(set.key, target)}
                      problem={trouble(set)}
                      set={set}
                      size={size(set)}
                      sortable={!searching}
                    />
                  ))}
                </ul>
              </SortContext>
            </ScrollArea>
          )}
      <div className={cn(rowGrid, 'h-11 flex-none border-t', restCurrent && 'bg-accent', hasHit && !restCurrent && 'opacity-45')}>
        <span />
        <button
          aria-current={restCurrent || undefined}
          className='flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] px-1.5 text-start text-sm outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)]'
          onClick={onPickRest}
          type='button'
        >
          <Globe aria-hidden='true' className='size-4 flex-none text-[var(--color-text-secondary)]' />
          <span className='truncate font-medium'>{t('rules.rest')}</span>
        </button>
        <RuleTargetSelect label={t('rules.targetOf', { name: t('rules.rest') })} nodes={nodes} onChange={onFinal} value={final} />
      </div>
    </section>
  );
}

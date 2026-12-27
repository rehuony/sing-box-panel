import type { ComponentProps } from 'react';

import { useRef } from 'react';
import { cn } from '@shared/lib/utils';
import { CSS } from '@dnd-kit/utilities';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '@shared/lib/format-time';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { Cloud, Link2, PencilLine, RefreshCw, X } from 'lucide-react';
import { useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';

import type { RuleListStatus } from '@/api/api-client';

import { OWN } from '@/utils/rule-overlaps';
import { IconAction } from '@/components/icon-action';
import { dropSlot, SortContext, SortOverlay } from '@/components/sortable';
import { usePrefersReducedMotion } from '@/hooks/use-prefers-reduced-motion';

import { listFailure } from './list-failure';

/** A source's icon: a pencil for the set's own lines, a link for a list by address, a cloud for one by name. */
export function SourceIcon({ source }: { source: string }) {
  if (source === OWN) return <PencilLine aria-hidden='true' />;
  return /^https?:/i.test(source) ? <Link2 aria-hidden='true' /> : <Cloud aria-hidden='true' />;
}

const dataFace = 'font-[family-name:var(--font-data)]';
const columns = 'grid grid-cols-[1rem_minmax(0,1fr)_4.5rem_minmax(0,11rem)_3.75rem] items-center gap-x-3 ps-4 pe-2 @max-[36rem]/pane:grid-cols-[1rem_minmax(0,1fr)_4rem_3.75rem]';

interface RowProps {
  count: number;
  state: string;
  warn: boolean;
  source: string;
  onShow: () => void;
  refreshing: boolean;
  onRemove?: () => void;
  onRefresh?: () => void;
}

/** A source's row; one that sorts gets its drag props from {@link ListRow}. */
function SourceRow({ count, drag, onRefresh, onRemove, onShow, refreshing, source, state, warn }: RowProps & {
  drag?: { activator: Record<string, unknown>; item: ComponentProps<'li'> };
}) {
  const { t } = useTranslation();
  const own = source === OWN;
  const name = own ? t('rules.sources.own') : source;
  return (
    <li {...drag?.item} className={cn(columns, 'group/source relative h-11 border-b text-compact whitespace-nowrap', drag?.item.className)}>
      {/* The whole row shows the source's entries, and drags a list into another place. */}
      <button
        {...drag?.activator}
        aria-label={t('rules.sources.show', { source: name })}
        className='absolute inset-0 cursor-pointer touch-pan-y outline-none select-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)]'
        onClick={onShow}
        type='button'
      />
      <span className='pointer-events-none relative flex text-muted-foreground [&_svg]:size-4'><SourceIcon source={source} /></span>
      <span className={cn('pointer-events-none relative truncate', !own && dataFace)} title={name}>{name}</span>
      <span className={cn('pointer-events-none relative text-end text-muted-foreground tabular-nums', dataFace)}>{count.toLocaleString()}</span>
      <span className={cn('pointer-events-none relative truncate text-xs @max-[36rem]/pane:hidden', warn ? 'text-[var(--color-warning-text)]' : 'text-[var(--color-text-faint)]')} title={state}>{state}</span>
      <span className='relative flex justify-end'>
        {onRefresh
          ? (
              <IconAction aria-busy={refreshing || undefined} label={t('rules.sources.refresh')} onClick={onRefresh} size='icon-xs'>
                <RefreshCw aria-hidden='true' className={cn(refreshing && 'motion-safe:animate-spin')} />
              </IconAction>
            )
          : null}
        {onRemove
          ? <IconAction label={t('rules.sources.remove')} onClick={onRemove} size='icon-xs'><X aria-hidden='true' /></IconAction>
          : null}
      </span>
    </li>
  );
}

/** A list's row, which drags with the mouse or a held touch and F2 picks up. */
function ListRow(props: RowProps) {
  const { t } = useTranslation();
  const reducedMotion = usePrefersReducedMotion();
  const { attributes, isDragging, listeners, setNodeRef, transform, transition } = useSortable({ id: props.source });
  return (
    <SourceRow
      {...props}
      drag={{
        activator: { ...attributes, ...listeners, 'aria-keyshortcuts': 'F2', 'aria-roledescription': t('rules.sources.move', { source: props.source }) },
        item: {
          className: isDragging ? dropSlot : undefined,
          ref: setNodeRef,
          style: { transform: CSS.Translate.toString(transform), transition: reducedMotion ? undefined : transition },
        },
      }}
    />
  );
}

/**
 * Where a set's entries come from: its own lines, saved with the rules, then
 * each list it subscribes to with its last download, in the set's order,
 * which a list drags to change. A row shows that source's entries.
 */
export function SourceList({ lists, onMove, onRefresh, onRemove, onShow, ownCount, refreshing, statuses }: {
  lists: readonly string[];
  ownCount: number;
  statuses: ReadonlyMap<string, RuleListStatus>;
  /** The lists downloading now. */
  refreshing: ReadonlySet<string>;
  onShow: (source: string) => void;
  onMove: (from: string, to: string) => void;
  onRefresh: (source: string) => void;
  onRemove: (source: string) => void;
}) {
  const { i18n, t } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en';
  const draggedRef = useRef(false);
  function state(source: string): { text: string; warn: boolean } {
    const status = statuses.get(source);
    if (status?.last_error) return { text: t('rules.list.failed', { reason: listFailure(status.last_error, t) }), warn: true };
    if (!status?.fetched_at) return { text: t('rules.list.pending'), warn: true };
    return { text: t('rules.sources.updated', { time: formatDateTime(status.fetched_at, locale) }), warn: false };
  }
  return (
    <>
      <div className={cn(columns, 'h-8 flex-none border-y bg-[var(--color-surface-raised)] text-xs whitespace-nowrap text-[var(--color-text-faint)]')}>
        <span />
        <span>{t('rules.sources.head.source')}</span>
        <span className='text-end'>{t('rules.sources.head.count')}</span>
        <span className='@max-[36rem]/pane:hidden'>{t('rules.sources.head.state')}</span>
        <span />
      </div>
      <ScrollArea className='min-h-0 flex-1'>
        <ul
          onClickCapture={(event) => {
            if (!draggedRef.current) return;
            draggedRef.current = false;
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <SourceRow count={ownCount} onShow={() => onShow(OWN)} refreshing={false} source={OWN} state={t('rules.sources.ownState')} warn={false} />
          <SortContext
            ended={t('common.orderUpdated')}
            instructions={t('common.reorderInstructions')}
            items={lists.map(source => ({ id: source, label: source }))}
            onDraggingChange={(dragging) => {
              if (dragging) draggedRef.current = true;
              else setTimeout(() => (draggedRef.current = false));
            }}
            onMove={onMove}
            renderOverlay={source => <SortOverlay name={source} />}
            strategy={verticalListSortingStrategy}
          >
            {lists.map((source) => {
              const { text, warn } = state(source);
              return (
                <ListRow
                  count={statuses.get(source)?.entry_count ?? 0}
                  key={source}
                  onRefresh={statuses.has(source) ? () => onRefresh(source) : undefined}
                  onRemove={() => onRemove(source)}
                  onShow={() => onShow(source)}
                  refreshing={refreshing.has(source)}
                  source={source}
                  state={text}
                  warn={warn}
                />
              );
            })}
          </SortContext>
        </ul>
      </ScrollArea>
    </>
  );
}

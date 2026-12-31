import { cn } from '@shared/lib/utils';
import { CSS } from '@dnd-kit/utilities';
import { useTranslation } from 'react-i18next';
import { useLayoutEffect, useRef } from 'react';
import { useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { formatDateTime, formatShortDateTime } from '@shared/lib/format-time';
import { BookOpen, Cloud, FileDown, Plus, RefreshCw, SquarePlus } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@shared/components/ui/dropdown-menu';

import { IconAction } from '@/components/icon-action';
import { ruleSetIcon } from '@/constants/rule-set-icons';
import { dropSlot, SortContext } from '@/components/sortable';
import { usePrefersReducedMotion } from '@/hooks/use-prefers-reduced-motion';
import { Rail, RailCount, RailHeading, RailItem, RailItemOverlay } from '@/components/rail';

import type { DraftSet } from './use-rules-draft';

function SetItem({ count, current, onPick, set }: {
  set: DraftSet;
  count: number;
  current: boolean;
  onPick: () => void;
}) {
  const { t } = useTranslation();
  const reducedMotion = usePrefersReducedMotion();
  const { attributes, isDragging, listeners, node, setNodeRef, transform, transition } = useSortable({ id: set.key });
  const icon = ruleSetIcon(set.icon);
  useLayoutEffect(() => {
    if (current) node.current?.scrollIntoView({ block: 'nearest' });
  }, [current, node]);
  return (
    <RailItem
      {...attributes}
      {...listeners}
      aria-disabled={undefined}
      aria-keyshortcuts='F2'
      aria-roledescription={t('rules.move', { name: set.name })}
      className='touch-pan-y select-none'
      current={current}
      end={<RailCount>{count.toLocaleString()}</RailCount>}
      icon={<icon.Icon />}
      item={{
        className: isDragging ? dropSlot : undefined,
        ref: setNodeRef,
        style: { transform: CSS.Translate.toString(transform), transition: reducedMotion ? undefined : transition },
      }}
      name={set.name}
      onClick={onPick}
    />
  );
}

/**
 * The rule sets in the user's own order, each with how many entries it
 * holds; a set drags into another place with the mouse or a held touch, and
 * F2 picks it up. Below them, how many lists the sets subscribe to and when
 * they last downloaded, marked while one failed, then updating them now and
 * a new set, blank, from the library or from pasted rule text.
 */
export function RuleSetRail({
  count, current, downloading, failed, lastFetched, listCount, onBlank, onImport, onLibrary, onMove, onPick,
  onRefresh, refreshing, saving, sets,
}: {
  sets: readonly DraftSet[];
  current: string | null;
  count: (set: DraftSet) => number;
  /** The lists the saved sets name, which an update downloads. */
  listCount: number;
  downloading: number;
  /** When the lists were last downloaded. */
  lastFetched: string | undefined;
  /** The lists whose last download failed. */
  failed: number;
  refreshing: boolean;
  saving: boolean;
  onPick: (key: string) => void;
  onMove: (from: string, to: string) => void;
  onLibrary: () => void;
  onBlank: () => void;
  onImport: () => void;
  onRefresh: () => void;
}) {
  const { i18n, t } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en';
  // A drop must not also pick the set under the pointer.
  const draggedRef = useRef(false);
  let refreshLabel = t('rules.noLists');
  let status = t('rules.listsNone');
  if (refreshing) {
    refreshLabel = status = t('rules.refreshing');
  } else if (listCount > 0) {
    refreshLabel = lastFetched
      ? t('rules.refreshOf', { count: listCount, time: formatDateTime(lastFetched, locale) })
      : t('rules.refreshNever', { count: listCount });
    status = downloading
      ? t('rules.downloading', { count: downloading })
      : lastFetched
        ? t('rules.listStatus', { count: listCount, time: formatShortDateTime(lastFetched, locale) })
        : t('rules.listStatusNever', { count: listCount });
  }
  const failure = failed > 0 && !refreshing ? t('rules.listsFailed', { count: failed }) : '';
  const bottom = (
    <>
      <span className='flex min-w-0 flex-1 items-center gap-1.5 ps-1.5 text-xs text-[var(--color-text-faint)] tabular-nums select-none'>
        {/* The mark takes the icon's place, so the reading keeps its own. */}
        <span aria-hidden='true' className='flex size-4 flex-none items-center justify-center'>
          {failure ? <span className='size-1.5 rounded-full bg-[var(--color-warning)]' /> : <Cloud className='size-4' />}
        </span>
        <span className='min-w-0 truncate' role='status'>
          {status}
          {failure ? <span className='sr-only'>{`, ${failure}`}</span> : null}
        </span>
      </span>
      <IconAction
        aria-busy={refreshing || undefined}
        aria-disabled={refreshing || !listCount || undefined}
        className='focus-visible:text-foreground aria-disabled:opacity-50'
        label={failure ? `${failure} · ${refreshLabel}` : refreshLabel}
        onClick={() => !refreshing && listCount > 0 && onRefresh()}
      >
        <RefreshCw aria-hidden='true' className={cn(refreshing && 'motion-safe:animate-spin')} />
      </IconAction>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<IconAction className='focus-visible:text-foreground' label={t('rules.new')} />}
        >
          <SquarePlus aria-hidden='true' />
        </DropdownMenuTrigger>
        <DropdownMenuContent align='end' className='w-auto min-w-44' side='top'>
          <DropdownMenuItem onClick={onBlank}>
            <Plus aria-hidden='true' />
            {t('rules.newMenu.blank')}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onImport}>
            <FileDown aria-hidden='true' />
            {t('rules.newMenu.import')}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onLibrary}>
            <BookOpen aria-hidden='true' />
            {t('rules.newMenu.library')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
  return (
    <div
      className='contents'
      inert={saving}
      onClickCapture={(event) => {
        if (!draggedRef.current) return;
        draggedRef.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <Rail bottom={bottom} label={t('rules.sets')}>
        {sets.length === 0
          ? <RailHeading end={<RailCount>{sets.length}</RailCount>}>{t('rules.sets')}</RailHeading>
          : (
              <SortContext
                ended={t('common.orderUpdated')}
                instructions={t('common.reorderInstructions')}
                items={sets.map(set => ({ id: set.key, label: set.name }))}
                onDraggingChange={(dragging) => {
                  if (dragging) draggedRef.current = true;
                  else setTimeout(() => (draggedRef.current = false));
                }}
                onMove={onMove}
                renderOverlay={(key) => {
                  const set = sets.find(each => each.key === key);
                  if (!set) return null;
                  const icon = ruleSetIcon(set.icon);
                  const end = <RailCount>{count(set).toLocaleString()}</RailCount>;
                  return <RailItemOverlay end={end} icon={<icon.Icon />} name={set.name} />;
                }}
                strategy={verticalListSortingStrategy}
              >
                {sets.map(set => (
                  <SetItem
                    count={count(set)}
                    current={set.key === current}
                    key={set.key}
                    onPick={() => onPick(set.key)}
                    set={set}
                  />
                ))}
              </SortContext>
            )}
      </Rail>
    </div>
  );
}

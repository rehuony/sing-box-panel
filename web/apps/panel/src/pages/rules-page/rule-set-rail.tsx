import { useRef } from 'react';
import { cn } from '@shared/lib/utils';
import { CSS } from '@dnd-kit/utilities';
import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/button';
import { formatDateTime } from '@shared/lib/format-time';
import { useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { BookOpen, ChevronDown, FileDown, Plus, RefreshCw } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@shared/components/ui/dropdown-menu';

import { ruleSetIcon } from '@/constants/rule-set-icons';
import { dropSlot, SortContext } from '@/components/sortable';
import { usePrefersReducedMotion } from '@/hooks/use-prefers-reduced-motion';
import { Rail, RailCount, RailItem, RailItemOverlay } from '@/components/rail';
import { SubscriptionContentState } from '@/components/subscription-content-state';

import type { DraftSet } from './use-rules-draft';

function SetItem({ count, current, onPick, set }: {
  set: DraftSet;
  count: number;
  current: boolean;
  onPick: () => void;
}) {
  const { t } = useTranslation();
  const reducedMotion = usePrefersReducedMotion();
  const { attributes, isDragging, listeners, setNodeRef, transform, transition } = useSortable({ id: set.key });
  const icon = ruleSetIcon(set.icon);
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
 * F2 picks it up. Below them, new sets from the library, blank or from
 * pasted rule text, and the subscribed lists downloaded again now.
 */
export function RuleSetRail({
  count, current, lastFetched, listCount, onBlank, onImport, onLibrary, onMove, onPick, onRefresh, refreshing, sets,
}: {
  sets: readonly DraftSet[];
  current: string | null;
  count: (set: DraftSet) => number;
  /** The lists the saved sets name, which an update downloads. */
  listCount: number;
  /** When the lists were last downloaded. */
  lastFetched: string | undefined;
  refreshing: boolean;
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
  const refreshLabel = listCount === 0
    ? t('rules.noLists')
    : lastFetched
      ? t('rules.refreshOf', { count: listCount, time: formatDateTime(lastFetched, locale) })
      : t('rules.refreshNever', { count: listCount });
  const bottom = (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button className='data-popup-open:bg-[var(--color-hover)]' size='sm' type='button' variant='flat' />}>
          <Plus aria-hidden='true' data-icon='inline-start' />
          {t('rules.new')}
          <ChevronDown aria-hidden='true' className='text-[var(--color-text-faint)]' data-icon='inline-end' />
        </DropdownMenuTrigger>
        <DropdownMenuContent align='start' className='w-auto min-w-44' side='top'>
          <DropdownMenuItem onClick={onLibrary}>
            <BookOpen aria-hidden='true' />
            {t('rules.newMenu.library')}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onBlank}>
            <Plus aria-hidden='true' />
            {t('rules.newMenu.blank')}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onImport}>
            <FileDown aria-hidden='true' />
            {t('rules.newMenu.import')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <span className='flex-1' />
      <Tooltip>
        <TooltipTrigger
          render={(
            <Button
              aria-busy={refreshing || undefined}
              onClick={() => !refreshing && listCount > 0 && onRefresh()}
              size='sm'
              type='button'
              variant='flat'
            />
          )}
        >
          <RefreshCw aria-hidden='true' className={cn(refreshing && 'motion-safe:animate-spin')} data-icon='inline-start' />
          {t('rules.refresh')}
        </TooltipTrigger>
        <TooltipContent>{refreshing ? t('rules.refreshing') : refreshLabel}</TooltipContent>
      </Tooltip>
    </>
  );
  return (
    <div
      className='contents'
      onClickCapture={(event) => {
        if (!draggedRef.current) return;
        draggedRef.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <Rail bottom={bottom} label={t('rules.sets')}>
        {sets.length === 0
          ? <li className='flex h-40'><SubscriptionContentState kind='rules' title={t('rules.empty')} /></li>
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

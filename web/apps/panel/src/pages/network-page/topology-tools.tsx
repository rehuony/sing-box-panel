import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@shared/components/ui/dropdown-menu';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@shared/components/ui/alert-dialog';
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical,
  AlignStartHorizontal, AlignStartVertical,
  BrushCleaning, Group, MousePointerSquareDashed, Scan, SquareDashed, StretchHorizontal, StretchVertical, Trash2, X,
} from 'lucide-react';

import type { Arrangement } from './topology-layout';
import type { cleanWorkspace } from './topology-workspace';

import { BarDivider, Tool, ViewBar } from './view-tools';

const alignments = [
  ['left', AlignStartVertical], ['centerX', AlignCenterVertical], ['right', AlignEndVertical],
  ['top', AlignStartHorizontal], ['centerY', AlignCenterHorizontal], ['bottom', AlignEndHorizontal],
] as const;
const distributions = [['spaceX', StretchVertical], ['spaceY', StretchHorizontal]] as const;

export function TopologyTools({
  count, cards, canGroup, selecting, onMode, onArrange, onGroup, onFit, onDelete, onClear, onClean, onAll,
}: {
  count: number;
  cards: number;
  canGroup: boolean;
  selecting: boolean;
  onMode: () => void;
  onArrange: (action: Arrangement) => void;
  onGroup: () => void;
  onFit: () => void;
  onDelete: () => void;
  onClear: () => void;
  onClean: () => void;
  onAll: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ViewBar aria-label={t('network.canvas.tools')} className='absolute top-3 end-3 z-10 max-w-[calc(100%-5rem)] gap-0.5 rounded-xl p-1 max-sm:top-2 max-sm:end-2 max-sm:gap-0' data-overlay role='toolbar'>
      <span className={count && selecting ? 'contents @max-[28rem]:hidden' : 'contents'}>
        <Tool label={t('network.canvas.select')} onClick={onMode} pressed={selecting}><MousePointerSquareDashed aria-hidden /></Tool>
      </span>
      {count > 0
        ? (
            <>
              <span className='px-1.5 text-compact font-medium whitespace-nowrap tabular-nums' role='status'>
                <span className='@max-[28rem]:sr-only'>{t('network.canvas.selected', { count })}</span>
                <span aria-hidden className='@min-[28rem]:hidden'>{count}</span>
              </span>
              <BarDivider className='mx-1 @max-[28rem]:mx-0' />
              {cards > 1 && (
                <DropdownMenu>
                  <DropdownMenuTrigger render={<Button aria-label={t('network.canvas.arrange')} size='icon-sm' title={t('network.canvas.arrange')} variant='ghost' />}>
                    <AlignStartVertical aria-hidden />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align='end'>
                    {alignments.map(([key, Icon]) => (
                      <DropdownMenuItem key={key} onClick={() => onArrange(key)}>
                        <Icon aria-hidden />
                        {t(`network.canvas.${key}`)}
                      </DropdownMenuItem>
                    ))}
                    {cards > 2 && <DropdownMenuSeparator />}
                    {cards > 2 && distributions.map(([key, Icon]) => (
                      <DropdownMenuItem key={key} onClick={() => onArrange(key)}>
                        <Icon aria-hidden />
                        {t(`network.canvas.${key}`)}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              {canGroup && <Tool label={t('network.canvas.group')} onClick={onGroup}><Group aria-hidden /></Tool>}
              <Tool label={t('network.canvas.fit')} onClick={onFit}><Scan aria-hidden /></Tool>
              <Tool label={t('network.canvas.delete')} onClick={onDelete}><Trash2 aria-hidden className='text-[var(--color-danger-text)]' /></Tool>
              <Tool label={t('network.canvas.clear')} onClick={onClear}><X aria-hidden /></Tool>
            </>
          )
        : (
            <>
              {selecting && <Tool label={t('network.canvas.all')} onClick={onAll}><SquareDashed aria-hidden /></Tool>}
              <Tool label={t('network.canvas.clean')} onClick={onClean}><BrushCleaning aria-hidden /></Tool>
            </>
          )}
    </ViewBar>
  );
}

export function CleanupDialog({ result, onCancel, onConfirm }: {
  result: ReturnType<typeof cleanWorkspace>;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <AlertDialog open onOpenChange={open => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('network.canvas.clean')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('network.canvas.impact', { affected: result.affected, invalid: result.invalid, islands: result.islands, sets: result.sets })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{t('network.canvas.apply')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

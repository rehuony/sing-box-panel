import type { RefObject } from 'react';

import { useTranslation } from 'react-i18next';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@shared/components/ui/dropdown-menu';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@shared/components/ui/alert-dialog';
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical,
  AlignStartHorizontal, AlignStartVertical,
  BrushCleaning, Ellipsis, Focus, Group, Hand, LayoutGrid, MousePointer2, MousePointerSquareDashed,
  Redo2, SquareDashed, StretchHorizontal, StretchVertical, Trash2, Undo2, X,
} from 'lucide-react';

import { IconAction } from '@/components/icon-action';
import { usePhoneLayout } from '@/hooks/use-phone-layout';

import type { Arrangement } from './topology-layout';
import type { TopologyControls } from './topology-view';
import type { RoutingDraft } from './use-routing-draft';
import type { cleanWorkspace } from './topology-workspace';

import { BarDivider, Tool, ViewBar, ZoomTools } from './view-tools';

const alignments = [
  ['left', AlignStartVertical], ['centerX', AlignCenterVertical], ['right', AlignEndVertical],
  ['top', AlignStartHorizontal], ['centerY', AlignCenterHorizontal], ['bottom', AlignEndHorizontal],
] as const;
const distributions = [['spaceX', StretchVertical], ['spaceY', StretchHorizontal]] as const;

export type CanvasMode = 'select' | 'hand' | 'multi';

export function TopologyTools({
  count, cards, canGroup, controls, draft, mode, zoomRef,
  onMode, onArrange, onGroup, onFit, onDelete, onClear, onClean, onAll,
}: {
  count: number;
  cards: number;
  canGroup: boolean;
  controls: RefObject<TopologyControls | null>;
  draft: RoutingDraft;
  mode: CanvasMode;
  zoomRef: RefObject<HTMLSpanElement | null>;
  onMode: (mode: CanvasMode) => void;
  onArrange: (action: Arrangement) => void;
  onGroup: () => void;
  onFit: () => void;
  onDelete: () => void;
  onClear: () => void;
  onClean: () => void;
  onAll: () => void;
}) {
  const { t } = useTranslation();
  const phone = usePhoneLayout();
  const multi = mode === 'multi';
  const selectionTools = count > 0 || (multi && !phone);
  const toggleMulti = () => onMode(multi ? 'select' : 'multi');
  const actions = [
    { label: t('network.tools.undo'), icon: Undo2, onClick: draft.undo, disabled: draft.saving || !draft.canUndo },
    { label: t('network.tools.redo'), icon: Redo2, onClick: draft.redo, disabled: draft.saving || !draft.canRedo },
    { label: t('network.tools.tidy'), icon: LayoutGrid, onClick: () => controls.current?.tidy(), disabled: false },
    { label: t('network.canvas.clean'), icon: BrushCleaning, onClick: onClean, disabled: false },
  ];
  const divider = <BarDivider className='mx-1 max-sm:mx-0.5' />;
  const more = (
    <DropdownMenu>
      <DropdownMenuTrigger render={<IconAction label={t('shell.bar.more')} />}>
        <Ellipsis aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align={phone ? 'end' : 'center'} className='w-max' side='top'>
        {phone && (
          <DropdownMenuCheckboxItem checked={multi} closeOnClick onCheckedChange={toggleMulti}>
            {t('network.canvas.multi')}
          </DropdownMenuCheckboxItem>
        )}
        {canGroup && (
          <DropdownMenuItem onClick={onGroup}>
            <Group aria-hidden />
            {t('network.canvas.group')}
          </DropdownMenuItem>
        )}
        {(phone || count > 0) && (
          <>
            <DropdownMenuItem onClick={onAll}>
              <SquareDashed aria-hidden />
              {t('network.canvas.all')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {actions.map(({ label, icon: Icon, onClick, disabled }) => (
          <DropdownMenuItem disabled={disabled} key={label} onClick={onClick}>
            <Icon aria-hidden />
            {label}
          </DropdownMenuItem>
        ))}
        {count > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onDelete} variant='destructive'>
              <Trash2 aria-hidden />
              {t('network.canvas.delete')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <ViewBar
      aria-label={t('network.canvas.tools')}
      className='absolute bottom-3 left-1/2 z-10 -translate-x-1/2 gap-0.5 rounded-xl p-1 shadow-[var(--shadow-panel)] max-sm:bottom-2 max-sm:gap-0'
      data-overlay
      role='toolbar'
    >
      {phone && multi
        ? <Tool label={t('network.canvas.multi')} onClick={toggleMulti} pressed><MousePointerSquareDashed aria-hidden /></Tool>
        : <Tool label={t('network.canvas.select')} onClick={() => onMode('select')} pressed={mode === 'select'}><MousePointer2 aria-hidden /></Tool>}
      <Tool label={t('network.canvas.hand')} onClick={() => onMode('hand')} pressed={mode === 'hand'}><Hand aria-hidden /></Tool>
      {!phone && <Tool label={t('network.canvas.multi')} onClick={toggleMulti} pressed={multi}><MousePointerSquareDashed aria-hidden /></Tool>}
      {divider}
      <span className='sr-only' role='status'>{count > 0 && t('network.canvas.selected', { count })}</span>
      {selectionTools && (
        <div className='contents max-sm:flex max-sm:items-center max-sm:gap-4 max-sm:px-2'>
          {count > 0
            ? <Tool label={t('network.canvas.fit')} onClick={onFit}><Focus aria-hidden /></Tool>
            : <Tool label={t('network.canvas.all')} onClick={onAll}><SquareDashed aria-hidden /></Tool>}
          <DropdownMenu>
            <DropdownMenuTrigger disabled={cards < 2} render={<IconAction label={t('network.canvas.arrange')} />}>
              <AlignStartVertical aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align='center' className='w-max' side='top'>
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
          <Tool label={t('network.canvas.clear')} onClick={onClear}><X aria-hidden /></Tool>
        </div>
      )}
      {!phone && !selectionTools && actions.map(({ label, icon: Icon, onClick, disabled }) => (
        <Tool disabled={disabled} key={label} label={label} onClick={onClick}><Icon aria-hidden /></Tool>
      ))}
      {!phone && selectionTools && more}
      {!phone && divider}
      <span className={phone && selectionTools ? 'hidden' : 'contents'}>
        <ZoomTools controls={controls} zoomRef={zoomRef} />
      </span>
      {phone && more}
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

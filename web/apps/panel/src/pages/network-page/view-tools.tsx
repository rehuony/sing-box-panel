import type { ComponentProps, ReactNode, RefObject } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { Minus, Plus, Scan } from 'lucide-react';
import { Button } from '@shared/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';

/** A bar that floats at the bottom of a view: its legend, or its tools. */
export function ViewBar({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('pointer-events-auto flex h-10 flex-none items-center rounded-[var(--radius-control)] border border-border bg-[var(--color-surface)] shadow-[var(--shadow-card)] select-none', className)}
      data-bar=''
      {...props}
    />
  );
}

export function BarDivider({ className }: { className?: string }) {
  return <span aria-hidden='true' className={cn('h-4 w-px flex-none bg-border', className)} />;
}

/**
 * A view tool: an icon action named by its tooltip, pressed while its option
 * is on. To a finger it is larger than its bar, and its fill stays within.
 */
export function Tool({ children, disabled, label, onClick, pressed }: {
  children: ReactNode;
  disabled?: boolean;
  label: string;
  onClick: () => void;
  pressed?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={(
          <Button
            aria-label={label}
            aria-pressed={pressed}
            className='aria-pressed:bg-accent pointer-coarse:rounded-[calc(var(--radius-control)+6px)] pointer-coarse:bg-clip-content pointer-coarse:p-[5px]'
            disabled={disabled}
            onClick={onClick}
            size='icon-sm'
            variant='ghost'
          />
        )}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** The map and topology share the same zoom controls, with view-specific actions on either side. */
export function ViewTools({ children, controls, trailing, zoomRef }: {
  children?: ReactNode;
  controls: RefObject<{ zoomIn: () => void; zoomOut: () => void; home: () => void } | null>;
  trailing?: ReactNode;
  zoomRef: RefObject<HTMLSpanElement | null>;
}) {
  const { t } = useTranslation();
  return (
    <ViewBar aria-label={t('network.tools.label')} className='ms-auto gap-0.5 rounded-xl p-1 max-sm:gap-0' role='toolbar'>
      {children}
      {children && <BarDivider className='mx-1' />}
      <Tool label={t('network.tools.zoomOut')} onClick={() => controls.current?.zoomOut()}><Minus aria-hidden='true' /></Tool>
      <span className='w-12 text-center text-compact font-medium text-muted-foreground tabular-nums' ref={zoomRef} />
      <Tool label={t('network.tools.zoomIn')} onClick={() => controls.current?.zoomIn()}><Plus aria-hidden='true' /></Tool>
      <Tool label={t('network.tools.fit')} onClick={() => controls.current?.home()}><Scan aria-hidden='true' /></Tool>
      {trailing}
    </ViewBar>
  );
}

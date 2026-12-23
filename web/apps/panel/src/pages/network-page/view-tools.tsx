import type { ComponentProps, ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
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
export function Tool({ children, label, onClick, pressed }: {
  children: ReactNode;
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

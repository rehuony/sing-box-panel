import type { ComponentProps, ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { Button } from '@shared/components/ui/button';
import { Spinner } from '@shared/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';

/** Whether a bar action shows its icon alone, its label hidden but still naming it. */
function iconOnly(trigger: Element | undefined): boolean {
  const label = trigger?.querySelector<HTMLElement>('[data-slot="strip-label"]');
  return !label || label.offsetWidth <= 1;
}

/**
 * Names a bar's action in a tooltip while the action shows its icon alone;
 * while its label shows, the tooltip stays shut. It holds the action's
 * `TooltipTrigger`, whose label carries `data-slot='strip-label'`.
 */
export function StripTooltip({ children, label }: { children: ReactNode; label: string }) {
  return (
    <Tooltip onOpenChange={(open, details) => {
      if (open && !iconOnly(details.trigger)) details.cancel();
    }}>
      {children}
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Page and object commands keep their labels when space permits. A command
 * that needs words even on a phone can supply a shorter visible label.
 */
export function StripAction({ className, icon, label, shortLabel, labelClassName, ...props }: Omit<ComponentProps<typeof Button>, 'children' | 'size' | 'variant'> & {
  /** The icon, marked `aria-hidden` and `data-icon='inline-start'`. */
  icon: ReactNode;
  label: string;
  shortLabel?: string;
  /** Hides the label where the bar runs short of room, as by a container query; pair it with a square `className`. */
  labelClassName?: string;
}) {
  const compact = shortLabel
    ? '@max-[12rem]/strip-actions:px-1.5 @max-[6rem]/strip-actions:[&_svg]:hidden'
    : 'max-sm:w-(--control-height-sm) max-sm:px-0 @max-[24rem]/strip-actions:w-(--control-height-sm) @max-[24rem]/strip-actions:px-0';
  return (
    <StripTooltip label={label}>
      <TooltipTrigger render={<Button aria-label={shortLabel ? label : undefined} className={cn(compact, className)} size='sm' type='button' variant='flat' {...props} />}>
        {props['aria-busy'] ? <Spinner aria-hidden='true' data-icon='inline-start' /> : icon}
        <span className={cn(!shortLabel && 'max-sm:sr-only @max-[24rem]/strip-actions:sr-only', labelClassName)} data-slot='strip-label'>
          {shortLabel
            ? (
                <>
                  <span className='@max-[10.5rem]/strip-actions:hidden'>{label}</span>
                  <span className='@min-[10.5rem]/strip-actions:hidden'>{shortLabel}</span>
                </>
              )
            : label}
        </span>
      </TooltipTrigger>
    </StripTooltip>
  );
}

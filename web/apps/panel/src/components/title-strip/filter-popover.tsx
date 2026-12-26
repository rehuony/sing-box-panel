import type { ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@shared/components/ui/popover';

import { IconAction } from '@/components/icon-action';

/** Narrow toolbars keep their tabs in place and mark filters that still limit the list. */
export function FilterPopover({ active, children, className, icon, label }: {
  active: boolean;
  children: ReactNode;
  className?: string;
  icon: ReactNode;
  label: string;
}) {
  return (
    <Popover>
      <PopoverTrigger
        render={<IconAction className={cn(active && 'bg-accent', className)} label={label} variant='flat' />}
      >
        {icon}
      </PopoverTrigger>
      <PopoverContent align='end' className='w-80 max-w-[calc(100vw-1.5rem)] gap-1 p-2'>
        <PopoverTitle className='sr-only'>{label}</PopoverTitle>
        {children}
      </PopoverContent>
    </Popover>
  );
}

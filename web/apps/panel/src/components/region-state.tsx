import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

import { cn } from '@shared/lib/utils';
import { CircleAlert } from 'lucide-react';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@shared/components/ui/empty';

import { useRegionRetry } from '@/hooks/use-region-retry';
import { describeRequestError } from '@/components/error-notice';

/**
 * The icon sits at the centre of the region with the title just below it.
 * Adding, refreshing and filtering stay in the region's toolbar.
 */
export function RegionState({ className, icon: Icon, title }: {
  icon: LucideIcon;
  title: ReactNode;
  className?: string;
}) {
  return (
    <Empty className={cn('grid min-h-40 grid-cols-1 grid-rows-[1fr_auto_1fr] justify-items-center gap-3', className)} role='status'>
      <EmptyMedia aria-hidden='true' className='row-start-2 mb-0 size-10 border text-muted-foreground' variant='icon'>
        <Icon />
      </EmptyMedia>
      <EmptyTitle className='row-start-3 max-w-sm self-start wrap-anywhere text-muted-foreground'>{title}</EmptyTitle>
    </Empty>
  );
}

/**
 * A region whose data could not be read: what failed and why. While it shows
 * and the page is in view, it reads the region again on its own.
 */
export function RegionError({ className, error, reload, title }: {
  title: string;
  error: unknown;
  reload: () => void;
  className?: string;
}) {
  useRegionRetry(reload);
  return (
    <Empty className={cn('min-h-40', className)} role='status'>
      <EmptyHeader>
        <EmptyMedia aria-hidden='true' variant='icon'><CircleAlert /></EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription className='wrap-anywhere'>{describeRequestError(error)}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

import { cn } from '@shared/lib/utils';
import { CircleAlert } from 'lucide-react';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@shared/components/ui/empty';

import { describeRequestError } from '@/components/error-notice';
import { useReloadWhileFailed } from '@/hooks/use-reload-while-failed';

/**
 * What a data region shows in place of its items: an icon and a title, with
 * a reason below it when there is one, centred in the region. It offers no
 * action; adding, refreshing and filtering stay in the region's toolbar.
 */
export function RegionState({ className, description, icon: Icon, title }: {
  icon: LucideIcon;
  title: ReactNode;
  className?: string;
  description?: ReactNode;
}) {
  return (
    <Empty className={cn('min-h-40', className)} role='status'>
      <EmptyHeader>
        <EmptyMedia aria-hidden='true' variant='icon'><Icon /></EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description ? <EmptyDescription className='wrap-anywhere'>{description}</EmptyDescription> : null}
      </EmptyHeader>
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
  useReloadWhileFailed(reload);
  return (
    <RegionState className={className} description={describeRequestError(error)} icon={CircleAlert} title={title} />
  );
}

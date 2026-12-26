import type { ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';

interface TitleStripProps {
  /** The strip's name for assistive technology, where its content does not name it. */
  label?: string;
  className?: string;
  children?: ReactNode;
}

/**
 * A view's first row: one strip on the content surface with a hairline that
 * holds the view's toolbar or object row in flat compact controls, grouped
 * by the status line's dividers. Its content wraps below when narrow.
 */
export function TitleStrip({ children, className, label }: TitleStripProps) {
  return (
    <div
      aria-label={label}
      className={cn(
        'flex min-h-[var(--shell-strip-height)] min-w-0 flex-none flex-wrap items-center gap-x-2 gap-y-1 rounded-[var(--radius-card)] border bg-[var(--color-surface-translucent)] px-4 py-1',
        className,
      )}
      data-slot='title-strip'
      role={label ? 'group' : undefined}
    >
      {children}
    </div>
  );
}

/** The status line's divider between groups of a strip's controls. */
export function StripDivider({ className }: { className?: string }) {
  return <span aria-hidden='true' className={cn('h-5 w-px flex-none bg-border', className)} />;
}

/**
 * A view's own toolbar at the top of its content card, where the title strip
 * holds the object's identity: the strip's grammar of flat compact controls,
 * tabs and filters at the start and actions at the end, over a hairline.
 */
export function CardToolbar({ children, className, label }: TitleStripProps) {
  return (
    <div
      aria-label={label}
      className={cn('flex min-h-[var(--shell-strip-height)] min-w-0 flex-none flex-wrap items-center gap-x-2 gap-y-1 border-b px-4 py-1', className)}
      data-slot='card-toolbar'
      role={label ? 'group' : undefined}
    >
      {children}
    </div>
  );
}

/** File selectors stay labelled. Local tools share an icon row with copy at its end. */
export function FileToolbar({ children, tools, toolsClassName, copy }: {
  children: ReactNode;
  tools?: ReactNode;
  toolsClassName?: string;
  copy: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <CardToolbar className='border-[var(--color-border-strong)] max-sm:gap-x-1 max-sm:px-1'>
      {children}
      <div
        aria-label={t('common.fileTools')}
        className={cn('ms-auto flex items-center justify-end gap-1 max-sm:gap-0', '@max-[21rem]:basis-full @max-[27rem]:pointer-coarse:basis-full', toolsClassName)}
        role='group'
      >
        {tools}
        {tools && <StripDivider className='mx-1 max-sm:hidden' />}
        {copy}
      </div>
    </CardToolbar>
  );
}

import type { ReactNode } from 'react';

/**
 * The difference's panel, as a code editor sits in a dialog: a bar naming the
 * language and where the text comes from, with what it changes at its end,
 * over the view or the state that stands in for it.
 */
export function ConfigurationDiffPanel({ children, end, source }: {
  children: ReactNode;
  source?: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div className='flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border bg-[var(--color-surface-raised)]'>
      <div className='flex h-10 flex-none items-center gap-1.5 border-b ps-3 pe-1.5 text-xs whitespace-nowrap text-muted-foreground'>
        <span className='flex-none font-[family-name:var(--font-data)] text-[var(--color-text-secondary)]'>sing-box JSON</span>
        {source ? <span className='min-w-0 truncate'>{source}</span> : null}
        {end ? <span className='ms-auto flex flex-none items-center gap-2'>{end}</span> : null}
      </div>
      <div className='flex min-h-0 flex-1 flex-col bg-card'>{children}</div>
    </div>
  );
}

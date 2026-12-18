import type { ReactNode } from 'react';

/** A titled part of a focus panel; end sits at the heading's end, such as a choice of what the part shows. */
export function Section({ children, count, end, title }: {
  children: ReactNode;
  count?: number;
  end?: ReactNode;
  title: string;
}) {
  return (
    <section>
      <h3 className='mt-1 flex min-h-9 items-center gap-2 px-4 pt-2 text-xs font-medium text-muted-foreground'>
        {title}
        {count === undefined ? null : <span className='font-normal tabular-nums'>{count}</span>}
        {end ? <span className='-mr-1.5 ml-auto flex'>{end}</span> : null}
      </h3>
      {children}
    </section>
  );
}

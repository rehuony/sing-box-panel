import type { ReactNode } from 'react';

import { ScrollArea } from '@shared/components/ui/scroll-area';

import { CardToolbar } from '@/components/title-strip';

/**
 * A section's tabs in the card's grammar. The bar sits 12px in, so its well
 * lines up with the table's grip column and its first label with the fields;
 * on a phone 16px, under the section picker's edge.
 */
export function ConfigurationSectionBar({ children }: { children: ReactNode }) {
  return <CardToolbar className='flex-nowrap px-3 py-0 @max-[40rem]:px-4'>{children}</CardToolbar>;
}

/**
 * A section: its tab bar, when it has groups, stays while what it shows
 * scrolls below it. The content fills the section, so a list's empty state can
 * centre in the room under its header.
 */
export function ConfigurationSectionLayout({ bar, children }: { bar?: ReactNode; children: ReactNode }) {
  return (
    <div className='flex h-full min-h-0 min-w-0 flex-col'>
      {bar}
      <ScrollArea className='min-h-0 flex-1' contentClassName='flex flex-col'>{children}</ScrollArea>
    </div>
  );
}

/** Fields keep the card's inset; a list reaches the section's edges as a table does its card's. */
export function ConfigurationSectionFields({ children }: { children: ReactNode }) {
  return <div className='px-(--configuration-inset)'>{children}</div>;
}

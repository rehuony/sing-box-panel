import type { LucideIcon } from 'lucide-react';
import type { KeyboardEvent, ReactNode } from 'react';

import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger } from '@shared/components/ui/select';

import { Rail, RailItem } from '@/components/rail';

interface SettingsSection {
  id: string;
  title: string;
  icon: LucideIcon;
  marker?: ReactNode;
}

/** One set of destinations for the desktop rail and the compact heading picker. */
export function settingsNavigation({ label, items, section, select, divider, bottom }: {
  label: string;
  items: SettingsSection[];
  section: string;
  select: (id: string) => void;
  divider?: string;
  bottom?: ReactNode;
}) {
  const current = items.find(item => item.id === section)!;
  const CurrentIcon = current.icon;
  const rail = (
    <Rail bottom={bottom} className='@max-3xl/settings:hidden' label={label}>
      {items.map(({ id, title, icon: Icon, marker }, index) => (
        <RailItem
          className='h-(--control-height) focus-visible:shadow-[inset_0_0_0_1px_var(--ring)]'
          current={id === section}
          icon={<Icon />}
          item={id === divider ? { className: 'mt-1.5 border-t pt-1.5' } : undefined}
          key={id}
          marker={marker}
          name={title}
          onClick={() => select(id)}
          onKeyDown={event => moveFocus(event, index, items.length)}
          tabIndex={id === section ? 0 : -1}
        />
      ))}
    </Rail>
  );
  const picker = (
    <div className='hidden min-w-0 flex-1 @max-3xl/settings:block'>
      <Select value={section} onValueChange={value => value && select(value)}>
        <SelectTrigger aria-label={label} className='-ms-2.5 max-w-full font-medium text-foreground' variant='flat'>
          <CurrentIcon aria-hidden='true' className='text-muted-foreground' />
          <span className='truncate'>{current.title}</span>
          {current.marker}
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {items.map(({ id, title, icon: Icon, marker }) => (
              <SelectItem key={id} value={id}>
                <Icon aria-hidden='true' className='text-muted-foreground' />
                {title}
                {marker}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
  return { rail, picker };
}

function moveFocus(event: KeyboardEvent<HTMLButtonElement>, index: number, count: number) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const last = count - 1;
  const position: Record<string, number> = {
    ArrowUp: index === 0 ? last : index - 1,
    ArrowDown: index === last ? 0 : index + 1,
    Home: 0,
    End: last,
  };
  const next = position[event.key];
  if (next === undefined) return;
  event.preventDefault();
  event.currentTarget.closest('ul')!.querySelectorAll('button')[next]!.focus();
}

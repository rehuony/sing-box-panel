import type { ComponentProps, ReactElement, ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@shared/components/ui/dropdown-menu';

/** One line of a menu: a heading, a separator, or an option with its icon and a trailing value. */
export type MenuEntry
  = | { head: string }
    | { separator: true }
    | { value: string; label: string; icon?: ReactNode; trail?: ReactNode; mono?: boolean };

const isOption = (entry: MenuEntry): entry is Extract<MenuEntry, { value: string }> => 'value' in entry;

function OptionBody({ entry }: { entry: Extract<MenuEntry, { value: string }> }) {
  return (
    <>
      {entry.icon ? <span aria-hidden='true' className='flex flex-none text-muted-foreground [&_svg]:size-4'>{entry.icon}</span> : null}
      <span className={cn('min-w-0 flex-1 truncate', entry.mono && 'font-[family-name:var(--font-data)] text-compact')}>{entry.label}</span>
      {entry.trail ? <span className='ms-3 max-w-40 flex-none truncate text-xs text-[var(--color-text-faint)]'>{entry.trail}</span> : null}
    </>
  );
}

/** Groups the options under their headings, so a heading names its group to assistive technology. */
type Option = Extract<MenuEntry, { value: string }>;

function sections(entries: readonly MenuEntry[]): { head?: string; separator: boolean; options: Option[] }[] {
  const out: ReturnType<typeof sections> = [];
  let current: (typeof out)[number] | null = null;
  for (const entry of entries) {
    if ('head' in entry || 'separator' in entry || !current) {
      current = { head: 'head' in entry ? entry.head : undefined, options: [], separator: 'separator' in entry };
      out.push(current);
    }
    if (isOption(entry)) current.options.push(entry);
  }
  return out.filter(section => section.options.length > 0);
}

/**
 * A menu of choices: one value among them, several checked, or actions.
 * It opens from its trigger, or, controlled, at any anchor such as the
 * point where a line was dropped.
 */
export function PickMenu({
  align = 'start',
  anchor,
  checked,
  entries,
  label,
  onClose,
  onPick,
  open,
  side = 'bottom',
  trigger,
  value,
}: {
  align?: 'start' | 'center' | 'end';
  anchor?: ComponentProps<typeof DropdownMenuContent>['anchor'];
  /** The options that are on, for a menu that checks each on its own. */
  checked?: ReadonlySet<string>;
  entries: readonly MenuEntry[];
  label?: string;
  onClose?: () => void;
  onPick: (value: string) => void;
  open?: boolean;
  side?: 'top' | 'bottom' | 'left' | 'right';
  trigger?: ReactElement;
  /** The option chosen now, for a menu that picks one. */
  value?: string;
}) {
  const parts = sections(entries);
  const body = parts.map((part, index) => {
    const options = part.options.map((entry) => {
      if (checked) {
        return (
          <DropdownMenuCheckboxItem
            checked={checked.has(entry.value)}
            closeOnClick
            key={entry.value}
            onCheckedChange={() => onPick(entry.value)}
          >
            <OptionBody entry={entry} />
          </DropdownMenuCheckboxItem>
        );
      }
      if (value !== undefined) {
        return (
          <DropdownMenuRadioItem closeOnClick key={entry.value} value={entry.value}>
            <OptionBody entry={entry} />
          </DropdownMenuRadioItem>
        );
      }
      return (
        <DropdownMenuItem key={entry.value} onClick={() => onPick(entry.value)}>
          <OptionBody entry={entry} />
        </DropdownMenuItem>
      );
    });
    return (
      <DropdownMenuGroup key={part.head ?? part.options[0]!.value}>
        {index > 0 && (part.separator || part.head === undefined) ? <DropdownMenuSeparator /> : null}
        {part.head ? <DropdownMenuLabel>{part.head}</DropdownMenuLabel> : null}
        {options}
      </DropdownMenuGroup>
    );
  });
  return (
    <DropdownMenu
      modal={false}
      onOpenChange={(next) => {
        if (!next) onClose?.();
      }}
      open={open}
    >
      {trigger ? <DropdownMenuTrigger render={trigger} /> : null}
      <DropdownMenuContent
        align={align}
        anchor={anchor}
        aria-label={label}
        className='w-auto max-w-[min(20rem,calc(100vw-1rem))] min-w-52'
        side={side}
      >
        {value !== undefined && !checked
          ? (
              <DropdownMenuRadioGroup onValueChange={next => onPick(String(next))} value={value}>
                {body}
              </DropdownMenuRadioGroup>
            )
          : body}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

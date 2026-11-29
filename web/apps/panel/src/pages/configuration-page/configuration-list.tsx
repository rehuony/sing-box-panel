import type { ComponentProps, MouseEvent, ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { Inbox, Plus } from 'lucide-react';
import { createContext, use } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@shared/components/ui/table';

import { RegionState } from '@/components/region-state';
import { SortableTableHead, SortableTableRow } from '@/components/sortable';

const SortableListContext = createContext(false);

export interface ConfigurationListColumn {
  label: string;
  className?: string;
  /** A secondary reading, which a phone leaves out before the table would scroll sideways. */
  optional?: boolean;
}

/**
 * A collection's entries as the data table: its header kept in view, one row
 * an entry that opens it from anywhere on it and its actions at the end; a
 * sortable collection's rows start with the grip that drags them into their
 * order. The header's last cell holds the action that adds an entry, above the
 * rows' own actions, so it stays in view however far the list scrolls.
 */
export function ConfigurationList({ add, children, className, columns, label, sortable = false }: {
  columns: ConfigurationListColumn[];
  /** The action that adds an entry, at the end of the header. */
  add?: ReactNode;
  label?: string;
  /** Whether each row starts with the grip that drags it into its order. */
  sortable?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Table aria-label={label} className={className}>
      <TableHeader>
        <TableRow>
          {sortable ? <SortableTableHead /> : null}
          {columns.map(column => (
            <TableHead className={cn(column.optional && 'max-sm:hidden', column.className)} key={column.label}>{column.label}</TableHead>
          ))}
          <TableHead className='w-26 text-end max-sm:w-22'>{add ?? <span className='sr-only'>{t('common.actions')}</span>}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody><SortableListContext value={sortable}>{children}</SortableListContext></TableBody>
    </Table>
  );
}

/**
 * An entry's row. It opens the entry from anywhere on it, its buttons doing
 * their own work; a sortable collection's row drags by the grip at its start.
 */
export function ConfigurationListRow({ changed = false, children, disabled = false, id, name, onOpen, pointer }: {
  /** The row's place in the collection, as the sort context knows it. */
  id: string;
  /** The entry's name, which names its grip. */
  name: string;
  /** Where the entry is in the document, so a problem inside it can be shown from afar. */
  pointer?: string;
  /** Whether the entry is new or edited since the save; its start edge then takes the accent. */
  changed?: boolean;
  disabled?: boolean;
  onOpen?: () => void;
  children: ReactNode;
}) {
  const sortable = use(SortableListContext);
  const interactive = onOpen !== undefined && !disabled;
  const props: ComponentProps<typeof TableRow> & { 'data-pointer'?: string } = {
    'className': changed ? '[&>td:first-child]:shadow-[inset_2px_0_var(--primary)]' : undefined,
    'data-pointer': pointer,
    interactive,
    'onClick': interactive
      ? (event: MouseEvent<HTMLTableRowElement>) => {
          // Floating layers opened from the row bubble here through React; only its own cells open it.
          const target = event.target as Element;
          if (!event.currentTarget.contains(target) || target.closest('button, a, input')) return;
          onOpen();
        }
      : undefined,
  };
  return sortable
    ? <SortableTableRow {...props} id={id} label={name} sortable={!disabled}>{children}</SortableTableRow>
    : <TableRow {...props}>{children}</TableRow>;
}

/** The entry's name: the button that opens it from the keyboard, marked when a problem lies inside. */
/** A dot after a name: unsaved changes in the accent, problems to fix in the danger colour. */
export function ConfigurationMark({ kind }: { kind: 'changed' | 'problem' }) {
  const { t } = useTranslation();
  return (
    <span
      aria-label={t(kind === 'problem' ? 'configuration.problem.marked' : 'configuration.unsaved')}
      className={cn('size-1.5 flex-none rounded-full', kind === 'problem' ? 'bg-[var(--color-danger)]' : 'bg-primary')}
      role='img'
    />
  );
}

export function ConfigurationListTitle({ children, disabled, invalid = false, onOpen }: {
  children: string;
  disabled?: boolean;
  invalid?: boolean;
  onOpen?: () => void;
}) {
  const mark = invalid ? <ConfigurationMark kind='problem' /> : null;
  return (
    <TableCell>
      {onOpen
        ? (
            <button className='flex w-full min-w-0 cursor-pointer items-center gap-1.5 text-start font-medium outline-none disabled:cursor-default' data-row-title='' disabled={disabled} onClick={onOpen} type='button'>
              <span className='min-w-0 truncate'>{children}</span>
              {mark}
            </button>
          )
        : (
            <span className='flex min-w-0 items-center gap-1.5 font-medium'>
              <span className='min-w-0 truncate'>{children}</span>
              {mark}
            </span>
          )}
    </TableCell>
  );
}

/** A reading of the entry, in the data face. */
export function ConfigurationListCell({ children, className, optional = false }: {
  children: ReactNode;
  className?: string;
  optional?: boolean;
}) {
  return <TableCell className={cn(optional && 'max-sm:hidden', className)} kind='data'>{children}</TableCell>;
}

/** Credentials, which may take more than one line. */
export function ConfigurationListLines({ children }: { children: ReactNode }) {
  return <TableCell className='py-3 font-[family-name:var(--font-data)] text-compact whitespace-pre-wrap text-[var(--color-text-secondary)] wrap-anywhere' kind='wrap'>{children}</TableCell>;
}

export function ConfigurationListActions({ children }: { children: ReactNode }) {
  return <TableCell kind='actions'>{children}</TableCell>;
}

/** What a collection with no entries shows below its header, centred in the room the section leaves it. */
export function ConfigurationListEmpty({ className }: { className?: string }) {
  const { t } = useTranslation();
  return <RegionState className={className} icon={Inbox} title={t('configuration.general.empty')} />;
}

/** The header action that adds an entry, named in full by its tooltip, such as Add inbound. */
export function ConfigurationAddAction({ label, ...props }: Omit<ComponentProps<typeof Button>, 'aria-label' | 'children'> & {
  label: string;
}) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger render={<Button {...props} aria-label={label} className='px-2' size='sm' type='button' variant='flat' />}>
        <Plus aria-hidden='true' data-icon='inline-start' />
        {t('common.add')}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

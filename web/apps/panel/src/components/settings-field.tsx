import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

import { useId } from 'react';
import { Lock } from 'lucide-react';
import { cn } from '@shared/lib/utils';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { Field, FieldGroup, FieldLabel } from '@shared/components/ui/field';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@shared/components/ui/input-group';

import { InfoTooltip } from '@/components/info-tooltip';

/** Keep local values selectable and let a long path scroll when focused. */
export function ReadOnlySetting({ id, value, action }: { id: string; value: string; action?: ReactNode }) {
  return (
    <InputGroup>
      <InputGroupInput className='font-mono text-ellipsis focus:text-clip' id={id} readOnly title={value} value={value} />
      <InputGroupAddon align='inline-end' className='text-[var(--color-text-faint)]'>
        {action ?? <Lock aria-hidden='true' />}
      </InputGroupAddon>
    </InputGroup>
  );
}

/**
 * A card of field rows on the canvas: a title bar holding its title, an
 * optional mark and actions at the end, then rows divided by hairlines on a
 * narrower label column.
 */
export function SettingsCard({ title, mark, actions, footer, picker, children }: {
  title: string;
  mark?: ReactNode;
  actions?: ReactNode;
  /** The action bar of rows that save together. */
  footer?: ReactNode;
  /** Beside a section rail, the picker replaces the heading on narrow screens. */
  picker: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className='flex min-h-0 min-w-0 flex-col'>
      <CardTitleBar id={id} picker={picker} title={title}>
        {mark}
        {actions}
      </CardTitleBar>
      <ScrollArea className='flex-1' contentClassName='flex flex-col'>
        <FieldGroup className='grow gap-0 divide-y [--settings-label:9.5rem] *:data-[slot=field]:min-h-14 *:data-[slot=field]:px-4 *:data-[slot=field]:py-2'>
          {children}
        </FieldGroup>
      </ScrollArea>
      {footer}
    </section>
  );
}

function CardTitleBar({ id, title, picker, children }: {
  id: string;
  title: string;
  picker: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className='flex min-h-11 flex-none items-center gap-2 border-b ps-4 pe-2'>
      <h2 className='min-w-0 flex-1 truncate text-sm font-medium @max-3xl/settings:sr-only' id={id}>{title}</h2>
      {picker}
      {children}
    </div>
  );
}

export function SettingsCardState({ title, picker, children }: {
  title: string;
  picker: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className='flex min-h-0 min-w-0 flex-col'>
      <CardTitleBar id={id} picker={picker} title={title} />
      {children}
      {/* Reserve the action bar, including its separate status line on narrow cards. */}
      <div aria-hidden='true' className='@container/actions flex-none border-t py-2'>
        <div className='h-(--control-height) @max-[32rem]/actions:mt-5.5' />
      </div>
    </section>
  );
}

export function SettingsGroupHeading({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <h3 className='flex min-h-8 items-center gap-2 bg-[var(--color-surface-raised)] px-4 text-xs font-medium text-[var(--color-text-secondary)]'>
      <Icon aria-hidden='true' className='size-3.5 text-muted-foreground' />
      {children}
    </h3>
  );
}

/**
 * Short controls align with the end of full-width fields. Narrow groups
 * stack the label above the control. A changed row marks its start edge.
 */
export function SettingsField({ id, label, help, invalid, changed, stacked, children }: {
  id: string;
  label: string;
  help?: string;
  /** Give visual choices the full row even when labels normally sit beside controls. */
  stacked?: boolean;
  invalid?: boolean;
  changed?: boolean;
  children: ReactNode;
}) {
  return (
    <Field
      className={cn(
        'relative grid min-h-11 grid-cols-1 items-center gap-1 has-data-[slot=textarea]:items-start data-[changed=true]:before:absolute data-[changed=true]:before:inset-y-3.5 data-[changed=true]:before:-start-px data-[changed=true]:before:w-0.5 data-[changed=true]:before:rounded-full data-[changed=true]:before:bg-primary',
        !stacked && '@lg/field-group:grid-cols-[var(--settings-label,minmax(8rem,14rem))_minmax(0,1fr)] @lg/field-group:gap-4',
      )}
      data-changed={changed || undefined}
      data-invalid={invalid}
    >
      <div className={cn('flex min-h-6 items-center gap-1', !stacked && '@lg/field-group:min-h-10')}>
        <FieldLabel className='font-normal text-[var(--color-text-secondary)] group-data-[invalid=true]/field:text-[var(--color-danger-text)]' htmlFor={id}>
          {label}
        </FieldLabel>
        {help && <InfoTooltip label={label}>{help}</InfoTooltip>}
      </div>
      <div className='min-w-0 @lg/field-group:flex @lg/field-group:justify-end *:not-data-[slot=button]:w-full'>{children}</div>
    </Field>
  );
}

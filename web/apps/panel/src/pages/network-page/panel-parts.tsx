import type { LucideIcon } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import type { MeterLimits, TrafficDirection } from '@shared/lib/telemetry-format';

import { useState } from 'react';
import { cn } from '@shared/lib/utils';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CellMeter } from '@shared/components/cell-meter';
import { toast } from '@shared/components/ui/toast-manager';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { ArrowUpRight, Building2, Copy, X } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { formatRate, trafficDirectionText, trafficValueText } from '@shared/lib/telemetry-format';

import type { GeoPlace } from '@/api/api-client';

import { IconAction } from '@/components/icon-action';

import { dataFace, endAction, endOf } from './panel-text';

const detailLink = 'cursor-pointer rounded-sm text-xs font-normal text-primary underline-offset-2 outline-none hover:underline focus-visible:bg-[var(--color-hover)] focus-visible:underline';

/**
 * What the map and the topology open about one thing: a card at their top
 * right corner as tall as what it holds, or on a phone a sheet at the bottom.
 */
export function Panel({ className, ...props }: ComponentProps<'aside'>) {
  return (
    <aside
      {...props}
      className={cn(
        'absolute end-3 top-3 z-10 flex w-80 flex-col overflow-hidden rounded-[var(--radius-card)] border border-border bg-popover text-popover-foreground shadow-[var(--shadow-popover)] outline-none dark:border-t-[var(--color-border-strong)]',
        // It enters as the other floating layers do. Another size it takes at once, for the view to make room for.
        'transition-none animate-in fade-in-0 zoom-in-98 duration-150 ease-[var(--ease-out)] motion-reduce:animate-none',
        'max-sm:inset-x-2 max-sm:top-auto max-sm:bottom-14 max-sm:w-auto max-sm:rounded-[var(--radius-window)]',
        className,
      )}
    />
  );
}

/** What a mark or an icon stands for, on hover or at once on a tap. */
export function Hint({ children, className, label }: { children: ReactNode; className?: string; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip onOpenChange={setOpen} open={open}>
      <TooltipTrigger
        closeOnClick={false}
        onClick={() => setOpen(true)}
        render={<span className={cn('relative flex pointer-coarse:after:absolute pointer-coarse:after:-inset-3.5', className)} />}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A name on one line. Short of room it gives way in its middle, as those of
 * one fleet begin alike and differ at their ends.
 */
export function Name({ children: name, end = 8 }: { children: string; end?: number }) {
  const at = endOf(name, end);
  if (at === 0) return <span className='min-w-0 truncate'>{name}</span>;
  return (
    <span className='relative flex min-w-0'>
      <span className='sr-only select-none'>{name}</span>
      <span aria-hidden='true' className='min-w-0 shrink-[99999] overflow-hidden text-ellipsis whitespace-pre'>{name.slice(0, at)}</span>
      <span aria-hidden='true' className='min-w-0 overflow-hidden text-ellipsis whitespace-pre'>{name.slice(at)}</span>
    </span>
  );
}

function CopyAction({ className, label, value }: { className: string; label: string; value: string }) {
  const { t } = useTranslation();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.add({ title: t('network.panel.copied', { label }), type: 'success' });
    } catch {
      toast.add({ title: t('network.panel.copyFailed', { label }), type: 'error' });
    }
  };
  return (
    <IconAction
      className={cn('rounded-[var(--radius-control)] text-[var(--color-text-faint)] [&_svg]:size-3.5!', className)}
      label={t('common.copy')}
      onClick={() => void copy()}
      size='icon-xs'
    >
      <Copy aria-hidden='true' />
    </IconAction>
  );
}

/** What a panel is about, over how it is and where; a node's name opens it. */
export function PanelHead({ actions, address, copy, mark, onClose, open, place, state, stateColor, title }: {
  /** What else its first line ends in, before the action that closes it. */
  actions?: ReactNode;
  /** The IP the place describes. A link between cities has no single address. */
  address?: string;
  /** The state is an address, offered to be copied. */
  copy?: { label: string; value: string };
  /** What stands for it on the map or the sheet. */
  mark?: ReactNode;
  onClose: () => void;
  open?: string;
  /** A located place links to its data source. Null means the location is unknown. */
  place?: string | null;
  state?: string;
  stateColor?: string;
  /** Its name, or what stands there, such as the two ends of a link. */
  title: ReactNode;
}) {
  const { t } = useTranslation();
  let heading = title;
  if (typeof title === 'string') {
    heading = open
      ? (
          <Tooltip>
            <TooltipTrigger
              render={(
                <Link
                  className='-mx-1.5 flex h-7 min-w-0 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] px-1.5 outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)] pointer-coarse:h-11'
                  to={open}
                />
              )}
            >
              <Name>{title}</Name>
              <ArrowUpRight aria-hidden='true' className='size-4 flex-none text-muted-foreground' />
            </TooltipTrigger>
            <TooltipContent>{t('network.panel.open', { name: title })}</TooltipContent>
          </Tooltip>
        )
      : <span className='flex min-w-0' title={title}><Name>{title}</Name></span>;
  }
  return (
    <header className='flex-none px-4 pt-2 whitespace-nowrap'>
      <div className='flex h-8 items-center pointer-coarse:h-11'>
        <h2 className='flex min-w-0 flex-1 text-base/6 font-semibold'>{heading}</h2>
        {actions}
        <IconAction className='-me-2' label={t('common.close')} onClick={onClose}><X aria-hidden='true' /></IconAction>
      </div>
      {state === undefined && !place
        ? null
        : (
            <div className='flex h-5 items-center gap-2 text-compact'>
              {mark}
              {state !== undefined && (
                <span className={cn('flex min-w-0 items-center gap-1', stateColor ?? 'text-[var(--color-text-secondary)]')}>
                  <span className={cn('flex min-w-0', copy && cn(dataFace, 'text-xs'))} title={state}>
                    <Name end={copy ? 9 : undefined}>{state}</Name>
                  </span>
                  {copy ? <CopyAction {...copy} className='-ms-1 pointer-coarse:-ms-3' /> : null}
                </span>
              )}
              {/* Short of room the place gives way before what the state says, but not before an address. */}
              {place === null && <span className='ms-auto truncate text-muted-foreground'>{t('network.legend.unplaced')}</span>}
              {place && (
                <a
                  className={cn(
                    detailLink, 'truncate', state !== undefined && 'ms-auto',
                    copy ? 'max-w-1/2 flex-none' : 'shrink-[99999]',
                  )}
                  href={address ? `https://db-ip.com/${address}` : 'https://db-ip.com'}
                  rel='noreferrer'
                  target='_blank'
                  title={`${place} · ${t('network.attribution')}`}
                >
                  {place}
                </a>
              )}
            </div>
          )}
    </header>
  );
}

/** What of a panel scrolls once it is taller than the view leaves it. */
export function PanelBody({ children, rows }: {
  children: ReactNode;
  /** Its rows take the keyboard to its end, so it is no stop itself. */
  rows?: boolean;
}) {
  return (
    <ScrollArea className='flex-1' contentClassName='min-w-0! pb-3' viewportProps={rows ? { tabIndex: -1 } : undefined}>
      {children}
    </ScrollArea>
  );
}

/** What a panel says first: one or two large readings, and a small one at the line's end. */
export function Headline({ children, end }: { children: ReactNode; end?: ReactNode }) {
  return (
    <div className='mt-2 flex h-8 flex-none items-baseline justify-between gap-3 px-4 whitespace-nowrap'>
      <span className='flex min-w-0 items-baseline gap-4 overflow-hidden'>{children}</span>
      {end ? <span className='flex-none text-xs text-[var(--color-text-secondary)] tabular-nums'>{end}</span> : null}
    </div>
  );
}

/** A live rate on a line of text. */
export function SmallRate({ direction, value }: { direction: TrafficDirection; value: number }) {
  const { i18n, t } = useTranslation();
  return (
    <span>
      <span aria-hidden='true' className={trafficDirectionText[direction]}>{direction === 'download' ? '↓ ' : '↑ '}</span>
      <span className='sr-only'>{t(`telemetry.metric.${direction}`)}</span>
      <span className={trafficValueText(direction, value)}>{formatRate(value, i18n.language)}</span>
    </span>
  );
}

/** The details, a line each: the icon of what it is, then its value. */
export function Details({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={cn('px-4', className)}>{children}</dl>;
}

export function Detail({ children, copy, data, icon: Icon, label, meter }: {
  children: ReactNode;
  /** Offered to be copied. */
  copy?: string;
  /** Set in the face of addresses and numbers. */
  data?: boolean;
  icon: LucideIcon;
  label: string;
  meter?: { limits: MeterLimits; percent: number };
}) {
  const text = typeof children === 'string' ? children : undefined;
  return (
    <div className='flex h-7 items-center gap-3 text-compact whitespace-nowrap'>
      <dt className='flex flex-none text-muted-foreground'>
        {/* A finger has the line and no more: the next one is as near. */}
        <Hint className='pointer-coarse:after:-inset-y-1.5' label={label}>
          <Icon aria-hidden='true' className='size-4' strokeWidth={1.75} />
          <span className='sr-only'>{label}</span>
        </Hint>
      </dt>
      <dd className='flex min-w-0 flex-1 items-center gap-3'>
        <span className={cn('flex min-w-0', data && cn(dataFace, 'text-xs tabular-nums'))} title={text}>
          {data && text ? <Name end={9}>{text}</Name> : <span className='truncate'>{children}</span>}
        </span>
        {meter ? <CellMeter cells={16} className='max-w-24' limits={meter.limits} percent={meter.percent} /> : null}
        {copy ? <CopyAction className={cn('ms-auto', endAction)} label={label} value={copy} /> : null}
      </dd>
    </div>
  );
}

/** Whose network an address is in, where that is known. */
export function CarrierDetail({ place }: { place: GeoPlace | undefined }) {
  const { t } = useTranslation();
  if (!place?.organization && !place?.asn) return null;
  const asn = place.asn ? `AS${place.asn}` : undefined;
  return (
    <Detail icon={Building2} label={t('network.panel.network')}>
      <span className='flex items-center gap-1.5'>
        {place.organization && <span className='truncate' title={place.organization}>{place.organization}</span>}
        {asn && (
          <a
            className={cn(detailLink, 'flex h-7 shrink-0 items-center')}
            href={`https://peer.as/${asn}`}
            rel='noreferrer'
            target='_blank'
            title={t('network.panel.bgp', { asn })}
          >
            {asn}
          </a>
        )}
      </span>
    </Detail>
  );
}

/** A part of a panel under a small heading of its own, over a hairline. */
export function Part({ children, count, end, title }: {
  children: ReactNode;
  count?: number;
  /** At the heading's end, such as how many there are. */
  end?: ReactNode;
  title: string;
}) {
  return (
    <section className='mt-2 border-t border-border pt-1'>
      <div className='flex min-h-8 items-center justify-between gap-2 px-4 text-xs text-muted-foreground'>
        <h3 className='min-w-0 truncate font-medium' title={title}>{title}</h3>
        {count !== undefined && <span className='-ms-0.5 text-[var(--color-text-faint)] tabular-nums'>{count}</span>}
        <span className='ms-auto flex shrink-0 tabular-nums'>{end}</span>
      </div>
      {children}
    </section>
  );
}

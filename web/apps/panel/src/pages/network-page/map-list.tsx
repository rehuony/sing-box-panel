import type { ComponentProps, KeyboardEvent } from 'react';

import { X } from 'lucide-react';
import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { useLayoutEffect, useRef, useState } from 'react';
import { ScrollArea } from '@shared/components/ui/scroll-area';

import { IconAction } from '@/components/icon-action';

import type { Tone } from './map-marks';
import type { Focus } from './network-model';

import { Name } from './panel-parts';
import { StateMark } from './map-mark';
import { LinkName } from './link-parts';
import { rowClass, toneText } from './panel-text';

/** A node, a user or a link of a list, and what opens as it is picked. */
export interface ListRow {
  id: string;
  /** A link's other end. */
  to?: string;
  /** The state of a node or a user; a link has none. */
  tone?: Tone;
  focus: Focus;
  name: string;
  /** Where a node or a user is; what stands in one city names it once. */
  city?: string;
  state?: string;
}

/** A card keeps this many lines in view before it scrolls. Half a row at the fold tells that more follow. */
const LINES = 10;
const CARD_ROWS = 'max-h-[300px] pointer-coarse:max-h-[402px]';
const SHEET_ROWS = 'max-h-[198px]';

/**
 * What a mark or a line of the map stands for, or what has no place on it,
 * city by city where there are several: a card beside it, or on a phone a
 * sheet at the bottom. The map's engine puts the card in its place. Either
 * takes at most 46% of the map's height; a card in a short window takes 200
 * pixels, as far as there are as many.
 */
export function MapList({ closeLabel, grab, onClose, onPick, ref, rows, sheet, title, unplaced, ...props }: {
  title: string;
  rows: readonly ListRow[];
  sheet: boolean;
  /** It stands over the legend it was opened from, which it leaves in sight. */
  unplaced: boolean;
  /** Opened from the keyboard, it takes it. */
  grab: boolean;
  closeLabel: string;
  onClose: () => void;
  onPick: (focus: Focus) => void;
} & ComponentProps<'div'>) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLDivElement>(null);
  const heldRef = useRef(false);
  const [reached, setReached] = useState<string | null>(null);
  const cities = [...new Set(rows.map(row => row.city ?? ''))];
  const several = cities.length > 1;
  const groups = several
    ? cities.map(city => ({ head: city || '—', rows: rows.filter(row => (row.city ?? '') === city) }))
    : [{ head: title, rows }];
  const stop = rows.some(row => row.id === reached) ? reached : groups[0]!.rows[0]?.id;

  useLayoutEffect(() => {
    if (grab) listRef.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [grab]);
  // The row the keyboard was on may be gone once the list is drawn again; the list keeps the keyboard.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (heldRef.current && list && !list.contains(document.activeElement)) list.querySelector<HTMLElement>('button[tabindex="0"]')?.focus({ preventScroll: true });
  }, [rows]);

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    // The key that opened the list is still down: it does not go on to its first row.
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
    if (!['ArrowDown', 'ArrowRight', 'ArrowLeft', 'ArrowUp', 'End', 'Home'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    const buttons = [...listRef.current!.querySelectorAll('button')];
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    let next = (index + (event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    buttons[next]!.focus();
  };

  const row = ({ focus, id, name, state, to, tone }: ListRow) => (
    <button
      className={cn(
        rowClass, 'grid-cols-1 gap-2 px-2', tone && 'grid-cols-[14px_minmax(0,1fr)]',
        unplaced && 'grid-cols-[14px_minmax(0,1fr)_auto]',
      )}
      key={id}
      // The second click of a double click on a mark lands on the list that came up under it.
      onClick={({ detail }) => {
        if (detail < 2) onPick(focus);
      }}
      onFocus={() => setReached(id)}
      tabIndex={id === stop ? 0 : -1}
      type='button'
    >
      {tone ? <StateMark className='justify-self-center' tone={tone} /> : null}
      {to === undefined ? <Name>{name}</Name> : <LinkName from={name} to={to} />}
      {tone && (
        <span
          className={cn(
            'ps-2 text-xs text-[var(--color-text-secondary)] tabular-nums', toneText[tone],
            (!unplaced || tone === 'imported' || tone === 'user') && 'sr-only',
          )}
        >
          {tone === 'imported' ? t('network.legend.imported') : state}
        </span>
      )}
    </button>
  );

  return (
    <div
      {...props}
      aria-label={title}
      className={cn(
        'pointer-events-auto absolute z-[6] cursor-default border border-border bg-popover text-popover-foreground shadow-[var(--shadow-popover)] dark:border-t-[var(--color-border-strong)]',
        // It fades in where it stands: the engine moves it, so nothing else may.
        'flex flex-col transition-opacity duration-[var(--dur-micro)] starting:opacity-0 motion-reduce:transition-none',
        sheet
          // A legend of two rows leaves it less.
          ? 'inset-x-2 bottom-14 max-h-[46%] rounded-[var(--radius-window)] group-has-data-[level=3]/map:bottom-[70px]'
          : 'top-0 left-0 max-h-[min(calc(100%-var(--below,16px)),max(46%,200px))] w-max max-w-72 min-w-52 rounded-[var(--radius-card)] p-1',
        unplaced && '[--below:66px] group-has-data-[level=2]/map:[--below:114px] sm:[@media(max-height:500px)]:[--below:66px]!',
      )}
      data-float=''
      ref={ref}
      role='group'
      // The engine moves it into its place before it is seen.
      style={sheet ? undefined : { transform: 'translate(-999px, -999px)' }}
    >
      {sheet
        ? (
            <header className='flex h-12 flex-none items-center gap-2 ps-4 pe-2 text-base'>
              <b className='min-w-0 flex-1 truncate font-semibold' title={title}>{title}</b>
              <IconAction label={closeLabel} onClick={onClose}><X aria-hidden='true' /></IconAction>
            </header>
          )
        : null}
      <ScrollArea
        className='flex-1'
        contentClassName={sheet ? 'px-2 pb-2' : undefined}
        viewportClassName={sheet ? SHEET_ROWS : rows.length + groups.length > LINES ? CARD_ROWS : undefined}
        // Its rows take the keyboard.
        viewportProps={{ tabIndex: -1 }}
      >
        <div
          onBlur={() => {
            heldRef.current = false;
          }}
          onFocus={() => {
            heldRef.current = true;
          }}
          onKeyDown={move}
          ref={listRef}
        >
          {groups.map(({ head, rows }) => (
            <div aria-label={several ? head : undefined} key={head} role={several ? 'group' : undefined}>
              {sheet && !several ? null : <div aria-hidden='true' className='h-7 truncate px-2 text-xs/7 font-medium text-muted-foreground' title={head}>{head}</div>}
              {rows.map(row)}
            </div>
          ))}
        </div>
      </ScrollArea>
    </div>
  );
}

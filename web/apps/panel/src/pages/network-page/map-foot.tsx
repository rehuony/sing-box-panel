import type { ReactNode, Ref } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { ChevronUp, ExternalLink, Info } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover';
import { Fragment, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';

import type { NetworkPlaces } from '@/api/api-client';

import type { Tone } from './map-marks';

import { TONE_WORD } from './map-marks';
import { LineMark, StateMark } from './map-mark';
import { BarDivider, ViewBar } from './view-tools';

/** The order the legend has the states in: users, then nodes from well to away. */
const ORDER: readonly Tone[] = ['user', 'ok', 'warn', 'down', 'off', 'imported'];

/** What the legend holds to press: as tall as a finger needs on a touch screen, past its bar. */
const pressable = 'inline-flex h-7 flex-none cursor-pointer items-center rounded-[var(--radius-control)] outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)] pointer-coarse:relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2';

/** What the map shows now, which is all its legend explains. */
export interface Legend {
  /** Some line has no link left that works. */
  cut: boolean;
  links: boolean;
  broken: boolean;
  tracing: boolean;
  tones: ReadonlySet<Tone>;
}

function Item({ children, mark }: { children: string; mark: ReactNode }) {
  return (
    <span className='flex flex-none items-center gap-[7px] whitespace-nowrap max-sm:gap-[5px]'>
      {mark}
      {children}
    </span>
  );
}

/**
 * The map's foot: the legend at its start and the view's tools at its end.
 * Short of room the legend gives up the lines first, then takes a row of its
 * own, with what has no place and where places come from in the row above. A
 * phone starts there, and one too narrow for the states breaks that row. A low
 * window has no height for it, and a panel there stands over the bars.
 */
export function MapFoot({ children, geo, legend, onFit, onUnplaced, phone, ref, sheet, unplaced, unplacedOpen }: {
  /** The tools. */
  children: ReactNode;
  geo: NetworkPlaces['geo'] | undefined;
  legend: Legend;
  /** Its bars have changed their size. */
  onFit: () => void;
  onUnplaced: (keyboard: boolean) => void;
  phone: boolean;
  ref: Ref<HTMLDivElement>;
  /** On a phone a sheet stands where the upper row is. */
  sheet: boolean;
  /** How many nodes and users have no place on the map. */
  unplaced: number;
  unplacedOpen: boolean;
}) {
  const { t } = useTranslation();
  const footRef = useRef<HTMLDivElement>(null);
  const legendRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const tones = ORDER.filter(tone => legend.tones.has(tone));
  // How much the legend gives up starts over whenever what it holds or the room it has changes.
  const holds = [phone, t('network.legend.users'), ...tones, legend.links, legend.broken, legend.tracing, unplaced, geo?.city_release, geo?.last_error, width].join();
  const [fit, setFit] = useState({ holds: '', level: 0 });
  const [least, most] = phone ? [2, 3] : [0, 2];
  const level = fit.holds === holds ? fit.level : least;
  useImperativeHandle(ref, () => footRef.current!);

  useLayoutEffect(() => {
    const foot = footRef.current;
    if (!foot) return;
    const observer = new ResizeObserver(() => setWidth(foot.clientWidth));
    observer.observe(foot);
    // Letters of a font that has only now loaded take another width.
    let left = false;
    void document.fonts?.ready.then(() => {
      if (!left) setFit({ holds: '', level: 0 });
    });
    return () => {
      left = true;
      observer.disconnect();
    };
  }, []);
  useLayoutEffect(() => {
    const row = legendRef.current;
    if (row && level < most && row.scrollWidth > row.clientWidth + 1) setFit({ holds, level: level + 1 });
    else onFit();
  }, [holds, level, most, onFit, sheet]);

  const states = tones.map(tone => <Item key={tone} mark={<StateMark tone={tone} />}>{t(TONE_WORD[tone])}</Item>);
  const lines = level > 0
    ? []
    : [
        legend.links && <Item key='link' mark={<LineMark kind='link' />}>{t('network.legend.link')}</Item>,
        legend.broken && <Item key='broken' mark={<LineMark kind={legend.cut ? 'cut' : 'broken'} />}>{t('network.legend.broken')}</Item>,
        legend.tracing && <Item key='trace' mark={<LineMark kind='trace' />}>{t('network.legend.trace')}</Item>,
      ].filter(Boolean);
  const button = unplaced > 0
    ? (
        <button
          aria-expanded={unplacedOpen}
          className={cn(pressable, '-mx-2 gap-[3px] ps-2 pe-1.5 tabular-nums aria-expanded:bg-[var(--color-hover)]')}
          data-unplaced=''
          key='unplaced'
          onClick={({ detail }) => onUnplaced(detail === 0)}
          type='button'
        >
          {`${t('network.legend.unplaced')} ${unplaced}`}
          <ChevronUp aria-hidden='true' className='size-3 text-muted-foreground' />
        </button>
      )
    : null;
  // DB-IP Lite requires a link on the map that uses its results.
  const credit = geo?.city_release
    ? (
        <Popover>
          <PopoverTrigger aria-label={t('network.map.info')} className={cn(pressable, '-mx-2 px-2 text-muted-foreground aria-expanded:bg-[var(--color-hover)]')}>
            <Info aria-hidden className='size-4' />
          </PopoverTrigger>
          <PopoverContent align='start' aria-label={t('network.map.info')} className='w-auto p-1' side='top' sideOffset={12}>
            <a className='flex h-(--control-height-sm) items-center gap-2 rounded-md px-2 text-compact text-primary outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)]' href='https://db-ip.com' rel='noreferrer' target='_blank'>
              {t('network.attribution')}
              <ExternalLink aria-hidden className='size-3.5' />
            </a>
          </PopoverContent>
        </Popover>
      )
    : null;
  const wait = geo && !geo.city_release
    ? (
        <span className={cn('flex min-w-0 items-center gap-1.5 whitespace-nowrap', level < 2 && 'flex-none')} key='wait' title={geo.last_error ?? t('network.geoPending')}>
          <i aria-hidden='true' className='size-1.5 flex-none rounded-full bg-[var(--color-warning)]' />
          <span className='truncate'>{t(geo.last_error ? 'network.geoFailed' : 'network.geoPending')}</span>
        </span>
      )
    : null;
  const filled = (part: ReactNode) => (Array.isArray(part) ? part.length > 0 : Boolean(part));
  // A part's key is its place among all of them, so a button that has the keyboard stays as others come and go.
  const groups = (parts: readonly ReactNode[]) => parts.flatMap((part, index) => (filled(part)
    ? [
        // eslint-disable-next-line react/no-array-index-key -- the parts keep their order.
        <Fragment key={index}>
          {parts.slice(0, index).some(filled) ? <BarDivider /> : null}
          {part}
        </Fragment>,
      ]
    : []));
  const own = level >= 2;
  const upper = groups([!own && states, !own && lines, button, credit, !own && wait]);
  const lower = own ? groups([states, wait]) : [];
  // A finger reaches the button a little past its bar. Whether it all fits is read as soon as its gaps are set.
  const barClass = 'min-w-0 shrink overflow-hidden px-3 text-xs text-[var(--color-text-secondary)] transition-none pointer-coarse:overflow-visible';
  return (
    <div
      className='pointer-events-none absolute inset-x-3 bottom-3 z-[5] flex flex-col gap-2 max-sm:inset-x-2 max-sm:bottom-2 sm:[@media(max-height:500px)]:group-has-[>aside]/map:invisible'
      data-level={level}
      ref={footRef}
    >
      <div className={cn('flex items-end justify-between gap-2 max-sm:flex-wrap-reverse', sheet && 'invisible')}>
        {upper.length > 0 ? <ViewBar className={cn(barClass, 'gap-4', own && 'shrink-0 gap-3', level === 3 && 'gap-2')} ref={own ? undefined : legendRef}>{upper}</ViewBar> : null}
        <div className='ms-auto flex-none'>{children}</div>
      </div>
      {lower.length > 0
        ? (
            <ViewBar
              className={cn(
                barClass, 'gap-4 self-start sm:[@media(max-height:500px)]:hidden',
                // Many states share out a phone's whole width.
                level < 3 && tones.length > 4 && 'max-sm:w-full max-sm:justify-between max-sm:gap-1',
                level === 3 && 'h-auto w-full flex-wrap gap-x-3 gap-y-1 py-2',
              )}
              ref={legendRef}
            >
              {lower}
            </ViewBar>
          )
        : null}
    </div>
  );
}

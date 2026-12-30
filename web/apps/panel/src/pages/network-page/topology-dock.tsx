import type { ComponentProps, RefObject } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/button';
import { memo, useEffect, useRef, useState } from 'react';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { ChevronDown, LocateFixed, PanelLeftOpen, X } from 'lucide-react';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@shared/components/ui/popover';

import { IconAction } from '@/components/icon-action';
import { usePhoneLayout } from '@/hooks/use-phone-layout';

import type { NetworkSync } from './network-model';
import type { TopologyControls } from './topology-view';

import { ViewBar } from './view-tools';
import { syncError } from './network-model';
import { TopologyLibrary } from './topology-library';

type DockProps = Pick<ComponentProps<typeof TopologyLibrary>, 'empty' | 'graph' | 'model' | 'on' | 'selected'> & {
  sync: NetworkSync | null;
  controls: RefObject<TopologyControls | null>;
};

const syncColor = {
  applying: 'text-muted-foreground',
  pending: 'text-[var(--color-warning-text)]',
  issues: 'text-[var(--color-danger-text)]',
  planFailed: 'text-[var(--color-danger-text)]',
};

function SyncDetails({ anchor, graph, on, onLocate, open, setOpen, sync }: Pick<DockProps, 'graph' | 'on'> & {
  anchor: RefObject<HTMLDivElement | null>;
  sync: NetworkSync;
  open: boolean;
  setOpen: (open: boolean) => void;
  onLocate: (id: string) => void;
}) {
  const { t } = useTranslation();
  const phone = usePhoneLayout();
  const label = t('network.sync.details');
  const summary = t(`network.sync.summary.${sync.kind}`, { count: sync.nodes.length });
  const trigger = (
    <Button
      aria-description={summary}
      aria-expanded={open}
      aria-label={label}
      className='max-w-28 px-1.5'
      onClick={phone ? () => setOpen(!open) : undefined}
      size='sm'
      variant='flat'
    >
      <span className={cn('flex min-w-0 items-center gap-1.5 text-xs tabular-nums', syncColor[sync.kind])} role='status'>
        <span className='size-1.5 shrink-0 rounded-full bg-current' />
        <span className='truncate'>{summary}</span>
      </span>
      {phone && <ChevronDown aria-hidden className={cn('size-3.5', open && 'rotate-180')} />}
    </Button>
  );
  const list = (
    <ScrollArea
      aria-label={label}
      className='max-sm:col-span-full max-sm:row-start-2 max-sm:mb-2 max-sm:max-h-[min(14rem,28dvh)] max-sm:border-y'
      contentClassName='min-w-0! divide-y'
    >
      {(sync.kind === 'applying' || sync.kind === 'planFailed') && (
        <p className='px-3 py-2.5 text-compact text-muted-foreground'>{t(`network.sync.${sync.kind}`)}</p>
      )}
      {sync.nodes.map(({ id, name, state }) => {
        const place = graph.groupOf(id)?.id ?? id;
        const content = (
          <>
            <span aria-hidden className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', syncError(state) ? 'bg-destructive' : 'bg-[var(--color-warning)]')} />
            <span className='flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere'>
              <span className='font-medium'>{name}</span>
              <span className='text-xs text-muted-foreground'>{t(`network.sync.${state}`)}</span>
            </span>
          </>
        );
        const style = 'flex w-full items-start gap-2 px-3 py-2.5 text-start text-compact';
        if (!on.has(place)) return <p className={style} key={id}>{content}</p>;
        return (
          <button
            className={cn(style, 'cursor-pointer outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)]')}
            key={id}
            onClick={() => {
              setOpen(false);
              onLocate(place);
            }}
            title={t('network.topology.library.locate', { name: graph.nameOf(place) })}
            type='button'
          >
            {content}
            <LocateFixed aria-hidden className='size-4 shrink-0 self-center text-muted-foreground' />
          </button>
        );
      })}
    </ScrollArea>
  );
  if (phone) {
    return (
      <>
        {trigger}
        {open && list}
      </>
    );
  }
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger render={trigger} />
      <PopoverContent
        align='start'
        anchor={anchor}
        className='max-h-[min(22rem,var(--available-height))] w-[min(18rem,var(--available-width))] gap-0 overflow-hidden p-0'
        side='right'
        sideOffset={12}
      >
        <header className='flex h-11 shrink-0 items-center justify-between border-b ps-4 pe-2'>
          <PopoverTitle className='text-sm font-semibold'>{label}</PopoverTitle>
          <IconAction label={t('common.close')} onClick={() => setOpen(false)}><X aria-hidden /></IconAction>
        </header>
        {list}
      </PopoverContent>
    </Popover>
  );
}

/** Keep the library out of the sheet's drag and animation frames. */
export const TopologyDock = memo(({ controls, sync, ...props }: DockProps) => {
  const { t } = useTranslation();
  const dockRef = useRef<HTMLDivElement>(null);
  const [details, setDetails] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [narrow, setNarrow] = useState(() => window.matchMedia('(width < 64rem)').matches);
  useEffect(() => {
    const query = window.matchMedia('(width < 64rem)');
    const update = () => {
      setDrawer(false);
      setNarrow(query.matches);
    };
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!drawer) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (details) setDetails(false);
      else setDrawer(false);
      event.preventDefault();
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [details, drawer]);

  const open = narrow ? drawer : !collapsed;
  if (details && (!open || !sync)) setDetails(false);
  const toggle = () => narrow ? setDrawer(!drawer) : setCollapsed(!collapsed);
  const place = (id: string) => {
    setDrawer(false);
    controls.current?.place(id);
  };
  return (
    <>
      {!open && (
        <ViewBar className='absolute start-3 top-3 z-10 rounded-xl p-1 max-sm:start-2 max-sm:top-2' data-overlay>
          <IconAction className='relative' label={t('network.topology.library.open')} onClick={toggle}>
            <PanelLeftOpen aria-hidden='true' />
            {sync && <span className={cn('absolute end-1 top-1 size-1.5 rounded-full bg-current ring-2 ring-card', syncColor[sync.kind])} />}
          </IconAction>
        </ViewBar>
      )}
      {drawer && (
        <div aria-hidden className='absolute inset-0 z-20 bg-[var(--color-scrim)]' onClick={toggle} />
      )}
      <div
        className={cn(
          'z-20 flex w-64 flex-none flex-col overflow-hidden rounded-[var(--radius-card)] border bg-card shadow-[var(--shadow-card)] dark:border-t-[var(--color-border-strong)]',
          narrow
            ? 'absolute inset-y-3 start-3 max-w-[calc(100%-1rem)] shadow-[var(--shadow-panel)] max-sm:inset-y-2 max-sm:start-2'
            : 'my-3 ms-3',
          !open && 'hidden',
        )}
        data-overlay
        ref={dockRef}
      >
        <TopologyLibrary
          {...props}
          status={open && sync && (
            <SyncDetails
              anchor={dockRef}
              graph={props.graph}
              on={props.on}
              onLocate={place}
              open={details}
              setOpen={setDetails}
              sync={sync}
            />
          )}
          onAdd={place}
          onStart={(event, id) => controls.current?.startPlacement(event, id, () => setDrawer(false))}
          onClose={toggle}
          onCreate={() => {
            setDrawer(false);
            controls.current?.createGroup();
          }}
        />
      </div>
    </>
  );
});

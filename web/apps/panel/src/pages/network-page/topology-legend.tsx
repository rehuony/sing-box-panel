import { useState } from 'react';
import { cn } from '@shared/lib/utils';
import { ChevronUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover';

import { SearchField } from '@/components/search-field';

import type { Place } from './routing-graph';
import type { NetModel } from './network-model';

import { cityOf } from './network-model';
import { BarDivider, ViewBar } from './view-tools';
import { kindColor, usePlaceMeta } from './topology-names';

function Mark({ className, label }: { className: string; label: string }) {
  return (
    <span className='flex items-center gap-[7px] whitespace-nowrap'>
      <i aria-hidden='true' className={className} />
      {label}
    </span>
  );
}

const swatch = 'size-3 rounded-[3px] border';
const tintedSwatch = cn(swatch, 'border-[color-mix(in_oklab,var(--k)_60%,var(--color-border))] bg-[color-mix(in_oklab,var(--k)_20%,var(--color-popover))]');

interface LegendProps {
  tray: Place[];
  model: NetModel;
  onBring: (id: string) => void;
}

export function TopologyLegend({ model, onBring, tray }: LegendProps) {
  const { t } = useTranslation();
  return (
    <ViewBar
      className={cn(
        'absolute bottom-3 left-3 cursor-default gap-3 rounded-xl p-1 max-sm:bottom-2 max-sm:left-2 @max-[460px]:bottom-14',
        tray.length === 0 && '@max-[760px]:hidden',
      )}
      data-overlay
    >
      <div className='flex items-center gap-3 px-2 text-xs text-[var(--color-text-secondary)] @max-[760px]:hidden'>
        <Mark className={cn(tintedSwatch, kindColor.client)} label={t('network.topology.kind.client')} />
        <Mark className={cn(swatch, 'mb-0.5 h-2.5 border-[var(--color-border-strong)] bg-popover shadow-[0_3px_0_-1px_var(--color-popover),0_3px_0_0_var(--color-border-strong)]')} label={t('network.topology.kind.group')} />
        <Mark className={cn(swatch, 'border-[var(--color-border-strong)] bg-popover')} label={t('network.topology.kind.mine')} />
        <Mark className={cn(tintedSwatch, kindColor.imported)} label={t('network.topology.kind.imported')} />
        <div className='flex items-center gap-3 @max-[1000px]:hidden'>
          <BarDivider />
          <Mark className={cn(tintedSwatch, kindColor.direct)} label={t('network.topology.kind.direct')} />
          <Mark className={cn(tintedSwatch, kindColor.reject)} label={t('network.topology.kind.reject')} />
          <BarDivider />
          <Mark className='size-2 rounded-full bg-[var(--color-danger)]' label={t('network.legend.offline')} />
        </div>
      </div>
      {tray.length > 0 && (
        <>
          <BarDivider className='@max-[760px]:hidden' />
          <NodeTray model={model} onBring={onBring} tray={tray} />
        </>
      )}
    </ViewBar>
  );
}

function NodeTray({ model, onBring, tray }: LegendProps) {
  const { t, i18n } = useTranslation();
  const metaOf = usePlaceMeta();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const found = open
    ? tray.filter(place => !query || [
        place.name, place.protocol, cityOf(model.nodes.get(place.id)?.place, i18n.language), metaOf(model, place),
      ].join(' ').toLowerCase().includes(query))
    : [];
  const groups = [
    ['group', t('network.topology.kind.group')],
    ['fleet', t('network.topology.kind.mine')],
    ['imported', t('network.topology.kind.imported')],
  ] as const;
  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setSearch('');
      }}
      open={open}
    >
      <PopoverTrigger className='flex h-full cursor-pointer items-center gap-2 rounded-lg px-2 text-compact whitespace-nowrap hover:bg-accent focus-visible:outline-primary data-open:bg-accent'>
        {t('network.topology.tray')}
        <span className='text-xs text-muted-foreground tabular-nums'>{tray.length}</span>
        <ChevronUp aria-hidden='true' className='size-3.5 text-muted-foreground' />
      </PopoverTrigger>
      <PopoverContent
        align='end'
        aria-label={t('network.topology.tray')}
        className='max-h-(--available-height) w-[min(380px,calc(100vw-2rem))] gap-0 overflow-hidden rounded-xl p-0'
        side='top'
        sideOffset={12}
      >
        <div className='flex flex-none border-b p-1.5'>
          <SearchField label={t('network.topology.traySearch')} onValueChange={setSearch} value={search} />
        </div>
        <div className='max-h-[min(432px,48vh)] overflow-y-auto overscroll-contain px-1.5 pb-1.5' key={query}>
          {open && found.length === 0 && <p className='px-2.5 py-4 text-compact text-muted-foreground'>{t('network.topology.trayEmpty')}</p>}
          {groups.map(([kind, title]) => {
            const items = found.filter(place => place.kind === kind);
            if (!items.length) return null;
            return (
              <section aria-label={title} className='not-first:mt-1.5 not-first:border-t' key={kind}>
                <h3 className='sticky top-0 flex h-9 items-center justify-between bg-popover px-2.5 text-xs/4 font-medium text-muted-foreground'>
                  {title}
                  <span className='font-normal tabular-nums'>{items.length}</span>
                </h3>
                {items.map(place => (
                  <button
                    className='flex h-9 w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 text-start text-sm/5 font-normal hover:bg-accent focus-visible:bg-accent focus-visible:outline-none pointer-coarse:h-11'
                    key={place.id}
                    onClick={() => {
                      setOpen(false);
                      onBring(place.id);
                    }}
                    title={place.name}
                    type='button'
                  >
                    <span className='min-w-0 flex-1 truncate'>{place.name}</span>
                    <span className='max-w-32 truncate text-xs/4 text-muted-foreground'>{metaOf(model, place)}</span>
                  </button>
                ))}
              </section>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

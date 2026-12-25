import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/button';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { LocateFixed, PanelLeftClose, Plus, SearchX } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';

import { RailCount } from '@/components/rail';
import { IconAction } from '@/components/icon-action';
import { RegionState } from '@/components/region-state';
import { SearchField } from '@/components/search-field';

import type { NetModel } from './network-model';
import type { PlaceKind, RoutingGraph } from './routing-graph';

import { Name } from './panel-parts';
import { cityOf } from './network-model';
import { useNodeState } from './use-node-state';
import { DIRECT, REJECT } from './routing-graph';
import { ArrowIcon, PlaceMark } from './topology-sheet';
import { usePlaceMeta, usePlaceName } from './topology-names';

interface Entry {
  id: string;
  name: string;
  type?: string;
  state?: string;
  detail?: string;
  icon: ReactNode;
  kind: PlaceKind | 'terminal';
}

function moveFocus(event: KeyboardEvent<HTMLElement>) {
  const { key } = event;
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  const input = event.target instanceof HTMLInputElement;
  if (key !== 'ArrowUp' && key !== 'ArrowDown' && (input || (key !== 'Home' && key !== 'End'))) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-entry]')];
  const index = rows.indexOf(event.target as HTMLButtonElement);
  if (!rows.length || (!input && index < 0)) return;
  event.preventDefault();
  const next = key === 'ArrowDown' ? index + 1 : Math.max(0, index) - 1;
  rows.at(key === 'Home' ? 0 : key === 'End' ? -1 : next % rows.length)!.focus();
}

/** Built-in exits can be placed more than once. A place already on the sheet is a shortcut to it. */
export function TopologyLibrary({ empty, graph, model, on, onAdd, onClose, onCreate, onStart, selected, status }: {
  graph: RoutingGraph;
  empty?: string;
  model: NetModel;
  on: ReadonlySet<string>;
  selected?: string;
  status: ReactNode;
  onClose: () => void;
  onAdd: (id: string) => void;
  onStart: (event: PointerEvent<HTMLButtonElement>, id: string) => void;
  onCreate: () => void;
}) {
  const { i18n, t } = useTranslation();
  const nameOf = usePlaceName();
  const metaOf = usePlaceMeta();
  const stateOf = useNodeState();
  const [search, setSearch] = useState('');
  const [focused, setFocused] = useState<string>();
  const focusAfterAddRef = useRef<string | null>(null);
  const query = search.trim().toLowerCase();
  const types: Partial<Record<PlaceKind, string>> = {
    fleet: t('network.topology.library.managed'),
    imported: t('network.topology.kind.imported'),
  };
  const groups: Record<PlaceKind, Entry[]> = { client: [], group: [], fleet: [], imported: [] };
  for (const place of graph.places()) {
    const { id, group, kind } = place;
    const name = nameOf(graph, id);
    const type = types[kind];
    const node = model.nodes.get(id);
    const state = kind === 'fleet' && node ? stateOf(node) : undefined;
    const detail = place.protocol || metaOf(model, place);
    if (query && ![
      name, detail, type,
      cityOf(node?.place, i18n.language), state?.text, graph.catalog.imported.get(id)?.source,
      ...group?.members.map(member => graph.nameOf(member)) ?? [],
    ].join(' ').toLowerCase().includes(query)) {
      continue;
    }

    const icon = <PlaceMark place={place} tone={state?.tone} />;
    groups[kind].push({ id, name, kind, icon, type, detail, state: state?.text });
  }
  const exits = [DIRECT, REJECT] as const;
  const ordered: Entry[] = [...groups.client, ...groups.group, ...groups.fleet, ...groups.imported];
  if (query) {
    for (const id of exits) {
      const name = nameOf(graph, id);
      if (name.toLowerCase().includes(query)) ordered.push({ id, name, kind: 'terminal', icon: <ArrowIcon kind={id} /> });
    }
  }
  const sections = [
    { placed: true, title: t('network.topology.library.placed'), items: ordered.filter(item => on.has(item.id)) },
    { placed: false, title: t('network.topology.library.available'), items: ordered.filter(item => !on.has(item.id)) },
  ];
  const first = sections.find(section => section.items.length)?.items[0];
  const stop = ordered.some(item => item.id === focused) ? focused : first?.id;
  const start = (event: PointerEvent<HTMLButtonElement>, id: string) => {
    if (event.pointerType !== 'touch' && event.button === 0) onStart(event, id);
  };

  function renderEntry({ id, kind, name, icon, detail, state, type }: Entry, placed: boolean, previous?: Entry) {
    const action = t(placed ? 'network.topology.library.locate' : 'network.topology.library.add', { name });
    const divider = kind === 'imported' && previous?.kind === 'fleet';
    const Action = placed ? LocateFixed : Plus;
    return (
      <li className={cn(divider && 'mt-1 border-t pt-1')} key={id}>
        <Tooltip>
          <TooltipTrigger
            aria-current={selected === id || undefined}
            aria-description={type}
            aria-label={action}
            className={cn(
              'group/entry flex w-full touch-pan-y scroll-mt-9 items-center gap-2.5 rounded-[var(--radius-control)] px-2.5 text-start text-compact outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)] aria-[current=true]:bg-accent',
              placed ? 'h-12 cursor-pointer' : 'h-9 cursor-grab! active:cursor-grabbing! pointer-coarse:h-11',
            )}
            data-entry={id}
            onClick={(event) => {
              // When the keyboard moves a row to the other list, follow it there.
              if (!placed && kind !== 'terminal' && event.detail === 0) focusAfterAddRef.current = id;
              onAdd(id);
            }}
            onFocus={() => setFocused(id)}
            onPointerDown={event => !placed && start(event, id)}
            ref={(button) => {
              if (button && placed && focusAfterAddRef.current === id) {
                focusAfterAddRef.current = null;
                button.focus();
              }
            }}
            tabIndex={id === stop ? 0 : -1}
          >
            {icon}
            <span className='flex min-w-0 flex-1 flex-col'>
              <span className='flex min-w-0 font-medium'><Name>{name}</Name></span>
              {placed && detail && <span className='truncate text-xs text-muted-foreground'>{detail}</span>}
            </span>
            <span className='grid flex-none justify-items-end text-xs text-muted-foreground'>
              {!placed && detail && <span className='col-start-1 row-start-1 max-w-20 truncate group-hover/entry:invisible group-focus-visible/entry:invisible'>{detail}</span>}
              <Action aria-hidden className='invisible col-start-1 row-start-1 size-4 group-hover/entry:visible group-focus-visible/entry:visible' />
            </span>
          </TooltipTrigger>
          <TooltipContent className='max-w-80 wrap-anywhere' side='right'>
            {[action, type, state || detail].filter(Boolean).join(' · ')}
          </TooltipContent>
        </Tooltip>
      </li>
    );
  }

  return (
    <section aria-label={t('network.topology.library.title')} className='flex min-h-0 flex-1 flex-col select-none' onKeyDown={moveFocus} role='region'>
      <header className='flex h-11 flex-none items-center gap-1 ps-4 pe-2'>
        <h2 className='me-auto min-w-0 truncate text-sm font-semibold'>{t('network.topology.library.title')}</h2>
        {status}
        <IconAction label={t('network.topology.library.close')} onClick={onClose}><PanelLeftClose aria-hidden='true' /></IconAction>
      </header>
      <div className='flex shrink-0 flex-col gap-2.5 border-b px-2.5 pb-2.5'>
        <div className='flex'>
          <SearchField
            className='border-border bg-[var(--color-field)]'
            label={t('network.topology.library.search')}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229 || !query || !first) return;
              event.preventDefault();
              onAdd(first.id);
            }}
            onValueChange={setSearch}
            value={search}
          />
        </div>
        {!query && (
          <div className='grid grid-cols-3 gap-1.5'>
            {exits.map(id => (
              <Button
                aria-label={t('network.topology.library.add', { name: nameOf(graph, id) })}
                className='touch-pan-y cursor-grab! gap-1 bg-popover px-0 text-xs active:cursor-grabbing! [&_svg]:size-3.5'
                key={id}
                onClick={() => onAdd(id)}
                onPointerDown={event => start(event, id)}
                size='sm'
                variant='outline'
              >
                <ArrowIcon kind={id} />
                {nameOf(graph, id)}
              </Button>
            ))}
            <Button
              aria-label={t('network.topology.newGroup')}
              className='gap-1 bg-popover px-0 text-xs'
              onClick={onCreate}
              size='sm'
              variant='outline'
            >
              <Plus aria-hidden className='size-3.5' />
              {t('network.topology.kind.group')}
            </Button>
          </div>
        )}
      </div>
      <ScrollArea className='flex-1' contentClassName='flex min-w-0! flex-col px-1.5' key={query} viewportProps={{ tabIndex: -1 }}>
        {!first && <RegionState className='min-h-0 flex-1' icon={SearchX} title={t('network.topology.noMatches')} />}
        {sections.map(({ title, items, placed }) => !items.length
          ? null
          : (
              <section className='pb-1.5 not-first:border-t' key={title}>
                <header className='sticky top-0 z-10 flex h-9 items-center gap-2 bg-card ps-2.5 text-xs text-muted-foreground'>
                  <h3 className='font-medium'>{title}</h3>
                  <RailCount>{items.length}</RailCount>
                </header>
                <ul>
                  {items.map((entry, index) => renderEntry(entry, placed, items[index - 1]))}
                </ul>
              </section>
            ))}
        {!query && empty && <p className='border-t px-2.5 py-3 text-compact text-muted-foreground'>{empty}</p>}
      </ScrollArea>
    </section>
  );
}

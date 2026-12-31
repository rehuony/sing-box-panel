import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/button';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { ChevronRight, Folder, LocateFixed, PanelLeftClose, Plus, SearchX } from 'lucide-react';

import { RailCount } from '@/components/rail';
import { IconAction } from '@/components/icon-action';
import { RegionState } from '@/components/region-state';
import { SearchField } from '@/components/search-field';

import type { NetModel } from './network-model';
import type { Place, PlaceKind, RoutingGraph } from './routing-graph';

import { Name } from './panel-parts';
import { warning } from './panel-text';
import { cityOf } from './network-model';
import { useNodeState } from './use-node-state';
import { ArrowIcon, PlaceMark } from './routing-icons';
import { DIRECT, REJECT, stubOf } from './routing-graph';
import { inboundTitle, usePlaceMeta, usePlaceName } from './topology-names';

interface Entry {
  id: string;
  name: string;
  type?: string;
  state?: string;
  title?: string;
  detail?: string;
  icon?: ReactNode;
  hostName?: string;
  children?: Entry[];
  issue?: Place['issue'];
  /** Context rows have no standalone card to add or drag. */
  context?: 'source' | 'host';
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

/** A host and each of its inbounds have independent placement and drag targets. */
export function TopologyLibrary({ empty, graph, model, on, onAdd, onClose, onCreate, onStart, selected, status }: {
  graph: RoutingGraph;
  empty?: string;
  model: NetModel;
  on: ReadonlySet<string>;
  selected?: string;
  status: ReactNode;
  onClose: () => void;
  onAdd: (id: string) => void;
  onStart: (event: PointerEvent, id: string) => void;
  onCreate: () => void;
}) {
  const { i18n, t } = useTranslation();
  const nameOf = usePlaceName();
  const metaOf = usePlaceMeta();
  const stateOf = useNodeState();
  const [search, setSearch] = useState('');
  const [focused, setFocused] = useState<string>();
  const focusAfterAddRef = useRef<string | null>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const [foldedMatches, setFoldedMatches] = useState<ReadonlySet<string>>(() => new Set());
  const firstActionRef = useRef<HTMLButtonElement>(null);
  const query = search.trim().toLowerCase();
  const exits = [DIRECT, REJECT] as const;
  const available: Entry[] = [];

  function entry(place: Place): Entry {
    const { id, kind } = place;
    const name = nameOf(graph, id);
    const node = model.nodes.get(id);
    const state = kind === 'fleet' && node ? stateOf(node) : undefined;
    const type = kind === 'fleet'
      ? t('network.topology.library.hostRole')
      : place.host ? t('network.panel.inbound') : t(`network.topology.kind.${kind}` as const);
    let detail = place.protocol || metaOf(model, place);
    if (place.group) detail = `${place.group.members.length} · ${detail}`;
    if (node && state && !place.issue) {
      const status = state.tone === 'down'
        ? t('network.legend.failed')
        : state.tone === 'warn'
          ? t('network.legend.attention')
          : node.online ? t('nodes.state.online') : t('network.legend.offline');
      detail = [cityOf(node.place, i18n.language), status].filter(Boolean).join(' · ');
    }
    const title = place.host ? inboundTitle(model, id, name) : name;
    const hostName = place.host && graph.nameOf(place.host);
    return {
      id, name, title, hostName, type, detail, issue: place.issue, state: state?.text,
      icon: <PlaceMark place={place} tone={state?.tone} />,
    };
  }

  function matches(item: Entry) {
    if (!query) return true;
    const { id } = item;
    return [
      item.name, item.title, item.hostName, item.detail, item.type, item.state,
      graph.catalog.fleet.has(id) ? t('network.topology.library.managed') : '',
      cityOf(model.nodes.get(id)?.place, i18n.language), graph.catalog.imported.get(id)?.source,
      ...graph.group(id)?.members.flatMap((member) => {
        const proxy = graph.catalog.imported.get(member);
        return [nameOf(graph, member), proxy?.protocol, proxy?.source];
      }) ?? [],
    ].join(' ').toLowerCase().includes(query);
  }

  // Keep the client and groups first even when new placements precede saved routes.
  const placedByKind: Record<PlaceKind | 'terminal', Entry[]> = {
    client: [], group: [], fleet: [], imported: [], terminal: [],
  };
  for (const id of on) {
    const end = stubOf(id)?.end;
    if (end) {
      const item = { id, name: nameOf(graph, id), icon: <ArrowIcon kind={end} /> };
      if (matches(item)) placedByKind.terminal.push(item);
    } else {
      const place = graph.place(id)!;
      const item = entry(place);
      if (matches(item)) placedByKind[place.kind].push(item);
    }
  }
  const canvas = Object.values(placedByKind).flat();

  const inbounds = new Map<string, Entry[]>();
  const sources = new Map<string, Entry & { children: Entry[] }>();
  for (const place of graph.places()) {
    if (place.kind === 'fleet' || on.has(place.id)) continue;
    const item = entry(place);
    if (!matches(item)) continue;
    if (place.host) {
      const list = inbounds.get(place.host) ?? [];
      list.push(item);
      inbounds.set(place.host, list);
    } else if (place.kind === 'imported') {
      const { sourceID, source } = graph.catalog.imported.get(place.id)!;
      const id = sourceID!;
      if (!sources.has(id)) sources.set(id, { id, name: source || id, context: 'source', children: [] });
      sources.get(id)!.children.push(item);
    } else {
      available.push(item);
    }
  }

  for (const id of graph.catalog.fleet.keys()) {
    const host = graph.node(id)!;
    const children = inbounds.get(id);
    const group = graph.groupOf(id);
    // A placed or grouped host can still have unplaced entries.
    const item = entry(host);
    if (on.has(id) || group || host.issue || !matches(item)) {
      if (!children) continue;
      item.context = 'host';
      item.detail = group?.name ?? t('network.panel.inbound');
    }
    available.push({ ...item, children });
  }
  available.push(...sources.values());

  const collapsed = query ? foldedMatches : folded;
  const sections = [
    { id: 'placed', title: t('network.topology.library.placed'), items: canvas, count: canvas.length },
    {
      id: 'available',
      title: t('network.topology.library.available'),
      items: available,
      count: available.reduce((sum, item) => sum + Number(!item.context) + (item.children?.length ?? 0), 0),
    },
  ];
  const visible: Entry[] = [];
  for (const section of sections) {
    if (collapsed.has(section.id)) continue;
    for (const item of section.items) {
      if (!item.context) visible.push(item);
      if (item.children && !collapsed.has(item.id)) visible.push(...item.children);
    }
  }
  const noResults = !canvas.length && !available.length;
  const matchingExit = query
    ? exits.find((id) => {
        const name = nameOf(graph, id).toLowerCase();
        return name === query || (noResults && name.includes(query));
      })
    : undefined;
  const first = matchingExit ?? visible[0]?.id;
  const stop = visible.some(item => item.id === focused) ? focused : visible[0]?.id;
  const start = (event: PointerEvent, id: string) => {
    if (event.pointerType !== 'touch' && event.button === 0) onStart(event, id);
  };
  const toggle = (id: string) => {
    const next = new Set(collapsed);
    if (!next.delete(id)) next.add(id);
    if (query) setFoldedMatches(next);
    else setFolded(next);
  };

  function renderEntry(item: Entry, placed: boolean): ReactNode {
    const { id, name, title, icon, detail, state, type, children, context } = item;
    const subtitle = placed && item.hostName;
    const action = t(placed ? 'network.topology.library.locate' : 'network.topology.library.add', { name });
    const open = !collapsed.has(id);
    const draggable = !context && !placed;
    const body = {
      className: cn(
        'flex h-full min-w-0 flex-1 touch-pan-y items-center gap-2 rounded-[var(--radius-control)] ps-2 pe-1 text-start outline-none pointer-coarse:gap-1 pointer-coarse:pe-0',
        children && 'gap-1.5',
        children && 'cursor-pointer hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)]',
        draggable && !children && 'cursor-grab! active:cursor-grabbing!',
      ),
      onPointerDown: draggable ? (event: PointerEvent) => start(event, id) : undefined,
    };
    const content = (
      <>
        {context === 'source' ? <Folder aria-hidden className='size-4 shrink-0 text-muted-foreground' /> : icon}
        <Tooltip>
          <TooltipTrigger render={<span className='flex min-w-0 flex-1 flex-col' />}>
            <span className='flex min-w-0 items-center gap-1.5 font-medium'>
              <Name>{title ?? name}</Name>
              {children && <RailCount>{children.length}</RailCount>}
            </span>
            {subtitle && <span className='truncate text-xs text-muted-foreground'>{subtitle}</span>}
          </TooltipTrigger>
          <TooltipContent className='max-w-80 wrap-anywhere' side='right'>
            {[name, type, state || detail].filter(Boolean).join(' · ')}
          </TooltipContent>
        </Tooltip>
        {detail && (
          <span className={cn('max-w-20 truncate text-xs', item.issue ? warning : 'text-muted-foreground')}>
            {detail}
          </span>
        )}
        {children && <ChevronRight aria-hidden className={cn('size-3.5 shrink-0 text-muted-foreground', open && 'rotate-90')} />}
      </>
    );
    const foldLabel = children && (context === 'source'
      ? t(open ? 'network.topology.library.collapseSource' : 'network.topology.library.expandSource', { name })
      : t(open ? 'network.topology.library.collapse' : 'network.topology.library.expand', { name }));
    return (
      <li key={id}>
        <div
          className={cn(
            'flex items-center rounded-[var(--radius-control)] text-compact',
            subtitle ? 'h-12' : 'h-9 pointer-coarse:h-11',
            placed && selected === id && 'bg-accent',
          )}
        >
          {children
            ? (
                <button {...body} aria-expanded={open} aria-label={foldLabel} onClick={() => toggle(id)} type='button'>
                  {content}
                </button>
              )
            : <div {...body}>{content}</div>}
          {!context && (
            <IconAction
              aria-current={selected === id || undefined}
              aria-description={type}
              className={cn('size-7 scroll-mt-11 hover:text-primary focus-visible:text-primary pointer-coarse:size-11', placed && 'text-primary')}
              data-entry={id}
              label={action}
              onClick={(event) => {
                if (!placed && event.detail === 0) {
                  focusAfterAddRef.current = id;
                  if (collapsed.has('placed')) toggle('placed');
                }
                onAdd(id);
              }}
              onFocus={() => setFocused(id)}
              ref={(button) => {
                if (id === first) firstActionRef.current = button;
                if (button && placed && focusAfterAddRef.current === id) {
                  focusAfterAddRef.current = null;
                  button.focus();
                }
              }}
              size='icon-xs'
              tabIndex={id === stop ? 0 : -1}
            >
              {placed ? <LocateFixed aria-hidden className='size-3.5' /> : <Plus aria-hidden className='size-3.5' />}
            </IconAction>
          )}
        </div>
        {children && open && (
          <ul className='ms-4 border-s border-border ps-1 pointer-coarse:ps-0'>
            {children.map(child => renderEntry(child, false))}
          </ul>
        )}
      </li>
    );
  }

  return (
    <section aria-label={t('network.topology.library.title')} className='flex min-h-0 flex-1 flex-col select-none' onKeyDown={moveFocus} role='region'>
      <header className='grid flex-none grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-1'>
        <h2 className='ms-4 h-11 content-center truncate text-sm font-semibold'>{t('network.topology.library.title')}</h2>
        {status}
        <IconAction className='col-start-3 me-2' label={t('network.topology.library.close')} onClick={onClose}><PanelLeftClose aria-hidden='true' /></IconAction>
      </header>
      <div className='flex shrink-0 flex-col gap-2.5 border-b px-2.5 pb-2.5'>
        <div className='flex'>
          <SearchField
            className='border-border bg-[var(--color-field)]'
            label={t('network.topology.library.search')}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229 || !query || !first) return;
              event.preventDefault();
              firstActionRef.current?.focus();
            }}
            onValueChange={(value) => {
              setSearch(value);
              setFoldedMatches(new Set());
            }}
            value={search}
          />
        </div>
        <div className='grid grid-cols-3 gap-1.5'>
          {exits.map(id => (
            <Button
              aria-label={t('network.topology.library.add', { name: nameOf(graph, id) })}
              className={cn('touch-pan-y cursor-grab! gap-1 bg-popover px-0 text-xs active:cursor-grabbing! [&_svg]:size-3.5', matchingExit === id && 'border-primary bg-accent')}
              key={id}
              onClick={() => onAdd(id)}
              onPointerDown={event => start(event, id)}
              ref={id === first ? firstActionRef : undefined}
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
      </div>
      <ScrollArea className='flex-1' contentClassName='flex min-w-0! flex-col px-1.5' key={query} viewportProps={{ tabIndex: -1 }}>
        {noResults && !matchingExit && <RegionState className='min-h-0 flex-1' icon={SearchX} title={t('network.topology.noMatches')} />}
        {sections.map(({ id, title, items, count }) => {
          if (!count) return null;
          const open = !collapsed.has(id);
          return (
            <section className='pb-1.5 not-first:border-t' key={id}>
              <h3 className='sticky top-0 z-10 bg-card py-0.5'>
                <button
                  aria-expanded={open}
                  className='flex h-8 w-full items-center gap-2 rounded-[var(--radius-control)] px-2 text-xs font-medium text-muted-foreground outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)] pointer-coarse:h-11'
                  onClick={() => toggle(id)}
                  type='button'
                >
                  {title}
                  <span aria-hidden><RailCount>{count}</RailCount></span>
                  <ChevronRight aria-hidden className={cn('ms-auto size-3.5', open && 'rotate-90')} />
                </button>
              </h3>
              {open && <ul>{items.map(item => renderEntry(item, id === 'placed'))}</ul>}
            </section>
          );
        })}
        {!query && empty && <p className='border-t px-2.5 py-3 text-compact text-muted-foreground'>{empty}</p>}
      </ScrollArea>
    </section>
  );
}

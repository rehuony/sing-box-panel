import type { KeyboardEvent, ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Check, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';

import { IconAction } from '@/components/icon-action';
import { SearchField } from '@/components/search-field';

import type { TopologyActions } from './use-topology-actions';

import { Name } from './panel-parts';
import { cityOf } from './network-model';
import { usePlaceMeta } from './topology-names';
import { useNodeState } from './use-node-state';
import { CLIENT, DIRECT, REJECT } from './routing-graph';
import { ArrowIcon, PlaceMark, SetIcon } from './routing-icons';

export type Choice = { anchor: HTMLElement } & (
  | { kind: 'add'; unit: string }
  | { kind: 'target' | 'rest' | 'order'; key: string; follow?: boolean }
);

interface Option {
  id: string;
  label: string;
  trail: string;
  icon?: ReactNode;
  keywords?: string;
}

export function TopologyPicker({ actions, choice, onBack }: {
  actions: TopologyActions;
  choice: Choice;
  onBack: () => void;
}) {
  const { graph, model } = actions;
  const { t, i18n } = useTranslation();
  const meta = usePlaceMeta();
  const stateOf = useNodeState();
  const [search, setSearch] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const order = choice.kind === 'order';
  const line = choice.kind === 'add' ? undefined : graph.line(choice.key);
  const current = order ? line?.key : line?.target;
  const title = t(order ? 'network.panel.order' : 'network.panel.chooseTarget');

  useLayoutEffect(() => {
    const picked = listRef.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]');
    (inputRef.current ?? picked)?.focus({ preventScroll: true });
    picked?.scrollIntoView?.({ block: 'center' });
  }, []);

  // An undo may have removed the row while its picker was open.
  useLayoutEffect(() => {
    if (choice.kind !== 'add' && !line) onBack();
  }, [choice, line, onBack]);

  if (choice.kind !== 'add' && !line) return null;
  const unit = choice.kind === 'add' ? choice.unit : line!.unit;
  const ruled = graph.ruled(unit);
  const groups: { title?: string; items: Option[] }[] = [];
  if (order) {
    groups.push({
      items: ruled.map((item, index) => ({
        icon: <SetIcon icon={model.sets.get(item.sets[0]!)?.icon} />,
        id: item.key,
        label: item.sets.map(id => model.sets.get(id)?.name ?? id).join(t('common.listSeparator')),
        trail: t('network.panel.nth', { index: index + 1 }),
      })),
      title: t('network.panel.outOrder'),
    });
  } else {
    const items: Option[] = [
      { icon: <ArrowIcon kind='direct' />, id: DIRECT, label: t('network.topology.kind.direct'), trail: t(unit === CLIENT ? 'network.topology.directFromClient' : 'network.topology.directFromHere') },
      { icon: <ArrowIcon kind='reject' />, id: REJECT, label: t('network.topology.kind.reject'), trail: '' },
    ];
    const group: Option[] = [];
    const fleet: Option[] = [];
    const inbounds: Option[] = [];
    const imported: Option[] = [];
    for (const place of graph.places()) {
      if (place.kind === 'client' || place.id === unit || (place.id !== current && graph.why(unit, place.id))) continue;
      const node = model.nodes.get(place.id);
      const option = {
        icon: <PlaceMark place={place} tone={node && stateOf(node).tone} />,
        id: place.id,
        keywords: [place.protocol, cityOf(node?.place, i18n.language)].join(' '),
        label: place.name,
        trail: meta(model, place),
      };
      if (place.group) {
        group.push({ ...option, trail: t('network.topology.groupTrail', { count: place.group.members.length, mode: option.trail }) });
      } else if (place.kind === 'fleet') {
        fleet.push(option);
      } else if (place.host) {
        inbounds.push(option);
      } else {
        imported.push(option);
      }
    }
    groups.push(
      { items },
      { items: group, title: t('network.topology.kind.group') },
      { items: fleet, title: t('network.topology.kind.mine') },
      { items: inbounds, title: t('network.topology.kind.inbound') },
      { items: imported, title: t('network.topology.kind.imported') },
    );
  }
  const query = search.trim().toLowerCase();
  const visible = groups.map(({ items, title }) => ({
    items: items.filter(item => !query || [item.label, item.trail, item.keywords].join(' ').toLowerCase().includes(query)),
    title,
  })).filter(group => group.items.length);
  const merge = new Set(choice.kind === 'target' ? graph.lines(unit).map(item => item.target) : []);
  const pick = (id: string) => {
    onBack();
    if (id === current) return;
    if (choice.kind === 'add') actions.addLine(choice.anchor, unit, id);
    else if (choice.kind === 'order') actions.reorder(unit, line!.index, ruled.findIndex(item => item.key === id));
    else if (choice.kind === 'rest') actions.setRest(unit, id);
    else actions.moveLine(line!, id, choice.follow);
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return;
    if (event.key === 'Backspace' || event.key === 'Delete') event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onBack();
      return;
    }
    if (event.key === 'Enter' && event.target === inputRef.current) {
      event.preventDefault();
      if (query && visible.length) pick(visible[0]!.items[0]!.id);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const rows = [...listRef.current!.querySelectorAll('button')];
    const at = rows.findIndex(row => row === event.target);
    const next = event.key === 'ArrowDown' ? at + 1 : at < 0 ? rows.length - 1 : at - 1;
    if (next < 0 && inputRef.current) inputRef.current.focus();
    else rows[(next + rows.length) % rows.length]?.focus();
  };
  return (
    <div className='flex min-h-0 flex-col' onKeyDown={keys}>
      <header className='flex flex-none items-center gap-1.5 p-2'>
        <IconAction label={t('network.panel.back')} onClick={onBack}><ArrowLeft aria-hidden='true' /></IconAction>
        <h2 className='flex-1 text-base font-semibold'>{title}</h2>
        <IconAction label={t('common.close')} onClick={() => actions.pick(null)}><X aria-hidden='true' /></IconAction>
      </header>
      {!order && (
        <div className='flex flex-none border-b px-2 pb-2'>
          <SearchField label={t('network.panel.searchTarget')} onValueChange={setSearch} ref={inputRef} value={search} />
        </div>
      )}
      <div className='max-h-[min(432px,48vh)] overflow-y-auto overscroll-contain px-1.5 pb-1.5' key={query} ref={listRef}>
        {!visible.length && <p className='px-2.5 py-4 text-compact text-muted-foreground' role='status'>{t('network.topology.noMatches')}</p>}
        {visible.map(({ items, title }) => (
          <section className='not-first:mt-1 not-first:border-t' key={title ?? 'actions'}>
            {title && (
              <h3 className='sticky top-0 z-10 flex h-9 items-center justify-between bg-popover px-2.5 text-xs/4 font-medium text-muted-foreground'>
                {title}
                <span className='font-normal tabular-nums'>{items.length}</span>
              </h3>
            )}
            {items.map(({ icon, id, label, trail }) => (
              <button
                aria-pressed={id === current}
                className={cn(
                  'flex h-9 w-full scroll-mt-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-start text-sm/5 hover:bg-[var(--color-hover)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary pointer-coarse:h-11',
                  'aria-pressed:bg-accent aria-pressed:font-medium aria-pressed:text-primary [&_svg]:size-4',
                )}
                key={id}
                onClick={() => pick(id)}
                title={label}
                type='button'
              >
                {icon}
                <span className='flex min-w-0 flex-1'><Name>{label}</Name></span>
                <span className='max-w-[43%] truncate text-xs font-normal text-muted-foreground'>{id !== current && merge.has(id) ? t('network.panel.merge') : trail}</span>
                {id === current && <Check aria-hidden='true' className='flex-none' />}
              </button>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}

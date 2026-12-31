import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { Handle, Position } from '@xyflow/react';
import { ArrowUpRight, Ban, Check, ChevronDown, Layers2, Plus, Server, Users, X } from 'lucide-react';

import type { NetModel } from './network-model';
import type { End, Line, Place, RoutingGraph } from './routing-graph';

import { Name } from './panel-parts';
import { StateMark } from './map-mark';
import { useNodeState } from './use-node-state';
import { CLIENT, DIRECT, isEnd } from './routing-graph';
import { ArrowIcon, ProxyIcon, RestIcon, SetIcon } from './routing-icons';
import { inboundTitle, kindColor, usePlaceMeta, usePlaceName } from './topology-names';

/** A tinted face in a kind's colour: a soft fill and a border toward it, stronger on the dark theme. */
const tinted = 'border-[color-mix(in_oklab,var(--k)_42%,var(--color-border))] bg-[color-mix(in_oklab,var(--k)_9%,var(--color-popover))] dark:border-[color-mix(in_oklab,var(--k)_50%,var(--color-border))] dark:bg-[color-mix(in_oklab,var(--k)_17%,var(--color-popover))]';

/** A card: the place itself, its name, where it is and, for a group, its members. */
export function Card({
  aim,
  collapsed,
  onToggle,
  onConnect,
  onRemove,
  connecting,
  dim,
  dragging,
  exit,
  joinHint,
  model,
  graph,
  onKeyDown,
  onOpen,
  place,
  pressed,
  refused,
  routes,
  style,
  tabIndex,
}: {
  collapsed: boolean;
  onToggle: () => void;
  onConnect: () => void;
  onRemove?: () => void;
  connecting: boolean;
  aim: boolean;
  dim: boolean;
  dragging: boolean;
  exit: boolean;
  joinHint: string | null;
  model: NetModel;
  graph: RoutingGraph;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onOpen: (event: MouseEvent) => void;
  place: Place;
  pressed: boolean;
  refused: boolean;
  routes: boolean;
  style?: CSSProperties;
  tabIndex: number;
}) {
  const { t } = useTranslation();
  const metaOf = usePlaceMeta();
  const placeName = usePlaceName();
  const name = placeName(graph, place.id);
  const group = place.group;
  const mode = metaOf(model, place);
  const meta = place.kind === 'fleet' && !place.issue && graph.lines(CLIENT).some(line => line.target === place.id)
    ? t('network.topology.allInbounds')
    : group ? t('network.topology.groupTrail', { count: group.members.length, mode }) : mode;
  const kind = place.kind === 'fleet' || place.host ? null : place.kind;
  const node = !place.issue && model.nodes.get(place.id);
  const stateOf = useNodeState();
  return (
    <div
      className={cn(
        'group/card absolute top-0 left-0 w-49 transition-opacity duration-150 ease-out',
        (dim || refused) && 'opacity-30',
        dragging && 'pointer-events-none z-[5] [&_*]:cursor-grabbing',
      )}
      data-card={place.id}
      style={style}
    >
      <div
        className={cn(
          'cursor-grab active:cursor-grabbing overflow-hidden rounded-xl border border-border bg-popover select-none has-[:focus-visible]:border-primary!',
          place.kind === 'client' && 'rounded-full',
          kind && cn(kindColor[kind], tinted),
          group && collapsed && cn('shadow-[0_4px_0_-1px_var(--color-popover),0_4px_0_0_var(--color-border)]', kind && 'shadow-[0_4px_0_-1px_color-mix(in_oklab,var(--k)_9%,var(--color-popover)),0_4px_0_0_color-mix(in_oklab,var(--k)_42%,var(--color-border))]'),
          dragging && 'border-[var(--color-border-strong)] shadow-[var(--shadow-popover)]',
          place.issue && 'border-dashed border-[var(--color-warning)]!',
          (pressed || aim) && 'border-primary! ring-2 ring-primary/20',
          aim && 'bg-accent!',
        )}
        onClick={onOpen}
      >
        <div className='flex items-center'>
          <button
            aria-label={[name, meta].filter(Boolean).join(', ')}
            aria-pressed={pressed}
            className={cn('flex h-14.5 min-w-0 flex-1 cursor-grab active:cursor-grabbing items-center gap-2 px-3 text-start whitespace-nowrap outline-none', group && 'pe-0')}
            data-card-head={place.id}
            onKeyDown={onKeyDown}
            tabIndex={tabIndex}
            type='button'
          >
            {place.kind === 'client'
              ? <span className='grid size-10 flex-none place-items-center rounded-full bg-[color-mix(in_oklab,var(--k)_16%,transparent)]'><Users aria-hidden='true' className='size-5 text-[var(--k)]' /></span>
              : group
                ? <Layers2 aria-hidden='true' className='size-5 flex-none text-[var(--k,var(--color-text-secondary))]' />
                : place.kind === 'imported'
                  ? <ProxyIcon className='size-5' manual={!!place.host} />
                  : (
                      <span className='relative flex-none'>
                        <Server aria-hidden='true' className='size-5 text-[var(--color-text-secondary)]' />
                        {node && <StateMark className='absolute -end-1 -bottom-1 rounded-full bg-popover' tone={stateOf(node).tone} />}
                      </span>
                    )}
            <span className='grid min-w-0 flex-1'>
              <b className='truncate text-sm font-semibold' title={name}>{place.host ? <Name>{inboundTitle(model, place.id, name)}</Name> : name}</b>
              <span className={cn('truncate text-xs/4 text-muted-foreground tabular-nums', place.issue && 'text-[var(--color-warning-text)]')}>{meta}</span>
            </span>
            {exit
              ? <ArrowUpRight aria-label={t('network.topology.exitTip')} className={cn('size-3.5 flex-none text-[var(--k)]', kindColor.direct)} />
              : null}
          </button>
          {group && (
            <button
              aria-expanded={!collapsed}
              aria-label={t(collapsed ? 'network.topology.expandMembers' : 'network.topology.collapseMembers', { name })}
              className='nodrag me-1 grid size-8 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none hover:bg-[var(--color-hover)] focus-visible:text-primary pointer-coarse:size-11'
              data-fold
              onClick={(event) => {
                event.stopPropagation();
                onToggle();
              }}
              type='button'
            >
              <ChevronDown aria-hidden='true' className={cn('size-4', !collapsed && 'rotate-180')} />
            </button>
          )}
        </div>
        {group && !collapsed
          ? (
              <div className={cn('bg-popover py-1 shadow-[inset_0_1px_var(--color-border)]', kind && 'shadow-[inset_0_1px_color-mix(in_oklab,var(--k)_30%,var(--color-border))]')}>
                {group.members.length > 0
                  ? group.members.map((member, index) => {
                      const first = index === 0 && group.mode === 'select';
                      const each = model.nodes.get(member);
                      const issue = graph.catalog.issues?.get(member);
                      const tone = issue ? 'warn' : each ? stateOf(each).tone : 'imported';
                      const memberName = placeName(graph, member);
                      const manual = model.inbounds.has(member);
                      return (
                        <div
                          className={cn('flex h-6.5 items-center gap-2 px-3 text-xs whitespace-nowrap text-muted-foreground', first && 'text-foreground', tone === 'off' && 'text-[var(--color-text-faint)]')}
                          key={member}
                          title={issue ? t(`network.canvas.${issue}`) : first ? t('network.topology.memberDefault', { name: memberName }) : undefined}
                        >
                          {isEnd(member)
                            ? <ArrowIcon className='-mx-0.5 size-3.5' kind={member} />
                            : group.kind === 'imported' && !issue
                              ? <ProxyIcon className='-mx-0.5 size-3.5' manual={manual} />
                              : <StateMark className='size-2.5' tone={tone} />}
                          <span className='min-w-0 flex-1 truncate' title={memberName}>{manual ? <Name>{memberName}</Name> : memberName}</span>
                          {issue ? <span className='text-[var(--color-warning-text)]'>{t(`network.canvas.${issue}`)}</span> : first ? <Check aria-hidden='true' className='size-3 flex-none text-[var(--color-text-secondary)]' /> : null}
                        </div>
                      );
                    })
                  : <div className='flex h-6.5 items-center px-3 text-xs text-[var(--color-text-faint)]'>{t('network.topology.dropToJoin')}</div>}
              </div>
            )
          : null}
      </div>
      {onRemove && <RemoveCard name={name} onRemove={onRemove} />}
      {routes && (
        <Handle className='topology-port' position={Position.Right} type='source'>
          <button
            aria-label={t('network.topology.connect', { name })}
            aria-pressed={connecting}
            className={cn(
              'group/port absolute top-1/2 left-1/2 z-[6] grid size-8 -translate-1/2 cursor-crosshair touch-none place-items-center rounded-full outline-none pointer-coarse:size-11',
              'text-[var(--color-map-line)] hover:text-primary focus-visible:text-primary',
            )}
            data-port={place.id}
            onClick={onConnect}
            tabIndex={tabIndex}
            title={t('network.topology.portTip')}
            type='button'
          >
            <span className={cn(
              'grid size-3.5 place-items-center rounded-full border-2 border-current bg-popover transition-transform duration-150 motion-reduce:transition-none pointer-coarse:size-5',
              'group-hover/port:scale-150 group-hover/port:border-primary group-hover/port:bg-primary group-hover/port:text-primary-foreground',
              'group-focus-visible/port:scale-150 group-focus-visible/port:border-primary',
              connecting && 'scale-150 border-primary bg-primary text-primary-foreground',
            )}
            >
              <Plus aria-hidden className='size-2.5 pointer-coarse:size-3.5' strokeWidth={2.5} />
            </span>
          </button>
        </Handle>
      )}
      {joinHint
        ? <span className='pointer-events-none absolute -top-8.5 left-1/2 h-6.5 -translate-x-1/2 rounded-[var(--radius-control)] bg-foreground px-2.5 text-xs/6.5 whitespace-nowrap text-background'>{joinHint}</span>
        : null}
    </div>
  );
}

function RemoveCard({ name, onRemove }: { name: string; onRemove: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      aria-label={t('network.topology.removeCard', { name })}
      className='nodrag absolute -top-3 -end-2 z-10 grid size-7 cursor-pointer place-items-center rounded-full border bg-popover text-muted-foreground opacity-0 group-focus-within/card:opacity-100 group-hover/card:opacity-100 hover:text-foreground focus-visible:border-primary focus-visible:opacity-100 focus-visible:outline-none pointer-coarse:opacity-100 pointer-coarse:after:absolute pointer-coarse:after:-inset-2'
      data-remove
      onClick={onRemove}
      type='button'
    >
      <X aria-hidden className='size-3.5' />
    </button>
  );
}

/**
 * The label keeps touch drags for reordering. A blanket nopan class on
 * this portal would also block middle-button panning over the label.
 */
export function LineLabel({
  reorderable, drop,
  conflict,
  highlight,
  dim,
  label,
  line,
  model,
  on,
  onClick,
  style,
}: {
  conflict: boolean;
  reorderable: boolean;
  drop: boolean;
  highlight: boolean;
  dim: boolean;
  label: string;
  line: Line;
  model: NetModel;
  on: boolean;
  onClick: (event: MouseEvent) => void;
  style?: CSSProperties;
}) {
  const { t } = useTranslation();
  const [first] = line.sets;
  const set = first ? model.sets.get(first) : undefined;
  const fallback = t(line.count === 1 ? 'network.topology.allTraffic' : 'network.topology.restTraffic');
  return (
    <button
      aria-label={label}
      aria-pressed={on}
      className={cn(
        'nodrag pointer-events-auto absolute top-0 left-0 flex h-7 w-35 cursor-pointer touch-none items-center rounded-md text-compact font-medium whitespace-nowrap outline-none focus-visible:inset-ring focus-visible:inset-ring-primary',
        reorderable && 'cursor-grab',
        dim && 'opacity-40',
        drop && 'bg-accent inset-ring inset-ring-primary',
      )}
      data-highlight={highlight || undefined}
      data-label={line.key}
      onClick={onClick}
      onTouchStartCapture={event => event.stopPropagation()}
      style={style}
      tabIndex={-1}
      title={label}
      type='button'
    >
      <span className={cn(
        'flex origin-left items-center gap-1.5 tabular-nums [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground',
        line.sets.length > 1 && 'gap-1',
        !first && 'text-[var(--color-text-secondary)]',
        (highlight || drop) && 'text-foreground [&>svg]:text-primary',
      )}
      >
        {first ? <SetIcon icon={set?.icon} /> : <RestIcon />}
        <span className='truncate'>{set?.name ?? first ?? fallback}</span>
        {line.sets.length > 1 && <span className='shrink-0 text-xs text-muted-foreground'>{`+${line.sets.length - 1}`}</span>}
        {first && line.rest && (
          <span className='shrink-0 border-s border-[var(--color-border-strong)] ps-1.5 text-xs text-muted-foreground'>
            {t('network.topology.rest')}
          </span>
        )}
        {conflict && <i aria-hidden='true' className='size-1.5 flex-none rounded-full bg-[var(--color-warning)]' />}
      </span>
    </button>
  );
}

/** A terminal stands on its own until its first connection gives it an owner. */
export function Stub({ aim, dim, id, kind, label, line, onClick, onRemove, pressed, style }: {
  id: string;
  kind: End;
  dim?: boolean;
  aim?: boolean;
  label: string;
  line?: Line;
  pressed?: boolean;
  onClick: (event: MouseEvent) => void;
  onRemove?: () => void;
  style?: CSSProperties;
}) {
  const { t } = useTranslation();
  const Icon = kind === DIRECT ? ArrowUpRight : Ban;
  return (
    <div className='group/card absolute top-0 left-0 h-11 w-27 active:z-[5]' data-stub={id} style={style}>
      <button
        aria-label={label}
        aria-pressed={pressed}
        className={cn(
          'flex size-full cursor-grab touch-none items-center gap-2 rounded-xl border ps-2 text-compact font-medium whitespace-nowrap outline-none',
          kindColor[kind],
          'border-[color-mix(in_oklab,var(--k)_28%,var(--color-border))] bg-popover active:cursor-grabbing active:shadow-[var(--shadow-popover)]',
          'transition-opacity duration-150 ease-out focus-visible:border-primary',
          !line && 'border-dashed border-[var(--k)]',
          pressed && 'border-primary! ring-2 ring-primary/20',
          dim && 'opacity-30',
          aim && 'border-solid border-primary! bg-accent!',
        )}
        onClick={onClick}
        tabIndex={line ? -1 : 0}
        title={label}
        type='button'
      >
        <span className='grid size-7 flex-none place-items-center rounded-full bg-[color-mix(in_oklab,var(--k)_15%,transparent)]'>
          <Icon aria-hidden='true' className='size-4 text-[var(--k)]' />
        </span>
        {t(`network.topology.kind.${kind}`)}
      </button>
      {onRemove && <RemoveCard name={label} onRemove={onRemove} />}
    </div>
  );
}

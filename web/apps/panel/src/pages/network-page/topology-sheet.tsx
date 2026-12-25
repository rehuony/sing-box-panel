import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Ban, Check, ChevronDown, CornerDownRight, Globe, Layers2, Plus, Server, Users, X } from 'lucide-react';

import { ruleSetIcon } from '@/constants/rule-set-icons';

import type { Tone } from './map-marks';
import type { NetModel } from './network-model';
import type { End, Line, Place } from './routing-graph';

import { StateMark } from './map-mark';
import { DIRECT } from './routing-graph';
import { useNodeState } from './use-node-state';
import { kindColor, usePlaceMeta } from './topology-names';

/** Direct or reject, in its colour. */
export function ArrowIcon({ kind }: { kind: 'direct' | 'reject' }) {
  const Icon = kind === 'direct' ? ArrowUpRight : Ban;
  return <Icon aria-hidden='true' className={cn('text-[var(--k)]', kindColor[kind])} />;
}

export function GroupIcon() {
  return <Layers2 aria-hidden='true' />;
}

export function RestIcon() {
  return <CornerDownRight aria-hidden='true' />;
}

/** A rule set's icon, at the size of what holds it. */
export function SetIcon({ className, icon }: { className?: string; icon: string | undefined }) {
  const found = ruleSetIcon(icon);
  return <found.Icon aria-hidden='true' className={className} stroke={1.75} />;
}

/** A tinted face in a kind's colour: a soft fill and a border toward it, stronger on the dark theme. */
const tinted = 'border-[color-mix(in_oklab,var(--k)_42%,var(--color-border))] bg-[color-mix(in_oklab,var(--k)_9%,var(--color-popover))] dark:border-[color-mix(in_oklab,var(--k)_50%,var(--color-border))] dark:bg-[color-mix(in_oklab,var(--k)_17%,var(--color-popover))]';

/** The same type and state marks lead the library and the destination picker. */
export function PlaceMark({ place, tone }: { place: Place; tone?: Tone }) {
  if (place.kind === 'client') return <Users aria-hidden className={cn('size-4 flex-none text-[var(--k)]', kindColor.client)} />;
  if (place.kind === 'imported') return <Globe aria-hidden className={cn('size-4 flex-none text-[var(--k)]', kindColor.imported)} />;
  if (place.group) {
    return <Layers2 aria-hidden className={cn('size-4 flex-none text-[var(--k,var(--color-text-secondary))]', place.group.kind === 'imported' && kindColor.imported)} />;
  }
  return (
    <span aria-hidden className='relative flex-none text-muted-foreground'>
      <Server className='size-4' />
      {tone && <StateMark className='absolute -end-1 -bottom-1 size-2.5! rounded-full bg-card' tone={tone} />}
    </span>
  );
}

const port = cn(
  'absolute z-[6] grid size-3.5 -translate-1/2 cursor-crosshair touch-none place-items-center rounded-full',
  'before:size-[11px] before:rounded-full before:border-2 before:border-popover before:bg-primary before:transition-transform before:duration-150 before:content-[""] hover:before:scale-125',
  'after:absolute after:-inset-[5px] after:content-[""]',
);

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
  nameOf,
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
  nameOf: (id: string) => string;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onOpen: () => void;
  place: Place;
  pressed: boolean;
  refused: boolean;
  routes: boolean;
  style: CSSProperties;
  tabIndex: number;
}) {
  const { t } = useTranslation();
  const metaOf = usePlaceMeta();
  const name = place.kind === 'client' ? t('network.topology.kind.client') : place.name;
  const group = place.group;
  const mode = metaOf(model, place);
  const meta = group ? t('network.topology.groupTrail', { count: group.members.length, mode }) : mode;
  const kind = place.kind === 'client' || place.kind === 'imported' || group?.kind === 'imported' ? (place.kind === 'client' ? 'client' : 'imported') : null;
  const node = model.nodes.get(place.id);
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
          'cursor-pointer overflow-hidden rounded-xl border border-border bg-popover select-none has-[:focus-visible]:border-primary!',
          place.kind === 'client' && 'rounded-full',
          'group-hover/card:border-[var(--color-border-strong)]',
          kind && cn(kindColor[kind], tinted, 'group-hover/card:border-[color-mix(in_oklab,var(--k)_72%,var(--color-border))]'),
          group && collapsed && cn('shadow-[0_4px_0_-1px_var(--color-popover),0_4px_0_0_var(--color-border)]', kind && 'shadow-[0_4px_0_-1px_color-mix(in_oklab,var(--k)_9%,var(--color-popover)),0_4px_0_0_color-mix(in_oklab,var(--k)_42%,var(--color-border))]'),
          dragging && 'border-[var(--color-border-strong)] shadow-[var(--shadow-popover)]',
          (pressed || aim) && 'border-primary!',
          aim && 'bg-accent!',
        )}
        onClick={onOpen}
      >
        <div className='flex items-center'>
          <button
            aria-label={[name, meta].filter(Boolean).join(', ')}
            aria-pressed={pressed}
            className={cn('flex h-14.5 min-w-0 flex-1 cursor-pointer items-center gap-2 px-3 text-start whitespace-nowrap outline-none', group && 'pe-0')}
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
                  ? <Globe aria-hidden='true' className='size-5 flex-none text-[var(--k)]' />
                  : (
                      <span className='relative flex-none'>
                        <Server aria-hidden='true' className='size-5 text-[var(--color-text-secondary)]' />
                        {node && <StateMark className='absolute -end-1 -bottom-1 rounded-full bg-popover' tone={stateOf(node).tone} />}
                      </span>
                    )}
            <span className='grid min-w-0 flex-1'>
              <b className='truncate text-sm font-semibold' title={name}>{name}</b>
              <span className='truncate text-xs/4 text-muted-foreground tabular-nums'>{meta}</span>
            </span>
            {exit
              ? <ArrowUpRight aria-label={t('network.topology.exitTip')} className={cn('size-3.5 flex-none text-[var(--k)]', kindColor.direct)} />
              : null}
          </button>
          {group && (
            <button
              aria-expanded={!collapsed}
              aria-label={t(collapsed ? 'network.topology.expandMembers' : 'network.topology.collapseMembers', { name })}
              className='me-1 grid size-8 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none hover:bg-[var(--color-hover)] focus-visible:text-primary pointer-coarse:size-11'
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
                      const tone = each ? stateOf(each).tone : 'imported';
                      const memberName = nameOf(member);
                      return (
                        <div
                          className={cn('flex h-6.5 items-center gap-2 px-3 text-xs whitespace-nowrap text-muted-foreground', first && 'text-foreground', tone === 'off' && 'text-[var(--color-text-faint)]')}
                          key={member}
                          title={first ? t('network.topology.memberDefault', { name: memberName }) : undefined}
                        >
                          <StateMark className='size-2.5' tone={tone} />
                          <span className='min-w-0 flex-1 truncate'>{memberName}</span>
                          {first ? <Check aria-hidden='true' className='size-3 flex-none text-[var(--color-text-secondary)]' /> : null}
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
        <button
          aria-label={t('network.topology.connect', { name })}
          aria-pressed={connecting}
          className={cn(
            'absolute top-1/2 left-full z-[6] grid size-8 -translate-1/2 cursor-crosshair touch-none place-items-center rounded-full outline-none pointer-coarse:size-11',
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
            'group-hover/card:scale-150 group-hover/card:border-primary group-hover/card:bg-primary group-hover/card:text-primary-foreground',
            'group-focus-within/card:scale-150 group-focus-within/card:border-primary',
            connecting && 'scale-150 border-primary bg-primary text-primary-foreground',
          )}
          >
            <Plus aria-hidden className='size-2.5 pointer-coarse:size-3.5' strokeWidth={2.5} />
          </span>
        </button>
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
      className='absolute -top-3 -end-2 z-10 grid size-7 cursor-pointer place-items-center rounded-full border bg-popover text-muted-foreground opacity-0 group-focus-within/card:opacity-100 group-hover/card:opacity-100 hover:text-foreground focus-visible:border-primary focus-visible:opacity-100 focus-visible:outline-none pointer-coarse:opacity-100 pointer-coarse:after:absolute pointer-coarse:after:-inset-2'
      data-remove
      onClick={onRemove}
      type='button'
    >
      <X aria-hidden className='size-3.5' />
    </button>
  );
}

/** The end of a line, which is taken to send it elsewhere. */
export function LineEnd({ line, x, y }: { line: Line; x: number; y: number }) {
  const { t } = useTranslation();
  return (
    <span
      aria-hidden='true'
      className={cn(port, 'top-0 left-0 z-[6]')}
      data-line={line.key}
      data-port={line.unit}
      style={{ transform: `translate(${x}px,${y}px)` }}
      title={t('network.topology.endTip')}
    />
  );
}

/** What a line carries, written on the line: its first sets, how many more, and the rest when it goes there too. */
export function LineLabel({
  conflict,
  dim,
  label,
  line,
  model,
  moving,
  on,
  onClick,
  style,
}: {
  conflict: boolean;
  dim: boolean;
  label: string;
  line: Line;
  model: NetModel;
  moving: boolean;
  on: boolean;
  onClick: () => void;
  style: CSSProperties;
}) {
  const { t } = useTranslation();
  const sets = line.sets.map(id => model.sets.get(id)).filter(each => each !== undefined);

  let body: ReactNode;
  if (sets.length > 0) {
    body = (
      <>
        <span className='min-w-0 truncate'>{sets.slice(0, 2).map(set => set.name).join(t('common.listSeparator'))}</span>
        {sets.length > 2 ? <span className='-ms-0.5 flex-none text-muted-foreground'>{`+${sets.length - 2}`}</span> : null}
        {line.rest ? <span className='-ms-0.5 flex-none text-muted-foreground'>{`· ${t('network.topology.rest')}`}</span> : null}
      </>
    );
  } else {
    body = <span className='min-w-0 truncate text-muted-foreground'>{t(line.count === 1 ? 'network.topology.allTraffic' : 'network.topology.restTraffic')}</span>;
  }
  return (
    <button
      aria-label={label}
      aria-pressed={on}
      className={cn(
        'group/rule absolute top-0 left-0 flex h-7 w-35 cursor-pointer touch-none items-center justify-center text-compact font-medium whitespace-nowrap outline-none',
        moving && 'z-[5] cursor-grabbing',
      )}
      data-label={line.key}
      data-line={line.key}
      onClick={onClick}
      style={style}
      tabIndex={-1}
      title={label}
      type='button'
    >
      <span className={cn(
        'flex h-full min-w-0 items-center gap-1.5 rounded-md border border-transparent bg-[var(--color-map-floor)] px-2',
        'group-hover/rule:bg-accent group-focus-visible/rule:border-primary',
        on && 'bg-accent text-primary',
        dim && '[&>*]:opacity-35',
        moving && 'shadow-[var(--shadow-popover)]',
      )}
      >
        {body}
        {conflict ? <i aria-hidden='true' className='ms-auto size-1.5 flex-none rounded-full bg-[var(--color-warning)]' /> : null}
      </span>
    </button>
  );
}

/** A terminal stands on its own until its first connection gives it an owner. */
export function Stub({ aim, dim, id, kind, label, line, onClick, onRemove, style }: {
  id: string;
  kind: End;
  dim?: boolean;
  aim?: boolean;
  label: string;
  line?: Line;
  onClick: () => void;
  onRemove?: () => void;
  style: CSSProperties;
}) {
  const { t } = useTranslation();
  const Icon = kind === DIRECT ? ArrowUpRight : Ban;
  return (
    <div className='group/card absolute top-0 left-0 h-11 w-27 active:z-[5]' data-stub={id} style={style}>
      <button
        aria-label={label}
        className={cn(
          'flex size-full cursor-grab touch-none items-center gap-2 rounded-xl border ps-2 text-compact font-medium whitespace-nowrap outline-none',
          kindColor[kind],
          'border-[color-mix(in_oklab,var(--k)_28%,var(--color-border))] bg-popover active:cursor-grabbing active:shadow-[var(--shadow-popover)]',
          'transition-opacity duration-150 ease-out hover:border-[color-mix(in_oklab,var(--k)_75%,var(--color-border))] focus-visible:border-primary',
          !line && 'border-dashed border-[var(--k)]',
          dim && 'opacity-30',
          aim && 'border-solid border-primary! bg-accent!',
        )}
        data-line={line?.key}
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

import type { ComponentProps, KeyboardEvent, ReactNode, PointerEvent as ReactPointerEvent } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { useLayoutEffect, useRef, useState } from 'react';
import { toast } from '@shared/components/ui/toast-manager';
import { ArrowRight, ChevronDown, ChevronRight, Ellipsis, GripVertical, Minus, Plus, Trash2, X } from 'lucide-react';

import { showGrabbing } from '@/components/sortable';
import { IconAction } from '@/components/icon-action';
import { nodeWindowPath } from '@/utils/shell-windows';

import type { Hop } from './trace-panel';
import type { Choice } from './topology-picker';
import type { Line, Place } from './routing-graph';
import type { Conflict } from './routing-conflicts';
import type { TopologyActions } from './use-topology-actions';
import type { NetNode, RouteFocus, TopologyPick } from './network-model';

import { StateMark } from './map-mark';
import { worst } from './routing-conflicts';
import { useNodeState } from './use-node-state';
import { cityOf, stepsOf } from './network-model';
import { TopologyPicker } from './topology-picker';
import { NodeDetails, NodeHead } from './node-parts';
import { LinkHead, LinkHeadline } from './link-parts';
import { RouteChain, TracePanel } from './trace-panel';
import { endAction, panelRow, rowClass, toneText } from './panel-text';
import { ArrowIcon, PlaceMark, RestIcon, SetIcon } from './routing-icons';
import { Hint, Name, Panel, PanelBody, PanelHead, Part } from './panel-parts';
import { kindColor, linksOf, useLineName, usePlaceMeta, usePlaceName } from './topology-names';
import { changeGroup, CLIENT, DIRECT, isEnd, REJECT, requiredRest, stubOf } from './routing-graph';

const clamp = (low: number, value: number, high: number) => Math.max(low, Math.min(high, value));
/** A row that opens nothing as a whole, in line with those that do. */
const plainRow = cn('grid h-8 items-center text-compact whitespace-nowrap pointer-coarse:h-11', panelRow);
const setIcon = 'size-4 text-muted-foreground';

/** A choice of the panel: its name, then a select's face that opens the menu the click asks for. */
function Field({ label, onOpen, value }: { label: string; onOpen: (anchor: Element) => void; value: string }) {
  return (
    <div className='grid h-10 grid-cols-[4rem_minmax(0,1fr)] items-center px-4 text-compact whitespace-nowrap pointer-coarse:h-13'>
      <span className='text-muted-foreground'>{label}</span>
      <button
        aria-haspopup='menu'
        aria-label={`${label}: ${value}`}
        className='flex h-(--control-height-sm) min-w-0 cursor-pointer items-center justify-between gap-1.5 rounded-[var(--radius-control)] border border-input bg-[var(--color-field)] ps-2.5 pe-2 outline-none focus-visible:border-primary'
        onClick={event => onOpen(event.currentTarget)}
        type='button'
      >
        <Name>{value}</Name>
        <ChevronDown aria-hidden='true' className='size-4 flex-none text-muted-foreground' />
      </button>
    </div>
  );
}

/** Where a row's traffic goes, at its end. */
function Target({ label, onOpen, value, full }: {
  label: string;
  onOpen: (anchor: HTMLButtonElement) => void;
  value: string;
  full?: boolean;
}) {
  return (
    <button
      aria-label={`${label}: ${value}`}
      className={cn(
        'relative flex min-w-0 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] text-compact outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)] pointer-coarse:h-11',
        full ? 'h-9.5 w-full px-2' : '-me-0.5 h-7 max-w-32 ps-2 pe-0.5 text-[var(--color-text-secondary)] hover:text-foreground',
      )}
      onClick={event => onOpen(event.currentTarget)}
      type='button'
    >
      {full && <span className='me-auto flex-none pe-3 text-muted-foreground'>{label}</span>}
      {!full && <ArrowRight aria-hidden className='size-3.5 shrink-0 text-[var(--color-text-faint)]' />}
      <Name>{value}</Name>
      <ChevronRight aria-hidden='true' className='size-3.5 flex-none text-muted-foreground' />
    </button>
  );
}

function SectionAction({ icon: Icon = Plus, label, onOpen, menu }: {
  icon?: typeof Plus;
  label: string;
  onOpen: (anchor: HTMLButtonElement) => void;
  menu?: boolean;
}) {
  return (
    <button
      aria-haspopup={menu ? 'menu' : undefined}
      className='-me-2 flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-xs text-[var(--color-text-secondary)] outline-none hover:bg-[var(--color-hover)] hover:text-foreground focus-visible:bg-[var(--color-hover)] pointer-coarse:h-11'
      onClick={event => onOpen(event.currentTarget)}
      type='button'
    >
      <Icon aria-hidden='true' className='size-3.5' />
      {label}
    </button>
  );
}

function DeleteAction({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <IconAction className='text-[var(--color-danger-text)] hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger-text)]' label={label} onClick={onClick}>
      <Trash2 aria-hidden='true' />
    </IconAction>
  );
}

/** Takes a member or a rule set out, at its row's end. */
function RemoveAction({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <IconAction className={cn('rounded-[var(--radius-control)] text-[var(--color-text-faint)] hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger-text)]', endAction)} label={label} onClick={onClick} size='icon-xs'>
      <X aria-hidden='true' className='size-3.5' />
    </IconAction>
  );
}

/**
 * Each row provides its own drag target. Space lifts the focused row,
 * the arrows move it and Space or Escape puts it down.
 */
function SortableRows<T>({ items, keyOf, nameOf, onMove, render }: {
  items: readonly T[];
  keyOf: (item: T) => string;
  nameOf: (item: T) => string;
  onMove: (from: number, to: number) => void;
  render: (item: T, index: number, dragProps: ComponentProps<'button'>) => ReactNode;
}) {
  const { t } = useTranslation();
  const [drag, setDrag] = useState<{ dy: number; from: number; row: number } | null>(null);
  const [lifted, setLifted] = useState<string | null>(null);
  const dragging = drag !== null;
  useLayoutEffect(() => {
    if (!dragging) return;
    showGrabbing(true);
    return () => showGrabbing(false);
  }, [dragging]);
  const placeAt = (from: number, rows: number) => clamp(0, from + Math.round(rows), items.length - 1);
  const to = drag ? placeAt(drag.from, drag.dy / drag.row) : -1;
  const down = (event: ReactPointerEvent<HTMLButtonElement>, from: number) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const row = event.currentTarget.parentElement!.offsetHeight;
    const y0 = event.clientY;
    let moved = false;
    let dy = 0;
    const move = (each: PointerEvent) => {
      dy = each.clientY - y0;
      if (!moved && Math.abs(dy) < 4) return;
      moved = true;
      setDrag({ dy, from, row });
    };
    const up = (each: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDrag(null);
      if (!moved || each.type !== 'pointerup') return;
      const next = placeAt(from, dy / row);
      if (from !== next) onMove(from, next);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const keys = (event: KeyboardEvent<HTMLButtonElement>, index: number, key: string) => {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      setLifted(lifted === key ? null : key);
    } else if (lifted === key && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      const next = placeAt(index, event.key === 'ArrowUp' ? -1 : 1);
      if (next !== index) onMove(index, next);
    } else if (lifted === key && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setLifted(null);
    }
  };
  return items.map((item, index) => {
    const key = keyOf(item);
    const moving = drag?.from === index;
    let shift = 0;
    if (drag && !moving) {
      if (index > drag.from && index <= to) shift = -drag.row;
      else if (index < drag.from && index >= to) shift = drag.row;
    }
    return (
      <div
        className={cn(
          'group/sort relative rounded-[var(--radius-control)] bg-popover',
          // Once it is dropped every row is where it was seen to go.
          drag && !moving && 'transition-transform duration-[var(--dur-short)] ease-[var(--ease-out)]',
          moving && 'z-[3] shadow-[var(--shadow-popover)]',
          lifted === key && 'shadow-[inset_0_0_0_1px_var(--color-primary)]',
        )}
        key={key}
        style={{ transform: moving ? `translateY(${drag.dy}px)` : shift ? `translateY(${shift}px)` : undefined }}
      >
        {render(item, index, {
          'aria-label': t('network.panel.reorder', { name: nameOf(item) }),
          'aria-pressed': lifted === key,
          'onBlur': () => setLifted(value => (value === key ? null : value)),
          'onKeyDown': event => keys(event, index, key),
          'onPointerDown': event => down(event, index),
          'type': 'button',
        })}
      </div>
    );
  });
}

/** A mark for sets losing entries to an earlier line: full in warning when nearly all go, a ring when some do. */
function ConflictMark({ conflict, text }: { conflict: Conflict; text: string }) {
  return (
    <Hint className='flex-none after:absolute after:-inset-1.5 pointer-coarse:after:-inset-5' label={text}>
      <i
        aria-label={text}
        className={cn('size-1.5 rounded-full', conflict.full ? 'bg-[var(--color-warning)]' : 'shadow-[inset_0_0_0_1.5px_var(--color-warning)]')}
        role='img'
      />
    </Hint>
  );
}

function useConflictText(actions: TopologyActions) {
  const { t } = useTranslation();
  const name = usePlaceName();
  return (conflict: Conflict) => t('network.panel.conflictTip', {
    by: actions.model.sets.get(conflict.by)?.name ?? conflict.by,
    count: conflict.count,
    set: actions.model.sets.get(conflict.set)?.name ?? conflict.set,
    target: name(actions.graph, conflict.to),
  });
}

/** A group's name, saved when it is left and refused when another group has it. */
function GroupName({ actions, id, name }: { actions: TopologyActions; id: string; name: string }) {
  const { t } = useTranslation();
  const [value, setValue] = useState(name);
  const [editing, setEditing] = useState(false);
  const commit = () => {
    setEditing(false);
    const next = value.trim();
    if (!next || next === name) {
      setValue(name);
      return;
    }
    const taken = actions.graph.plan.groups
      .some(group => group.id !== id && group.name.toLowerCase() === next.toLowerCase());
    const reserved = ['client', 'direct', 'reject'].includes(next.toLowerCase());
    if (taken || reserved) {
      toast.add({ title: t(taken ? 'network.panel.nameTaken' : 'network.panel.nameReserved', { name: next }), type: 'error' });
      setValue(name);
      return;
    }
    actions.apply(changeGroup(actions.graph.plan, id, { name: next }));
  };
  return (
    <input
      aria-label={t('network.panel.groupName')}
      autoComplete='off'
      className='-ms-1.5 h-8 min-w-0 flex-1 rounded-[var(--radius-control)] bg-transparent px-1.5 text-ellipsis outline-none select-text hover:bg-[var(--color-hover)] focus:shadow-[inset_0_0_0_1px_var(--color-border-strong)] pointer-coarse:h-11'
      maxLength={64}
      onBlur={commit}
      onChange={(event) => {
        setEditing(true);
        setValue(event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          event.stopPropagation();
          setValue(name);
          setEditing(false);
          requestAnimationFrame(() => (event.target as HTMLInputElement).blur());
        }
      }}
      spellCheck={false}
      value={editing ? value : name}
    />
  );
}

/** A place's details and members, followed by incoming traffic and outgoing lines in match order. */
function PlacePanel({ actions, choose, onRemove, place }: {
  actions: TopologyActions;
  choose: (choice: Choice) => void;
  onRemove: () => void;
  place: Place;
}) {
  const { i18n, t } = useTranslation();
  const name = usePlaceName();
  const metaOf = usePlaceMeta();
  const stateOf = useNodeState();
  const conflictText = useConflictText(actions);
  const { graph, model } = actions;
  const lineName = useLineName(model);
  const { group, id } = place;
  const close = () => actions.pick(null);
  const users = t('network.topology.users', { count: model.users.length });
  const proxy = graph.catalog.imported.get(id);
  const inboundTag = model.inbounds.get(id)?.origin.inbound_tag;
  const node: NetNode | undefined = !place.issue && (place.kind === 'fleet' || place.kind === 'imported')
    ? model.nodes.get(id) ?? { id, imported: true, name: place.name, online: true, address: proxy?.address }
    : undefined;
  const ruled = graph.ruled(id);
  const rest = graph.lines(id).find(line => line.rest);
  const incoming = graph.allLines().filter(line => line.to === id);
  const clientLine = incoming.find(line => line.unit === CLIENT);
  const relay = place.kind === 'fleet' || (group?.kind === 'fleet' && group.members.some(member => !isEnd(member)));
  const remove = <SectionAction icon={Minus} label={t('network.panel.removeCard')} onOpen={onRemove} />;
  function subscription() {
    if (group && !group.members.length) return t('network.panel.needsMembers');
    if (relay) return t(clientLine ? 'network.topology.allInbounds' : 'network.panel.relayOnly');
    if (!clientLine && !graph.plan.nodes?.includes(id)) return t('network.panel.notPublished');
    return t(group ? 'network.topology.kind.group' : 'network.panel.standalone');
  }
  const conflicts = actions.conflicts.filter(each => each.unit === id);
  const namesOf = (line: Line) => line.sets.map(set => model.sets.get(set)?.name ?? set).join(t('common.listSeparator'));
  return (
    <>
      {place.host
        ? (
            <PanelHead
              mark={<PlaceMark place={place} />}
              onClose={close}
              open={nodeWindowPath(place.host, 'configuration') + (inboundTag ? `?inbound=${encodeURIComponent(inboundTag)}` : '')}
              state={t('network.panel.inbound')}
              title={place.name}
            />
          )
        : node
          ? <NodeHead node={node} onClose={close} />
          : (
              <PanelHead
                actions={group ? <DeleteAction label={t('network.panel.ungroup')} onClick={() => actions.ungroup(id)} /> : null}
                mark={<PlaceMark place={place} />}
                onClose={close}
                open={place.issue && graph.catalog.fleet.has(id) ? nodeWindowPath(id, 'overview') : undefined}
                state={place.issue ? metaOf(model, place) : group ? t('network.topology.kind.group') : users}
                stateColor={place.issue ? toneText.warn : undefined}
                title={group
                  ? <GroupName actions={actions} id={id} key={group.name} name={group.name} />
                  : name(graph, id)}
              />
            )}
      <PanelBody rows>
        {group
          ? (
              <>
                <div className='pt-2'>
                  <Field
                    label={t('network.panel.way')}
                    onOpen={anchor => actions.menu(anchor, {
                      entries: (['select', 'urltest'] as const).map(mode => ({ label: t(`network.topology.mode.${mode}`), trail: t(`network.topology.modeHint.${mode}`), value: mode })),
                      label: t('network.panel.way'),
                      onPick: mode => actions.apply(changeGroup(graph.plan, id, { mode: mode as 'select' | 'urltest' })),
                      value: group.mode,
                    })}
                    value={t(`network.topology.mode.${group.mode}`)}
                  />
                </div>
                <Part
                  count={group.members.length}
                  end={<SectionAction label={t('network.panel.addMember')} menu onOpen={anchor => actions.addMember(anchor, id)} />}
                  title={t('network.panel.members')}
                >
                  <div className='px-1'>
                    <SortableRows
                      items={group.members}
                      keyOf={member => member}
                      nameOf={member => name(graph, member)}
                      onMove={(from, to) => {
                        const members = [...group.members];
                        members.splice(to, 0, members.splice(from, 1)[0]!);
                        actions.apply(changeGroup(graph.plan, id, { members }));
                      }}
                      render={(member, index, dragProps) => {
                        const each = model.nodes.get(member);
                        const memberPlace = graph.node(member);
                        const memberName = name(graph, member);
                        const tone = memberPlace?.issue ? 'warn' : each ? stateOf(each).tone : 'imported';
                        return (
                          <div className='flex items-center rounded-lg pe-3 hover:bg-[var(--color-hover)] has-[:focus-visible]:bg-[var(--color-hover)]'>
                            <button {...dragProps} className={cn(plainRow, 'min-w-0 flex-1 cursor-grab! pe-2 text-start outline-none select-none active:cursor-grabbing!')}>
                              {/* A finger can drag by the icon and scroll over the text. */}
                              <span className='-ms-3.5 grid h-full w-11 touch-none place-items-center'>
                                {isEnd(member) ? <ArrowIcon className='size-4' kind={member} /> : memberPlace ? <PlaceMark place={memberPlace} tone={tone} /> : <StateMark tone={tone} />}
                              </span>
                              <Name>{memberName}</Name>
                              <span className='flex items-center gap-2 text-xs text-muted-foreground'>
                                {index === 0 && group.mode === 'select' ? <span>{t('network.panel.default')}</span> : null}
                                {memberPlace && <span className={cn('max-w-28 truncate', toneText[tone])}>{metaOf(model, memberPlace)}</span>}
                              </span>
                            </button>
                            <RemoveAction label={t('network.panel.removeMember', { node: memberName })} onClick={() => actions.leave(id, member)} />
                          </div>
                        );
                      }}
                    />
                  </div>
                </Part>
              </>
            )
          : null}
        {place.kind === 'client'
          ? (
              <Part count={model.users.length} end={remove} title={t('network.panel.users')}>
                <div className='px-1'>
                  {model.users.map(user => (
                    <div className={cn(plainRow, 'h-7 pointer-coarse:h-7')} key={user.id}>
                      <StateMark className='justify-self-center' tone='user' />
                      <Name>{user.key.label}</Name>
                      <span className='text-xs text-muted-foreground'>{cityOf(user.place, i18n.language)}</span>
                    </div>
                  ))}
                </div>
              </Part>
            )
          : null}
        {node
          ? (
              <Part
                end={<SectionAction label={t('network.panel.joinGroup')} menu onOpen={anchor => actions.joinMenu(anchor, id)} />}
                title={t('network.panel.nodeInfo')}
              >
                <NodeDetails className='[&>div]:h-8 [&_.cell-meter]:ms-auto' imported={proxy} node={node} />
              </Part>
            )
          : null}
        {id !== CLIENT && !place.issue && (
          <Part end={remove} title={t('network.panel.afterApply')}>
            <dl className='grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 px-4 text-compact [&_dd]:text-end [&_dt]:content-center [&_dt]:h-8 [&_dt]:text-muted-foreground'>
              <dt>{t('network.panel.subscription')}</dt>
              <dd>{subscription()}</dd>
              {place.kind === 'fleet'
                ? (
                    <>
                      <dt>{t('network.panel.inbound')}</dt>
                      <dd>{[...model.inbounds.values()].filter(entry => entry.origin.node_id === id).length}</dd>
                    </>
                  )
                : (
                    <>
                      <dt>{t('network.panel.clientRoute')}</dt>
                      <dd className='truncate' title={clientLine && lineName(clientLine)}>{clientLine ? lineName(clientLine) : t('network.panel.noRoute')}</dd>
                    </>
                  )}
            </dl>
          </Part>
        )}
        {incoming.length > 0
          ? (
              <Part count={incoming.length} title={t('network.panel.in')}>
                <div className='px-1'>
                  {incoming.map(line => (
                    <button className={cn(rowClass, panelRow)} key={line.key} onClick={() => actions.pick({ key: line.key, kind: 'line' })} type='button'>
                      <ArrowRight aria-label={t('network.panel.from')} className='size-4 justify-self-center text-muted-foreground' />
                      <Name>{name(graph, line.unit)}</Name>
                      <span className='flex max-w-40 items-center gap-1.5 text-xs text-[var(--color-text-secondary)]' title={lineName(line)}>
                        {line.sets.length > 0 && <SetIcon className='size-3.5 shrink-0' icon={model.sets.get(line.sets[0]!)?.icon} />}
                        <span className='truncate'>{lineName(line)}</span>
                        <ChevronRight aria-hidden='true' className='size-3.5 shrink-0 text-muted-foreground' />
                      </span>
                    </button>
                  ))}
                </div>
              </Part>
            )
          : null}
        {place.issue && rest && !rest.quiet && (
          <Part title={t('network.panel.out')}>
            <div className='px-1'>
              {graph.lines(id).map(line => (
                <button className={cn(rowClass, panelRow)} key={line.key} onClick={() => actions.pick({ key: line.key, kind: 'line' })} type='button'>
                  <SetIcon className={setIcon} icon={model.sets.get(line.sets[0]!)?.icon} />
                  <Name>{namesOf(line) || t('network.topology.restTraffic')}</Name>
                  <Name>{name(graph, line.to)}</Name>
                </button>
              ))}
            </div>
          </Part>
        )}
        {!place.issue && graph.routes(id)
          ? (
              <Part
                count={ruled.length + Number(!!rest)}
                end={<SectionAction label={t('network.panel.addLine')} onOpen={anchor => choose({ anchor, kind: 'add', unit: id })} />}
                title={t('network.panel.out')}
              >
                <div className='px-1'>
                  <SortableRows
                    items={ruled}
                    keyOf={line => line.key}
                    nameOf={namesOf}
                    onMove={(from, to) => actions.reorder(id, from, to)}
                    render={(line, _index, dragProps) => {
                      const conflict = worst(conflicts, each => each.line === line.key);
                      return (
                        <div className={cn(rowClass, panelRow, 'relative has-[[data-opens]:focus-visible]:bg-[var(--color-hover)]')}>
                          <SetIcon className={setIcon} icon={model.sets.get(line.sets[0]!)?.icon} />
                          <span className='flex min-w-0 items-center gap-2'>
                            <button className='min-w-0 cursor-pointer truncate outline-none after:absolute after:inset-0' data-opens='' onClick={() => actions.pick({ key: line.key, kind: 'line' })} title={namesOf(line)} type='button'>
                              {namesOf(line)}
                            </button>
                            {conflict ? <ConflictMark conflict={conflict} text={conflictText(conflict)} /> : null}
                          </span>
                          <Target
                            label={t('network.panel.target')}
                            onOpen={anchor => choose({ anchor, key: line.key, kind: 'target' })}
                            value={name(graph, line.to)}
                          />
                          <button
                            {...dragProps}
                            className='absolute inset-y-0 start-0 grid w-3 opacity-0 group-hover/sort:opacity-100 group-focus-within/sort:opacity-100 pointer-coarse:opacity-100 active:opacity-100 cursor-grab! touch-none place-items-center rounded-[4px] text-[var(--color-text-faint)] outline-none hover:text-muted-foreground focus-visible:bg-[var(--color-hover)] active:cursor-grabbing! pointer-coarse:after:absolute pointer-coarse:after:inset-y-0 pointer-coarse:after:start-0 pointer-coarse:after:w-10'
                            title={t('network.panel.orderTip')}
                          >
                            <GripVertical aria-hidden='true' className='size-3' />
                          </button>
                        </div>
                      );
                    }}
                  />
                  {rest
                    ? (
                        <div className={cn(plainRow, '[&>svg]:size-4 [&>svg]:text-muted-foreground')}>
                          <RestIcon />
                          <span className='truncate'>{t(ruled.length > 0 ? 'network.topology.restTraffic' : 'network.topology.allTraffic')}</span>
                          <Target
                            label={t('network.panel.restTarget')}
                            onOpen={anchor => choose({ anchor, key: rest.key, kind: 'rest' })}
                            value={name(graph, rest.to)}
                          />
                        </div>
                      )
                    : null}
                </div>
              </Part>
            )
          : null}
      </PanelBody>
    </>
  );
}

/** A line: where it goes, when it is tried, and the rule sets that take it. */
function LinePanel({ actions, choose, line }: {
  actions: TopologyActions;
  choose: (choice: Choice) => void;
  line: Line;
}) {
  const { t } = useTranslation();
  const name = usePlaceName();
  const conflictText = useConflictText(actions);
  const { graph, model } = actions;
  const ruled = graph.ruled(line.unit);
  const index = ruled.findIndex(each => each.key === line.key);
  const links = linksOf(graph, model, line);
  const link = links.length === 1 ? links[0] : undefined;
  const conflicts = actions.conflicts.filter(each => each.line === line.key);
  // The sets that reach this place and follow its rest, as no line here names them.
  const named = new Set(ruled.flatMap(each => each.sets));
  const reaches = (set: string) => line.unit === CLIENT || graph.pathOf(set).places.has(line.unit);
  const falls = [...model.sets.values()].filter(set => !named.has(set.id) && reaches(set.id));
  const problems = links.filter(link => link.problem);
  const sourceIssue = graph.catalog.issues?.get(line.unit);
  const issue = sourceIssue ?? graph.catalog.issues?.get(line.target);
  const removable = !requiredRest(line);
  const end = stubOf(line.to)?.end;
  const target = graph.place(line.to);
  const close = () => actions.pick(null);
  const more = removable && (
    <IconAction
      aria-haspopup='menu'
      label={t('common.actions')}
      onClick={event => actions.menu(event.currentTarget, {
        entries: [{ icon: <Trash2 />, label: t('network.panel.deleteLine'), value: 'delete' }],
        label: t('common.actions'),
        onPick: () => actions.unlink(line),
      })}
    >
      <Ellipsis aria-hidden='true' />
    </IconAction>
  );
  const count = line.sets.length + Number(line.rest);
  return (
    <>
      {link
        ? (
            <LinkHead
              actions={more}
              from={name(graph, line.unit)}
              link={link}
              model={model}
              onClose={close}
              to={name(graph, line.to)}
            />
          )
        : (
            <header className='flex flex-none items-center gap-2.5 px-4 py-3'>
              <span className={cn('grid size-9 flex-none place-items-center rounded-xl bg-[color-mix(in_oklab,var(--k)_14%,transparent)] text-[var(--k)] [&_svg]:size-5', end ? kindColor[end] : target?.group ? kindColor.group : '[--k:var(--muted-foreground)]')}>
                {end ? <ArrowIcon kind={end} /> : <PlaceMark place={target!} />}
              </span>
              <div className='min-w-0 flex-1'>
                <h2 className='flex text-base/6 font-semibold' title={name(graph, line.to)}><Name>{name(graph, line.to)}</Name></h2>
                <p className='truncate text-xs text-muted-foreground'>{t('network.panel.lineSource', { name: name(graph, line.unit) })}</p>
              </div>
              <div className='-me-2 flex'>
                {more}
                <IconAction label={t('common.close')} onClick={close}><X aria-hidden='true' /></IconAction>
              </div>
            </header>
          )}
      {link ? <LinkHeadline link={link} /> : null}
      <PanelBody rows>
        {issue && <p className={cn('px-4 pt-2 text-compact', toneText.warn)}>{t(`network.canvas.${issue}`)}</p>}
        {problems.map(link => (
          <p className='px-4 pt-2 text-compact text-[var(--color-text-secondary)]' key={link.key}>
            {t(`network.problem.${link.problem!}`, { from: graph.nameOf(link.from), node: graph.nameOf(link.to) })}
          </p>
        ))}
        <Part
          count={count}
          end={!issue && <SectionAction label={t('network.panel.addSet')} menu onOpen={anchor => actions.addSet(anchor, line)} />}
          title={t('network.panel.sets')}
        >
          <div className='px-1'>
            {line.sets.map((id) => {
              const set = model.sets.get(id);
              const conflict = worst(conflicts, each => each.set === id);
              return (
                <div className={cn(plainRow, 'grid-cols-[1rem_minmax(35%,1fr)_auto] rounded-lg hover:bg-[var(--color-hover)]')} key={id}>
                  <SetIcon className={setIcon} icon={set?.icon} />
                  <span className='truncate' title={set?.name ?? id}>{set?.name ?? id}</span>
                  <span className='flex min-w-0 items-center gap-2 text-xs text-muted-foreground'>
                    {graph.catalog.missingSets?.has(id)
                      ? <span className={toneText.warn}>{t('network.canvas.missingSet')}</span>
                      : conflict
                        ? (
                            <Hint className='min-w-0' label={conflictText(conflict)}>
                              <span className={cn('truncate', conflict.full && toneText.warn)}>
                                {t('network.panel.takenBy', { count: conflict.count, target: name(graph, conflict.to) })}
                              </span>
                            </Hint>
                          )
                        : <span className='truncate tabular-nums'>{t('network.panel.entries', { count: actions.totals.get(id) ?? 0 })}</span>}
                    <RemoveAction label={t('network.panel.removeSet', { set: set?.name ?? id })} onClick={() => actions.dropSet(line.unit, id)} />
                  </span>
                </div>
              );
            })}
            {line.rest
              ? (
                  <div className={cn(plainRow, '[&>svg]:size-4 [&>svg]:text-[var(--color-text-secondary)]')}>
                    <RestIcon />
                    <span className='truncate'>{t(line.sets.length > 0 || line.count > 1 ? 'network.topology.restTraffic' : 'network.topology.allTraffic')}</span>
                    {falls.length > 0
                      ? (
                          <Hint label={t('network.panel.includesTip', { names: falls.map(set => set.name).join(t('common.listSeparator')) })}>
                            <span className='text-xs text-muted-foreground'>{t('network.panel.includes', { count: falls.length })}</span>
                          </Hint>
                        )
                      : null}
                  </div>
                )
              : null}
          </div>
        </Part>
        {!sourceIssue && (
          <div className='mt-2 border-t px-2 pt-1'>
            <Target full label={t('network.panel.target')} onOpen={anchor => choose({ anchor, follow: true, key: line.key, kind: 'target' })} value={name(graph, line.to)} />
            {ruled.length > 1 && index >= 0 && (
              <Target
                full
                label={t('network.panel.order')}
                onOpen={anchor => choose({ anchor, key: line.key, kind: 'order' })}
                value={t('network.panel.orderValue', { count: ruled.length, index: index + 1 })}
              />
            )}
          </div>
        )}
      </PanelBody>
    </>
  );
}

/** Where a rule set's traffic or a traced address goes. */
function RoutePanel({ actions, route }: { actions: TopologyActions; route: RouteFocus }) {
  const { t } = useTranslation();
  const name = usePlaceName();
  const { graph, model } = actions;
  const way = {
    hops: stepsOf(route.walk).map((step): Hop => ({ from: step.unit, set: step.set_id, to: step.target })),
    model,
    nameOf: (id: string) => name(graph, id),
    onStop: (id: string) => actions.pick({ id, kind: 'node' as const }),
    opens: (id: string) => id !== DIRECT && id !== REJECT,
    splits: (unit: string) => graph.ruled(unit).length > 0,
  };
  if (route.kind === 'trace') return <TracePanel {...way} onClose={actions.closeRoute} trace={route.trace} />;
  const { set } = route;
  const conflicts = actions.conflicts.filter(each => each.set === set.id);
  return (
    <>
      <PanelHead
        mark={<SetIcon className={cn(setIcon, 'flex-none')} icon={set.icon} />}
        onClose={actions.closeRoute}
        state={t('rules.count', { count: actions.totals.get(set.id) ?? 0 })}
        title={set.name}
      />
      <PanelBody rows>
        <RouteChain {...way} />
        {conflicts.length > 0
          ? (
              <Part title={t('network.panel.takenTitle')}>
                {conflicts.map(conflict => (
                  <p className={cn('px-4 pb-2 text-compact', conflict.full ? toneText.warn : 'text-muted-foreground')} key={`${conflict.unit}:${conflict.by}`}>
                    {t('network.panel.takenNote', {
                      by: model.sets.get(conflict.by)?.name ?? conflict.by,
                      count: conflict.count,
                      node: name(graph, conflict.unit),
                      target: name(graph, conflict.to),
                    })}
                  </p>
                ))}
              </Part>
            )
          : null}
      </PanelBody>
    </>
  );
}

/** The one panel of the topology: a pick over a route, beside the sheet on wide screens and below it on phones. */
export function TopologyPanel({ actions, onRemove, pick, route }: {
  actions: TopologyActions;
  onRemove: () => void;
  /** What the graph has: the page lets go of what is gone. */
  pick: TopologyPick | null;
  route: RouteFocus | null;
}) {
  const name = usePlaceName();
  const { graph } = actions;
  const [choice, setChoice] = useState<Choice | null>(null);
  const returnToRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (choice) returnToRef.current = choice.anchor;
    else returnToRef.current?.focus({ preventScroll: true });
  }, [choice]);
  let label: string | undefined;
  let body: ReactNode = null;
  if (pick?.kind === 'node') {
    label = name(graph, pick.id);
    body = (
      <PlacePanel
        actions={actions}
        choose={setChoice}
        key={pick.id}
        onRemove={onRemove}
        place={graph.place(pick.id)!}
      />
    );
  } else if (pick?.kind === 'line') {
    const line = graph.line(pick.key)!;
    label = `${name(graph, line.unit)} → ${name(graph, line.to)}`;
    body = <LinePanel actions={actions} choose={setChoice} line={line} />;
  } else if (route) {
    label = route.kind === 'trace' ? route.trace.target : route.set.name;
    body = <RoutePanel actions={actions} route={route} />;
  }
  return (
    <Panel aria-label={label} className='max-h-[calc(100%-76px)] cursor-auto sm:w-[348px] select-text max-sm:bottom-16 max-sm:h-[46%]' data-overlay=''>
      <div className={choice ? 'hidden' : 'contents'}>{body}</div>
      {choice && <TopologyPicker actions={actions} choice={choice} onBack={() => setChoice(null)} />}
    </Panel>
  );
}

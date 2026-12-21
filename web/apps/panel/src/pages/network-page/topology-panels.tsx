import type { KeyboardEvent, ReactNode, PointerEvent as ReactPointerEvent } from 'react';

import { useState } from 'react';
import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { toast } from '@shared/components/ui/toast-manager';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { ArrowRight, ChevronDown, GripVertical, Plus, Route, Trash2, X } from 'lucide-react';

import type { Rules } from '@/api/api-client';

import { nodeWindowPath } from '@/utils/shell-windows';

import type { Stop, Walk } from './routing-graph';
import type { Conflict } from './routing-conflicts';
import type { TopologyActions } from './topology-view';
import type { RouteFocus, TopologyPick } from './network-model';

import { Section } from './panel-section';
import { worst } from './routing-conflicts';
import { cityOf, placeName } from './network-model';
import { changeGroup, CLIENT, stubOf } from './routing-graph';
import { Dot, PlaceMark, RestIcon, SetIcon } from './topology-sheet';
import { linksOf, usePlaceMeta, usePlaceName } from './topology-names';
import { Carrier, Facts, Figures, Header, HeaderAction, Latency, LinkTraffic, Loss } from './network-panel';

const ROW = 40;
const clamp = (low: number, value: number, high: number) => Math.max(low, Math.min(high, value));
const dataFace = 'font-[family-name:var(--font-data)]';
const trigger = 'flex h-8 max-w-48 min-w-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] ps-2 pe-1.5 text-compact font-medium whitespace-nowrap outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)] aria-expanded:bg-[var(--color-hover)]';
const boxed = 'border border-border font-normal';
const addRow = 'flex h-10 w-full cursor-pointer items-center gap-2 px-4 text-compact whitespace-nowrap text-muted-foreground outline-none hover:bg-[var(--color-hover)] hover:text-foreground focus-visible:bg-[var(--color-hover)] [&_svg]:size-4';
const fieldRow = 'grid h-12 grid-cols-[4rem_minmax(0,1fr)] items-center border-b border-border px-4 text-compact';

/** A select's face: the value and a chevron, opening the menu the click asks for. */
function Trigger({ box, label, onOpen, value }: {
  box?: boolean;
  label: string;
  onOpen: (anchor: Element) => void;
  value: string;
}) {
  return (
    <button
      aria-haspopup='menu'
      aria-label={`${label}: ${value}`}
      className={cn(trigger, box && cn(boxed, 'justify-self-start'))}
      onClick={event => onOpen(event.currentTarget)}
      type='button'
    >
      <span className='min-w-0 truncate'>{value}</span>
      <ChevronDown aria-hidden='true' className='size-3.5 flex-none text-muted-foreground' />
    </button>
  );
}

function AddRow({ children, onOpen }: { children: ReactNode; onOpen: (anchor: Element) => void }) {
  return (
    <button aria-haspopup='menu' className={addRow} onClick={event => onOpen(event.currentTarget)} type='button'>
      <Plus aria-hidden='true' />
      {children}
    </button>
  );
}

function Hint({ children, label }: { children: ReactNode; label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className='flex' />}>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Rows reordered by their grips: dragged, the row follows the pointer and
 * the others make room; from the keyboard, Space lifts the row, the arrows
 * move it and Space or Escape puts it down.
 */
function SortableRows<T>({ items, keyOf, nameOf, onMove, render }: {
  items: readonly T[];
  keyOf: (item: T) => string;
  nameOf: (item: T) => string;
  onMove: (from: number, to: number) => void;
  render: (item: T, index: number, grip: ReactNode) => ReactNode;
}) {
  const { t } = useTranslation();
  const [drag, setDrag] = useState<{ from: number; dy: number } | null>(null);
  const [lifted, setLifted] = useState<string | null>(null);
  const to = drag ? clamp(0, drag.from + Math.round(drag.dy / ROW), items.length - 1) : -1;
  const down = (event: ReactPointerEvent<HTMLButtonElement>, from: number) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const y0 = event.clientY;
    let moved = false;
    let dy = 0;
    const move = (each: PointerEvent) => {
      dy = each.clientY - y0;
      if (!moved && Math.abs(dy) < 4) return;
      moved = true;
      setDrag({ dy, from });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDrag(null);
      if (moved) onMove(from, clamp(0, from + Math.round(dy / ROW), items.length - 1));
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
      const next = clamp(0, index + (event.key === 'ArrowUp' ? -1 : 1), items.length - 1);
      if (next !== index) onMove(index, next);
    } else if (lifted === key && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setLifted(null);
    }
  };
  return (
    <div>
      {items.map((item, index) => {
        const key = keyOf(item);
        let shift = 0;
        if (drag && index !== drag.from) {
          if (index > drag.from && index <= to) shift = -ROW;
          else if (index < drag.from && index >= to) shift = ROW;
        }
        const grip = (
          <button
            aria-label={t('network.panel.reorder', { name: nameOf(item) })}
            aria-pressed={lifted === key}
            className='grid h-7 w-6 cursor-grab touch-none place-items-center rounded-[4px] text-[var(--color-text-faint)] outline-none focus-visible:bg-[var(--color-hover)] pointer-coarse:h-10 pointer-coarse:w-8'
            onBlur={() => setLifted(value => (value === key ? null : value))}
            onKeyDown={event => keys(event, index, key)}
            onPointerDown={event => down(event, index)}
            type='button'
          >
            <GripVertical aria-hidden='true' className='size-3.5' />
          </button>
        );
        const moving = drag?.from === index;
        return (
          <div
            className={cn(
              'relative bg-popover transition-transform duration-200 ease-[cubic-bezier(.16,1,.3,1)]',
              moving && 'z-[3] shadow-[var(--shadow-popover)] transition-none',
              lifted === key && 'shadow-[inset_0_0_0_1px_var(--color-primary)]',
            )}
            key={key}
            style={{ transform: moving ? `translateY(${drag.dy}px)` : shift ? `translateY(${shift}px)` : undefined }}
          >
            {render(item, index, grip)}
          </div>
        );
      })}
    </div>
  );
}

const sortRow = 'grid h-10 grid-cols-[1.5rem_1rem_minmax(0,1fr)_0.5rem_auto_1.75rem] items-center gap-2 ps-1 pe-2 text-compact whitespace-nowrap pointer-coarse:grid-cols-[2rem_1rem_minmax(0,1fr)_0.5rem_auto_2.5rem]';
const lineRow = 'grid h-10 grid-cols-[1.5rem_1rem_minmax(0,1fr)_0.5rem_auto] items-center gap-2 ps-1 pe-2 text-compact whitespace-nowrap pointer-coarse:grid-cols-[2rem_1rem_minmax(0,1fr)_0.5rem_auto]';

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      aria-label={label}
      className='grid size-7 cursor-pointer place-items-center rounded-[var(--radius-control)] text-muted-foreground outline-none hover:bg-[var(--color-hover)] hover:text-foreground focus-visible:bg-[var(--color-hover)] pointer-coarse:size-10'
      onClick={onClick}
      type='button'
    >
      <X aria-hidden='true' className='size-3.5' />
    </button>
  );
}

/** A mark for sets losing entries to an earlier line: full in warning when nearly all go, a ring when some do. */
function ConflictMark({ conflict, text }: { conflict: Conflict | undefined; text: string }) {
  if (!conflict) return <span />;
  return (
    <Hint label={text}>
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
      className='-ms-1.5 h-8 min-w-0 flex-1 rounded-[var(--radius-control)] bg-transparent px-1.5 text-[15px] font-semibold outline-none select-text hover:bg-[var(--color-hover)] focus:shadow-[inset_0_0_0_1px_var(--color-border-strong)] pointer-coarse:text-base'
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

/** A place: its lines in the order they are tried, what comes in, and for a group, its members. */
function PlacePanel({ actions, id }: { actions: TopologyActions; id: string }) {
  const { i18n, t } = useTranslation();
  const name = usePlaceName();
  const metaOf = usePlaceMeta();
  const conflictText = useConflictText(actions);
  const { graph, model } = actions;
  const close = () => actions.pick(null);
  const place = graph.place(id);
  if (!place) return <Header onClose={close}>{null}</Header>;
  const group = place.group;
  const node = model.nodes.get(id);
  const ruled = graph.ruled(id);
  const rest = graph.lines(id).find(line => line.rest);
  const incoming = graph.allLines().filter(line => line.to === id);
  const conflicts = actions.conflicts.filter(each => each.unit === id);
  const users = model.users;
  const language = i18n.language;
  return (
    <>
      <Header
        actions={group ? <HeaderAction danger label={t('network.panel.ungroup')} onClick={() => actions.ungroup(id)}><Trash2 aria-hidden='true' /></HeaderAction> : null}
        onClose={close}
        open={place.kind === 'fleet' ? nodeWindowPath(id, 'overview') : undefined}
      >
        <PlaceMark model={model} place={place} />
        {group
          ? <GroupName actions={actions} id={id} key={group.name} name={group.name} />
          : (
              <>
                <b className='min-w-0 truncate font-semibold'>{name(graph, id)}</b>
                <span className='truncate text-compact text-muted-foreground'>{place.kind === 'client' ? '' : cityOf(node?.place, language)}</span>
              </>
            )}
      </Header>
      <div className='min-h-0 flex-1 overflow-y-auto border-t border-border pb-2 [scrollbar-width:none]'>
        {group
          ? (
              <>
                <div className={fieldRow}>
                  <span className='text-muted-foreground'>{t('network.panel.way')}</span>
                  <Trigger
                    box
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
                <Section count={group.members.length} title={t('network.panel.members')}>
                  <SortableRows
                    items={group.members}
                    keyOf={member => member}
                    nameOf={member => graph.nameOf(member)}
                    onMove={(from, to) => {
                      const members = [...group.members];
                      members.splice(to, 0, members.splice(from, 1)[0]!);
                      actions.apply(changeGroup(graph.plan, id, { members }));
                    }}
                    render={(member, index, grip) => {
                      const each = model.nodes.get(member);
                      const offline = each !== undefined && !each.imported && !each.online;
                      const memberPlace = graph.node(member);
                      return (
                        <div className={sortRow}>
                          {grip}
                          <Dot className='justify-self-center' offline={offline} />
                          <span className='truncate'>{graph.nameOf(member)}</span>
                          <span />
                          <span className='text-xs text-muted-foreground'>
                            {index === 0 && group.mode === 'select' ? `${t('network.panel.default')} · ` : ''}
                            {memberPlace ? metaOf(model, memberPlace) : ''}
                          </span>
                          <RemoveButton label={t('network.panel.removeMember', { node: graph.nameOf(member) })} onClick={() => actions.leave(id, member)} />
                        </div>
                      );
                    }}
                  />
                  <AddRow onOpen={anchor => actions.addMember(anchor, id)}>{t('network.panel.addMember')}</AddRow>
                </Section>
              </>
            )
          : null}
        {graph.routes(id)
          ? (
              <Section end={<Hint label={t('network.panel.orderTip')}><span className='pe-1.5 font-normal'>{t('network.panel.outOrder')}</span></Hint>} title={t('network.panel.out')}>
                <SortableRows
                  items={ruled}
                  keyOf={line => line.key}
                  nameOf={line => line.sets.map(set => model.sets.get(set)?.name ?? set).join(t('common.listSeparator'))}
                  onMove={(from, to) => actions.reorder(id, from, to)}
                  render={(line, _index, grip) => {
                    const conflict = worst(conflicts, each => each.line === line.key);
                    const names = line.sets.map(set => model.sets.get(set)?.name ?? set).join(t('common.listSeparator'));
                    return (
                      <div className={lineRow}>
                        {grip}
                        <SetIcon className='size-4 text-[var(--color-text-secondary)]' icon={model.sets.get(line.sets[0]!)?.icon} />
                        <button className='min-w-0 cursor-pointer truncate rounded-[4px] text-start outline-none hover:underline hover:decoration-[var(--color-text-faint)] hover:underline-offset-3 focus-visible:underline' onClick={() => actions.pick({ key: line.key, kind: 'line' })} type='button'>
                          {names}
                        </button>
                        <ConflictMark conflict={conflict} text={conflict ? conflictText(conflict) : ''} />
                        <Trigger
                          label={t('network.panel.target')}
                          onOpen={anchor => actions.menu(anchor, {
                            align: 'end',
                            entries: actions.targets(id, line.target),
                            label: t('network.panel.target'),
                            onPick: target => actions.moveLine(line, target),
                            value: line.target,
                          })}
                          value={name(graph, line.to)}
                        />
                      </div>
                    );
                  }}
                />
                {rest
                  ? (
                      <div className={lineRow}>
                        <span />
                        <RestIcon />
                        <span className='truncate'>{t(ruled.length > 0 ? 'network.topology.restTraffic' : 'network.topology.allTraffic')}</span>
                        <span />
                        <Trigger
                          label={t('network.panel.restTarget')}
                          onOpen={anchor => actions.menu(anchor, {
                            align: 'end',
                            entries: actions.targets(id, rest.target),
                            label: t('network.panel.restTarget'),
                            onPick: target => actions.setRest(id, target),
                            value: rest.target,
                          })}
                          value={name(graph, rest.to)}
                        />
                      </div>
                    )
                  : null}
                <AddRow onOpen={anchor => actions.addLine(anchor, id)}>{t('network.panel.addLine')}</AddRow>
              </Section>
            )
          : null}
        {incoming.length > 0
          ? (
              <Section count={incoming.length} title={t('network.panel.in')}>
                {incoming.map(line => (
                  <button className={cn(addRow, 'text-foreground')} key={line.key} onClick={() => actions.pick({ key: line.key, kind: 'line' })} type='button'>
                    <ArrowRight aria-hidden='true' className='text-[var(--color-text-secondary)]' />
                    <span className='min-w-0 truncate'>{t('network.panel.fromNode', { node: name(graph, line.unit) })}</span>
                    <span className='ms-auto flex flex-none items-center gap-1.5 text-xs text-muted-foreground'>
                      {line.sets.slice(0, 4).map(set => <SetIcon className='size-3.5 text-[var(--color-text-secondary)]' icon={model.sets.get(set)?.icon} key={set} />)}
                      {line.sets.length > 4 ? `+${line.sets.length - 4}` : null}
                      {line.rest ? <span>{t(line.count === 1 && line.sets.length === 0 ? 'network.topology.allTraffic' : 'network.topology.rest')}</span> : null}
                    </span>
                  </button>
                ))}
              </Section>
            )
          : null}
        {place.kind === 'client'
          ? (
              <Section count={users.length} title={t('network.panel.users')}>
                <div className='px-4 pb-1'>
                  {users.map(user => (
                    <div className='grid h-8 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-compact whitespace-nowrap' key={user.id}>
                      <span className='truncate'>{user.key.label}</span>
                      <span className='truncate text-xs text-muted-foreground'>{cityOf(user.place, language)}</span>
                    </div>
                  ))}
                </div>
              </Section>
            )
          : null}
        {place.kind === 'fleet' || place.kind === 'imported'
          ? (
              <Section title={t('network.panel.node')}>
                <Facts
                  rows={[
                    place.kind === 'imported' && node?.pool ? [t('network.panel.protocol'), node.pool.protocol, true] : null,
                    place.kind === 'imported' ? [t('network.panel.source'), graph.catalog.imported.get(id)?.source ?? '—'] : null,
                    [t('network.panel.address'), node?.address ?? '—', true],
                    node?.place?.organization || node?.place?.asn ? [t('network.panel.network'), <Carrier key='network' place={node.place} />] : null,
                    node?.place ? [t('network.panel.place'), [placeName(node.place.city, language), placeName(node.place.country, language)].filter(Boolean).join(', ')] : null,
                    place.kind === 'fleet' && !node?.online ? [t('network.panel.state'), t('network.legend.offline')] : null,
                  ]}
                />
                <AddRow onOpen={anchor => actions.joinMenu(anchor, id)}>{t('network.panel.joinGroup')}</AddRow>
              </Section>
            )
          : null}
      </div>
    </>
  );
}

/** A line: where it goes, when it is tried, and the rule sets that take it. */
function LinePanel({ actions, lineKey }: { actions: TopologyActions; lineKey: string }) {
  const { t } = useTranslation();
  const name = usePlaceName();
  const conflictText = useConflictText(actions);
  const { graph, model } = actions;
  const close = () => actions.pick(null);
  const line = graph.line(lineKey);
  if (!line) return <Header onClose={close}>{null}</Header>;
  const ruled = graph.ruled(line.unit);
  const index = ruled.findIndex(each => each.key === line.key);
  const links = linksOf(graph, model, line);
  const conflicts = actions.conflicts.filter(each => each.line === line.key);
  // The sets that reach this place and follow its rest, as no line here names them.
  const named = new Set(ruled.flatMap(each => each.sets));
  const reaches = (set: string) => line.unit === CLIENT || graph.pathOf(set).places.has(line.unit);
  const falls = [...model.sets.values()].filter(set => !named.has(set.id) && reaches(set.id));
  const problems = links.filter(link => link.problem);
  const removable = line.sets.length > 0 || line.target !== 'direct';
  return (
    <>
      <Header
        actions={removable ? <HeaderAction danger label={t('network.panel.deleteLine')} onClick={() => actions.unlink(line)}><Trash2 aria-hidden='true' /></HeaderAction> : null}
        onClose={close}
      >
        <b className='min-w-0 truncate font-semibold'>{name(graph, line.unit)}</b>
        <ArrowRight aria-label={t('network.panel.to')} className='size-4 flex-none text-muted-foreground' />
        <b className='min-w-0 truncate font-semibold'>{name(graph, line.to)}</b>
      </Header>
      {links.length === 1
        ? (
            <Figures
              items={[
                [t('network.panel.latency'), <Latency key='latency' link={links[0]!} />],
                [t('network.panel.loss'), <Loss key='loss' link={links[0]!} />],
                [t('network.panel.live'), <LinkTraffic key='live' link={links[0]!} />],
              ]}
            />
          )
        : <div className='border-t border-border' />}
      <div className='min-h-0 flex-1 overflow-y-auto pb-2 [scrollbar-width:none]'>
        <div className={fieldRow}>
          <span className='text-muted-foreground'>{t('network.panel.target')}</span>
          <Trigger
            box
            label={t('network.panel.target')}
            onOpen={anchor => actions.menu(anchor, {
              entries: actions.targets(line.unit, line.target),
              label: t('network.panel.target'),
              onPick: target => actions.moveLine(line, target),
              value: line.target,
            })}
            value={name(graph, line.to)}
          />
        </div>
        {ruled.length > 1 && index >= 0
          ? (
              <div className={fieldRow}>
                <span className='text-muted-foreground'>{t('network.panel.order')}</span>
                <Trigger
                  box
                  label={t('network.panel.order')}
                  onOpen={anchor => actions.menu(anchor, {
                    entries: [
                      { head: t('network.panel.outOrder') },
                      ...ruled.map((each, position) => ({
                        icon: <SetIcon icon={model.sets.get(each.sets[0]!)?.icon} />,
                        label: each.sets.map(set => model.sets.get(set)?.name ?? set).join(t('common.listSeparator')),
                        trail: t('network.panel.nth', { index: position + 1 }),
                        value: String(position),
                      })),
                    ],
                    label: t('network.panel.order'),
                    onPick: value => actions.reorder(line.unit, index, Number(value)),
                    value: String(index),
                  })}
                  value={t('network.panel.orderValue', { count: ruled.length, index: index + 1 })}
                />
              </div>
            )
          : null}
        {problems.map(link => (
          <p className='px-4 pt-3 text-compact text-[var(--color-warning-text)]' key={link.key}>
            {t(`network.problem.${link.problem!}`, { from: graph.nameOf(link.from), node: graph.nameOf(link.to) })}
          </p>
        ))}
        <Section count={line.sets.length} title={t('network.panel.sets')}>
          {line.sets.map((id) => {
            const set = model.sets.get(id);
            const conflict = worst(conflicts, each => each.set === id);
            return (
              <div className='grid h-10 grid-cols-[1rem_minmax(0,1fr)_auto_1.75rem] items-center gap-2.5 ps-4 pe-2 text-compact whitespace-nowrap pointer-coarse:grid-cols-[1rem_minmax(0,1fr)_auto_2.5rem]' key={id}>
                <SetIcon className='size-4 text-[var(--color-text-secondary)]' icon={set?.icon} />
                <span className='truncate'>{set?.name ?? id}</span>
                {conflict
                  ? (
                      <Hint label={conflictText(conflict)}>
                        <span className={cn('text-xs', conflict.full ? 'text-[var(--color-warning-text)]' : 'text-muted-foreground')}>
                          {t('network.panel.takenBy', { count: conflict.count, target: name(graph, conflict.to) })}
                        </span>
                      </Hint>
                    )
                  : <span className={cn('text-xs text-muted-foreground tabular-nums', dataFace)}>{(actions.totals.get(id) ?? 0).toLocaleString()}</span>}
                <RemoveButton label={t('network.panel.removeSet', { set: set?.name ?? id })} onClick={() => actions.dropSet(line.unit, id)} />
              </div>
            );
          })}
          {line.rest
            ? (
                <div className='grid h-10 grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-2.5 ps-4 pe-4 text-compact whitespace-nowrap [&>svg]:size-4 [&>svg]:text-[var(--color-text-secondary)]'>
                  <RestIcon />
                  <span className='truncate'>{t(line.sets.length > 0 || line.count > 1 ? 'network.topology.restTraffic' : 'network.topology.allTraffic')}</span>
                  {falls.length > 0
                    ? (
                        <Hint label={t('network.panel.includesTip', { names: falls.map(set => set.name).join(t('common.listSeparator')) })}>
                          <span className='text-xs text-muted-foreground'>{t('network.panel.includes', { count: falls.length })}</span>
                        </Hint>
                      )
                    : <span />}
                </div>
              )
            : null}
          <AddRow onOpen={anchor => actions.addSet(anchor, line)}>{t('network.panel.addSet')}</AddRow>
        </Section>
      </div>
    </>
  );
}

/** Where traffic goes, stop by stop: the places, and on each hop the set or the rest that takes it. */
export function Chain({ onStop, stops }: {
  onStop?: (id: string) => void;
  stops: { id: string; name: string; stop: boolean; hop?: ReactNode }[];
}) {
  const { t } = useTranslation();
  return (
    <div className='flex flex-wrap items-center gap-x-1.5 gap-y-1 border-t border-border px-4 py-2 text-compact first:border-t-0'>
      {stops.map((each, index) => (
        <span className='contents' key={each.id}>
          {index > 0
            ? (
                <>
                  {each.hop}
                  <ArrowRight aria-label={t('network.panel.to')} className='size-3.5 flex-none text-[var(--color-text-faint)]' />
                </>
              )
            : null}
          {each.stop && onStop
            ? <button className='cursor-pointer rounded-[4px] px-1 outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)]' onClick={() => onStop(each.id)} type='button'>{each.name}</button>
            : <span className={cn('px-1', !each.stop && 'text-muted-foreground')}>{each.name}</span>}
        </span>
      ))}
    </div>
  );
}

/** One route's stops, from the client to where it leaves. */
function useStops(actions: TopologyActions) {
  const { t } = useTranslation();
  const name = usePlaceName();
  const { graph, model } = actions;
  return (route: Stop[]) => route.map((stop) => {
    let hop: ReactNode = null;
    if (stop.set) {
      const set = model.sets.get(stop.set);
      hop = <Hint label={set?.name ?? stop.set}><SetIcon className='size-3.5 text-[var(--color-text-secondary)]' icon={set?.icon} /></Hint>;
    } else if (stop.rest && stop.from) {
      hop = <span className='text-xs text-muted-foreground'>{t(graph.lines(stop.from).length > 1 ? 'network.topology.rest' : 'network.topology.allTraffic')}</span>;
    }
    return { hop, id: stop.id, name: name(graph, stop.id), stop: stubOf(stop.id) === null };
  });
}

/** Where one rule set's traffic, the rest, or a traced address goes. */
function RoutePanel({ actions, route, rules }: {
  actions: TopologyActions;
  route: RouteFocus;
  rules: Rules | undefined;
}) {
  const { i18n, t } = useTranslation();
  const name = usePlaceName();
  const stopsOf = useStops(actions);
  const { graph, model } = actions;
  const close = () => actions.route(null);
  const language = i18n.language;
  let walk: Walk;
  let title: string;
  let icon: ReactNode;
  if (route.kind === 'set') {
    const set = route.set === '*' ? undefined : model.sets.get(route.set);
    walk = graph.pathOf(route.set);
    title = set?.name ?? t('network.filter.rest');
    icon = set ? <SetIcon className='size-4 flex-none text-[var(--color-text-secondary)]' icon={set.icon} /> : <Route aria-hidden='true' className='size-4 flex-none text-[var(--color-text-secondary)]' />;
  } else {
    walk = graph.traceOf(route.trace.matches.map(match => match.set_id));
    title = route.trace.target;
    icon = <Route aria-hidden='true' className='size-4 flex-none text-[var(--color-text-secondary)]' />;
  }
  const conflicts = route.kind === 'set' ? actions.conflicts.filter(each => each.set === route.set) : [];
  const trace = route.kind === 'trace' ? route.trace : null;
  const matched = trace?.matches[0];
  return (
    <>
      <Header onClose={close}>
        {icon}
        <b className={cn('min-w-0 truncate font-semibold', trace && cn(dataFace, 'text-sm'))}>{title}</b>
      </Header>
      <div className='min-h-0 flex-1 overflow-y-auto border-t border-border pb-2 [scrollbar-width:none]'>
        {trace
          ? (
              <Facts
                rows={[
                  [t('network.trace.matched'), matched ? model.sets.get(matched.set_id)?.name ?? rules?.sets.find(set => set.id === matched.set_id)?.name ?? matched.set_id : t('network.trace.noSet')],
                  matched?.line ? [t(`rules.kind.${matched.line.kind}`), matched.line.value, true] : null,
                  matched?.list ? [t('rules.kind.list'), matched.list, true] : null,
                  [t('network.trace.address'), trace.address ?? '—', true],
                  trace.place ? [t('network.panel.place'), [placeName(trace.place.city, language), placeName(trace.place.country, language)].filter(Boolean).join(', ')] : null,
                  trace.place?.organization || trace.place?.asn ? [t('network.panel.network'), <Carrier key='network' place={trace.place} />] : null,
                ]}
              />
            )
          : null}
        <Section title={t('network.panel.route')}>
          {walk.routes.map(each => (
            <Chain key={each.map(stop => stop.id).join('>')} onStop={id => actions.pick({ id, kind: 'node' })} stops={stopsOf(each)} />
          ))}
        </Section>
        {conflicts.length > 0
          ? (
              <Section title={t('network.panel.takenTitle')}>
                {conflicts.map(conflict => (
                  <p className={cn('px-4 pb-2 text-compact', conflict.full ? 'text-[var(--color-warning-text)]' : 'text-muted-foreground')} key={`${conflict.unit}:${conflict.by}`}>
                    {t('network.panel.takenNote', {
                      by: model.sets.get(conflict.by)?.name ?? conflict.by,
                      count: conflict.count,
                      node: name(graph, conflict.unit),
                      target: name(graph, conflict.to),
                    })}
                  </p>
                ))}
              </Section>
            )
          : null}
        {trace ? <p className='px-4 pt-3 text-xs text-[var(--color-text-faint)]'>{t('network.trace.resolver')}</p> : null}
      </div>
    </>
  );
}

/** The one panel of the topology: a pick over a route, beside the sheet on wide screens and below it on phones. */
export function TopologyPanel({ actions, pick, route, rules }: {
  actions: TopologyActions;
  pick: TopologyPick | null;
  route: RouteFocus | null;
  rules: Rules | undefined;
}) {
  let body: ReactNode = null;
  if (pick?.kind === 'node') body = <PlacePanel actions={actions} id={pick.id} key={pick.id} />;
  else if (pick?.kind === 'line') body = <LinePanel actions={actions} key={pick.key} lineKey={pick.key} />;
  else if (route) body = <RoutePanel actions={actions} route={route} rules={rules} />;
  return (
    <aside
      className={cn(
        'absolute z-10 flex cursor-auto flex-col overflow-hidden rounded-[var(--radius-window)] border border-border bg-popover shadow-[var(--shadow-popover)] select-text dark:border-t-[var(--color-border-strong)]',
        'end-3 top-3 bottom-16 w-90 max-sm:inset-x-2 max-sm:top-auto max-sm:bottom-16 max-sm:h-[46%] max-sm:w-auto',
      )}
      data-overlay
    >
      {body}
    </aside>
  );
}

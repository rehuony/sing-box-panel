import type { ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { House, Tags, ZoomIn, ZoomOut } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { Network, NetworkPlaces, Routing } from '@/api/api-client';

import { usePhoneLayout } from '@/hooks/use-phone-layout';
import { useCommandSession } from '@/stores/command-session.store';

import type { ListRow } from './map-list';
import type { MapControls } from './world-map';
import type { Mark, Place, Spot } from './map-marks';
import type { Focus, NetModel } from './network-model';
import type { Aim, ListTopic, MapView, OpenList } from './map-engine';

import { MapFoot } from './map-foot';
import { MapList } from './map-list';
import { LinkEnd } from './link-parts';
import { WorldMap } from './world-map';
import { NetworkPanel } from './network-panel';
import { useNodeState } from './use-node-state';
import { linesOf, pairLinks } from './map-lines';
import { BarDivider, Tool, ViewBar } from './view-tools';
import { cityOf, sceneAlong, sceneAround, sceneOf, SITE } from './network-model';
import { citiesOf, gather, placesOf, reachOf, signatureOf, worstFirst } from './map-marks';

/** How long the pointer rests on a mark or a line before its list opens, and off both before it closes. */
const REST = { line: 120, off: 140, place: 60, unplaced: 0 };

function topicKey(topic: ListTopic) {
  if (topic.kind === 'line') return topic.links.join();
  return topic.kind === 'place' ? topic.place : topic.kind;
}
const focusOf = ({ id, tone }: Spot): Focus => ({ id, kind: tone === 'user' ? 'user' : 'node' });

/**
 * The network on the map: marks for its nodes and users, the list of what a
 * mark or a line holds, the panel of what is in focus, the legend and the
 * view's tools. A list that a press opened is in focus too: what it is about
 * lights up, and it closes as a panel does.
 */
export function NetworkMap({
  dark, focus, geo, model, nameOf, names, network, onFocus, onList, onNames, routing, waiting,
}: {
  dark: boolean;
  focus: Focus | null;
  geo: NetworkPlaces['geo'] | undefined;
  model: NetModel;
  /** A node's or a group's name, the client's role and direct or reject. */
  nameOf: (id: string) => string;
  /** Names show beside every mark there is room for one. */
  names: boolean;
  network: Network | undefined;
  onFocus: (focus: Focus | null) => void;
  /** A list has opened, with nothing in focus. */
  onList: () => void;
  onNames: (on: boolean) => void;
  routing: Routing | undefined;
  /** What stands in for the map until its data is there. */
  waiting: ReactNode;
}) {
  const { i18n, t } = useTranslation();
  const language = i18n.language;
  const phone = usePhoneLayout();
  const stateOf = useNodeState();
  const mapRef = useRef<MapControls>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [scale, setScale] = useState<number | null>(null);
  const [list, setList] = useState<{ grab: boolean; kept: boolean; topic: ListTopic } | null>(null);
  /** Where the keyboard goes back to once what is open closes. */
  const [origin, setOrigin] = useState<'map' | 'unplaced'>('map');
  // A panel takes the place of a list, wherever it was opened from.
  const [shown, setShown] = useState(focus);
  if (shown !== focus) {
    setShown(focus);
    if (focus) {
      if (!shown && list?.topic.kind !== 'unplaced') setOrigin('map');
      setList(null);
    }
  }

  const { markFor, places, unplaced } = useMemo(() => {
    const spots = [
      ...model.order.map((id) => {
        const node = model.nodes.get(id)!;
        const { text, tone } = stateOf(node);
        return { place: node.place, spot: { id, name: node.name, state: text, tone } };
      }),
      ...model.users.map(({ id, key, place }) => ({
        place, spot: { id, name: key.label, state: t('network.map.user'), tone: 'user' as const },
      })),
    ];
    const located = spots.flatMap(({ place, spot }) =>
      (place ? [{ ...place, city: cityOf(place, language), spot }] : []));
    const lost = spots.filter(({ place }) => !place).map(({ spot }) => spot);
    const make = (group: Place[]): Mark => {
      const [head] = group as [Place];
      const [first, second, ...more] = citiesOf(group);
      let title = first ?? '—';
      if (first && second) {
        title = more.length > 0
          ? t('network.map.places', { more: more.length + 1, name: first, total: more.length + 2 })
          : t('network.map.pair', { first, second });
      }
      const held = group.flatMap(place => place.spots).sort(worstFirst);
      return { id: head.id, places: group, radius: reachOf(held.length), spots: held, title };
    };
    // A mark stays the same one while it stands for the same places, so a zoom draws anew only those that change.
    const made = new Map<string, Mark>();
    return {
      markFor: (group: Place[]) => {
        const key = signatureOf([group]);
        const mark = made.get(key) ?? make(group);
        made.set(key, mark);
        return mark;
      },
      places: placesOf(located),
      unplaced: lost.sort(worstFirst),
    };
  }, [language, model, stateOf, t]);
  const marks = useMemo(() => gather(places, scale).map(markFor), [markFor, places, scale]);
  const markOf = useMemo(
    () => new Map(marks.flatMap(mark => mark.spots.map(spot => [spot.id, mark] as const))),
    [marks],
  );
  const pairs = useMemo(() => pairLinks(model.links, markOf), [markOf, model.links]);

  // The mark or the line a list is about, whatever a zoom or a reading has made of it since.
  const topic = list?.topic;
  const mark = topic?.kind === 'place' ? marks.find(each => each.places.some(place => place.id === topic.place)) : undefined;
  const pair = useMemo(() => {
    if (topic?.kind !== 'line') return undefined;
    const kept = new Set(topic.links);
    const share = ({ links }: typeof pairs[number]) => links.filter(link => kept.has(link.key)).length;
    const held = pairs.filter(each => share(each) > 0);
    return held.length > 0 ? held.reduce((a, b) => (share(b) > share(a) ? b : a)) : undefined;
  }, [pairs, topic]);
  // What it was about is gone, and the list with it.
  if (topic && !mark && !pair && (topic.kind !== 'unplaced' || unplaced.length === 0)) setList(null);

  const kept = list?.kept === true;
  const scene = useMemo(() => {
    // Users have no line, so a list of them fades nothing, as the panel of one does not.
    if (kept && mark?.spots.every(spot => spot.tone === 'user')) return null;
    if (kept && mark) return sceneAround(model, new Set(mark.spots.map(spot => spot.id)));
    if (kept && pair) return sceneAlong(model, new Set(pair.links.map(link => link.key)));
    return sceneOf(model, routing, focus);
  }, [focus, kept, mark, model, pair, routing]);
  const lines = useMemo(() => linesOf(pairs, markOf, scene, focus?.kind === 'trace'), [focus?.kind, markOf, pairs, scene]);
  const trace = focus?.kind === 'trace' ? focus.trace : undefined;
  const site = useMemo((): Mark | null => {
    if (!trace?.place || !scene?.places.has(SITE)) return null;
    const spot: Spot = { id: SITE, name: trace.target, state: '', tone: 'site' };
    const [place] = placesOf([{ ...trace.place, city: cityOf(trace.place, language), spot }]);
    return { id: SITE, places: [place!], radius: reachOf(1), spots: [spot], title: place!.city || '—' };
  }, [language, scene, trace]);
  const aim = useMemo((): Aim | null => {
    const lit = scene?.places ?? new Set<string>();
    if (kept && mark) {
      const own = new Set(mark.spots.map(spot => spot.id));
      return { lit: new Set([...lit, ...own]), own, whole: false };
    }
    if (kept && pair) return { lit, own: new Set(), whole: false };
    if (!focus) return null;
    if (focus.kind === 'link') return { lit, own: new Set(), whole: focus.whole === true };
    if (focus.kind === 'trace') return { lit, own: new Set(), whole: true };
    return { lit: new Set([...lit, focus.id]), own: new Set([focus.id]), whole: false };
  }, [focus, kept, mark, pair, scene]);
  const linkEnds = useMemo(() => {
    const where = new Map(places.flatMap(place => place.spots.map(spot => [spot.id, place.longitude] as const)));
    return model.links.flatMap(({ from, to }) => {
      const [a, b] = [where.get(from), where.get(to)];
      return a === undefined || b === undefined ? [] : [[a, b] as const];
    });
  }, [model.links, places]);

  // What was chosen comes into sight, and again once more of it has found its place; readings move nothing. What a list
  // is about has its places already, and only parts and joins as the reader zooms.
  const subject = kept ? topic : focus;
  const placed = aim && !kept ? [...aim.lit].filter(id => id === SITE || markOf.has(id)).length : 0;
  const soughtRef = useRef<{ placed: number; subject: unknown }>({ placed: 0, subject: null });
  useLayoutEffect(() => {
    const last = soughtRef.current;
    soughtRef.current = { placed, subject: subject ?? null };
    if (last.subject !== (subject ?? null)) mapRef.current?.look();
    else if (placed > last.placed) mapRef.current?.look(true);
  }, [placed, subject]);

  const open = useMemo((): OpenList | null => {
    if (!list || (list.topic.kind === 'place' && !mark) || (list.topic.kind === 'line' && !pair)) return null;
    return { kept: list.kept, line: pair && lines.find(line => line.id === pair.id), mark, topic: list.topic };
  }, [lines, list, mark, pair]);

  const closable = focus !== null || list !== null;
  const close = useCallback(() => {
    clearTimeout(timerRef.current);
    setList(null);
    onFocus(null);
  }, [onFocus]);
  useEffect(() => () => clearTimeout(timerRef.current), []);
  // Escape closes what is open and +, - and 0 zoom, wherever the last click left the keyboard, unless a menu, a dialog
  // or the command line has it; the search takes Escape first while it holds text, and every other key.
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.defaultPrevented || useCommandSession.getState().open) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      if (event.key === 'Escape') {
        if (!closable) return;
        close();
      } else {
        const map = mapRef.current;
        const step = { '+': map?.zoomIn, '-': map?.zoomOut, '0': map?.home, '=': map?.zoomIn }[event.key];
        if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
        if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
        step();
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, [closable, close]);

  // What has the keyboard may go: a row as it opens something, a list or a panel as it closes, or anything with new
  // data. An open panel then takes the keyboard; else it goes back to where what has closed was opened from. React
  // drops the blur of what it removes, so what is still held here was lost.
  const heldRef = useRef(false);
  useLayoutEffect(() => {
    if (!heldRef.current || document.activeElement !== document.body) return;
    const button = origin === 'unplaced' ? footRef.current?.querySelector<HTMLElement>('[data-unplaced]') : null;
    if (focus) panelRef.current?.focus();
    else if (button) button.focus();
    else mapRef.current?.focus();
  });
  const pick = (next: Focus) => {
    clearTimeout(timerRef.current);
    onFocus(next);
  };
  const keep = (next: ListTopic, keyboard: boolean) => {
    clearTimeout(timerRef.current);
    // What was only pointed at stays where it opened.
    setList({ grab: keyboard, kept: true, topic: topic && topicKey(topic) === topicKey(next) ? topic : next });
    setOrigin(next.kind === 'unplaced' ? 'unplaced' : 'map');
    onFocus(null);
    onList();
  };
  /** The panel says all there is about a node or a user that stands alone. */
  const told = (place: string) => {
    const spots = marks.find(each => each.id === place)?.spots ?? [];
    return spots.length === 1 && focus !== null && 'id' in focus && focus.id === spots[0]!.id;
  };
  /** A list that the keyboard went into stays until it leaves. */
  const inList = () => listRef.current?.contains(document.activeElement) === true;
  const point = (next: ListTopic | null) => {
    clearTimeout(timerRef.current);
    // On a phone a list is a sheet, which a press opens.
    if (kept || phone || inList()) return;
    const wanted = next?.kind === 'place' && told(next.place) ? null : next;
    if (wanted ? topic && topicKey(topic) === topicKey(wanted) : !topic) return;
    timerRef.current = setTimeout(setList, REST[wanted?.kind ?? 'off'], wanted && { grab: false, kept: false, topic: wanted });
  };
  const leave = () => {
    clearTimeout(timerRef.current);
    if (list && !kept && !inList()) setList(null);
  };

  const rows = useMemo((): ListRow[] => {
    if (pair) {
      return pair.links.map(link => ({
        end: <LinkEnd link={link} />, focus: { key: link.key, kind: 'link', whole: true }, id: link.key,
        name: model.nodes.get(link.from)!.name, to: model.nodes.get(link.to)!.name,
      }));
    }
    const cities = new Map(mark?.places.flatMap(place => place.spots.map(spot => [spot.id, place.city] as const)));
    return (mark?.spots ?? unplaced).map(spot => ({
      city: cities.get(spot.id), end: spot.state, focus: focusOf(spot), id: spot.id, name: spot.name, tone: spot.tone,
    }));
  }, [mark, model.nodes, pair, unplaced]);
  let title = mark?.title ?? t('network.legend.unplaced');
  if (pair) {
    const [lead] = pair.links;
    const [from, to] = [markOf.get(lead!.from)!, markOf.get(lead!.to)!];
    title = `${from.title} ${pair.links.every(link => markOf.get(link.from) === from) ? '→' : '⇄'} ${to.title}`;
  }

  const legend = useMemo(() => ({
    broken: lines.some(line => line.bad),
    cut: lines.some(line => line.cut),
    links: lines.some(line => !line.bad && !line.path),
    tones: new Set(marks.flatMap(({ spots }) => spots.map(spot => spot.tone))),
    tracing: lines.some(line => line.path),
  }), [lines, marks]);
  const refit = useCallback(() => mapRef.current?.refresh(), []);
  // The panel grows as what it shows arrives, and what it comes to cover makes room.
  useEffect(() => {
    const panel = panelRef.current;
    if (!focus || !panel) return;
    const observer = new ResizeObserver(refit);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [focus, refit]);

  const sheet = phone && kept;
  const view: MapView = {
    aim,
    chosen: (kept ? mark?.id : focus && 'id' in focus ? markOf.get(focus.id)?.id : undefined) ?? null,
    dark, lines, links: linkEnds, list: open, marks,
    named: aim !== null && aim.own.size === 0,
    names,
    onMove: leave,
    onScale: setScale,
    panel: focus ? (focus.kind === 'link' ? 'growing' : 'open') : null,
    phone, places, scene, site,
  };
  return (
    <div
      className='group/map absolute inset-0 isolate'
      onBlur={() => {
        heldRef.current = false;
      }}
      onFocus={() => {
        heldRef.current = true;
      }}
    >
      {waiting
        ? (
            // Centred in the room a panel leaves.
            <div className={cn('absolute inset-0 flex', focus && 'max-sm:bottom-[calc(46%+4rem)] sm:right-83')}>{waiting}</div>
          )
        : (
            <WorldMap
              controls={mapRef}
              focused={focus && 'id' in focus ? focus.id : null}
              footRef={footRef}
              listRef={listRef}
              model={model}
              onClear={() => {
                if (closable) close();
              }}
              // A second press on what opened a panel or a list closes it.
              onLine={(next) => {
                const [only] = next.links as [string];
                const several = next.links.length > 1;
                const again = several ? kept && pair?.links.some(link => link.key === only) : focus?.kind === 'link' && focus.key === only;
                setOrigin('map');
                if (again) close();
                else if (several) keep(next, false);
                else pick({ key: only, kind: 'link' });
              }}
              onMark={(pressed, keyboard) => {
                const [only] = pressed.spots as [Spot];
                const several = pressed.spots.length > 1;
                const again = several ? kept && pressed === mark : focus !== null && 'id' in focus && focus.id === only.id;
                setOrigin('map');
                if (again) close();
                else if (several) keep({ kind: 'place', place: pressed.id }, keyboard);
                else pick(focusOf(only));
              }}
              onPoint={point}
              onReach={(place) => {
                if (place === null) leave();
                else if (!kept && !phone) setList(told(place) ? null : { grab: false, kept: false, topic: { kind: 'place', place } });
              }}
              panelRef={panelRef}
              view={view}
            >
              {open && (
                <MapList
                  above={open.topic.kind === 'unplaced'}
                  closeLabel={t('common.close')}
                  grab={list!.grab}
                  key={topicKey(open.topic)}
                  onBlur={({ currentTarget, relatedTarget }) => {
                    if (!(relatedTarget instanceof Element && (currentTarget.contains(relatedTarget) || relatedTarget.closest('[data-place]')))) leave();
                  }}
                  onClose={close}
                  onPick={pick}
                  onPointerEnter={() => clearTimeout(timerRef.current)}
                  ref={listRef}
                  rows={rows}
                  sheet={sheet}
                  title={title}
                />
              )}
            </WorldMap>
          )}
      {focus && (
        <NetworkPanel
          focus={focus}
          model={model}
          nameOf={nameOf}
          network={network}
          onFocus={next => (next ? onFocus(next) : close())}
          ref={panelRef}
          routing={routing}
        />
      )}
      <MapFoot
        geo={geo}
        legend={legend}
        onFit={refit}
        onUnplaced={(keyboard) => {
          if (kept && topic?.kind === 'unplaced') close();
          else keep({ kind: 'unplaced' }, keyboard);
        }}
        phone={phone}
        ref={footRef}
        sheet={phone && (focus !== null || kept)}
        unplaced={waiting ? 0 : unplaced.length}
        unplacedOpen={kept && topic?.kind === 'unplaced'}
      >
        <ViewBar aria-label={t('network.tools.label')} className='gap-0.5 p-1' role='toolbar'>
          <Tool label={t('network.tools.names')} onClick={() => onNames(!names)} pressed={names}><Tags aria-hidden='true' /></Tool>
          <BarDivider className='mx-1' />
          {/* A phone zooms by pinching. */}
          <span className='contents max-sm:hidden'>
            <Tool label={t('network.tools.zoomOut')} onClick={() => mapRef.current?.zoomOut()}><ZoomOut aria-hidden='true' /></Tool>
            <Tool label={t('network.tools.zoomIn')} onClick={() => mapRef.current?.zoomIn()}><ZoomIn aria-hidden='true' /></Tool>
          </span>
          <Tool label={t('network.tools.home')} onClick={() => mapRef.current?.home()}><House aria-hidden='true' /></Tool>
        </ViewBar>
      </MapFoot>
    </div>
  );
}

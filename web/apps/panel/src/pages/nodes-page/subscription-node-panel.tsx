import type { ComponentProps, ReactNode } from 'react';

import { useTranslation } from 'react-i18next';
import { toast } from '@shared/components/ui/toast-manager';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CirclePlus, FileText, Layers3, Link2 } from 'lucide-react';
import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';

import type { SubscriptionNode } from '@/api/api-client';

import { queries } from '@/api/queries';
import { ApiRequestError } from '@/api/api-client';
import { compareText } from '@/utils/compare-text';
import { useApiClient } from '@/api/api-client-context';
import { RegionError } from '@/components/region-state';
import { SearchField } from '@/components/search-field';
import { SelectField } from '@/components/select-field';
import { useSavedOrder } from '@/hooks/use-saved-order';
import { usePageVisible } from '@/hooks/use-page-visible';
import { describeRequestError } from '@/components/error-notice';
import { useHeldQueryError } from '@/hooks/use-held-query-error';
import { WorkspaceToolbarActions } from '@/components/workspace-toolbar';
import { SortContext, useDraggedId, useSortWindow } from '@/components/sortable';
import { StripAction, StripDivider, TitleStrip } from '@/components/title-strip';
import { SubscriptionContentState } from '@/components/subscription-content-state';
import { Rail, RailCount, RailHeading, RailItem, RailItemOverlay } from '@/components/rail';

import type { SourceDialogMode } from './subscription-source-dialog';

import { nodeCardGrid } from './node-card-classes';
import { useSourceRefresh } from './use-source-refresh';
import { SourceDialogs, SourceRailItem } from './source-rail';
import { reorderVisibleNodes } from './subscription-node-order';
import { SubscriptionNodeDialog } from './subscription-node-dialog';
import { PoolNodeCard, PoolNodeCardOverlay } from './subscription-node-card';
import { ALL_ORIGINS, ALL_PROTOCOLS, matchesNode, originFilter } from './subscription-node-pool';

const orderMutationKey = ['subscription-node-order'];
/** The card the pool's nodes sit on, 16px in and 12px apart, which also holds its loading, failed and empty states. */
const poolCard = 'flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-surface-translucent)]';

/**
 * The pool's cards in their grid: every card of a small pool, and of a large
 * one the cards near the view and the one being dragged.
 */
function PoolGrid({ nodes, onOpen, saving, ...handlers }: {
  nodes: readonly SubscriptionNode[];
  saving: boolean;
  onOpen: (node: SubscriptionNode) => void;
} & Pick<ComponentProps<'ul'>, 'onClickCapture' | 'onKeyDownCapture' | 'onPointerDownCapture'>) {
  const { t } = useTranslation();
  const ids = useMemo(() => nodes.map(node => node.id), [nodes]);
  const { ref, slots, style } = useSortWindow(ids, useDraggedId());
  return (
    <ul
      aria-busy={saving || undefined}
      aria-label={t('nodes.tabs.imported')}
      className={nodeCardGrid}
      data-slot='pool-node-grid'
      ref={ref}
      style={style}
      {...handlers}
    >
      {slots.map(slot => (typeof slot === 'number'
        ? <PoolNodeCard index={slot} key={nodes[slot]!.id} node={nodes[slot]!} onOpen={onOpen} />
        : <li key='gap' {...slot} />))}
    </ul>
  );
}

/**
 * The subscription node pool beside the rail of its origins: every node, the
 * fleet's inbounds, then each source, which the rail adds, refreshes and
 * edits. The pool shows as a grid of panes in its saved order, unpaged and
 * drawn near the view, filtered by the rail's origin and the strip's
 * protocol and search. A drop saves the whole pool's new order; while it
 * saves the pending order shows, here or after coming back, no card drags,
 * and a pool that changed meanwhile is read again. A click opens a node's
 * detail.
 */
export function SubscriptionNodePanel({ sectionTabs }: { sectionTabs: ReactNode }) {
  const { t } = useTranslation();
  const client = useApiClient();
  const cache = useQueryClient();
  const enabled = usePageVisible();
  const list = useQuery({ ...queries.nodes(client), enabled, refetchInterval: enabled ? 15_000 : false });
  const listError = useHeldQueryError(list);
  const sourceList = useQuery({ ...queries.sources(client), enabled, refetchInterval: enabled ? 15_000 : false });
  const sourceError = useHeldQueryError(sourceList);
  const { refresh, refreshing } = useSourceRefresh();
  const [sourceDialog, setSourceDialog] = useState<SourceDialogMode | null>(null);
  const [origin, setOrigin] = useState(ALL_ORIGINS);
  const [protocol, setProtocol] = useState(ALL_PROTOCOLS);
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search.trim().toLowerCase());
  const [opened, setOpened] = useState<SubscriptionNode | null>(null);
  // A drag completes a click on the card it ends over; that click is not the user's.
  const draggingRef = useRef(false);
  const suppressClickRef = useRef(false);

  // The order a drop is saving, kept with the mutation so it survives leaving the tab.
  const pendingOrders = useMutationState({
    filters: { mutationKey: orderMutationKey, status: 'pending' },
    select: mutation => mutation.state.variables as string[] | undefined,
  });
  const pendingOrder = pendingOrders.at(-1);
  const saving = pendingOrders.length > 0;
  const saveOrder = useMutation({
    mutationKey: orderMutationKey,
    gcTime: 0,
    mutationFn: async (ids: string[]) => {
      try {
        cache.setQueryData(['nodes'], await client.setSubscriptionNodeOrder(ids));
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (error instanceof ApiRequestError && error.status === 409) {
          toast.add({ title: t('subscriptions.pool.orderConflict'), type: 'warning' });
        } else {
          toast.add({ title: t('subscriptions.pool.orderSaveFailed'), description: describeRequestError(error), type: 'error' });
        }
        // The confirmed order replaces the one that did not save.
        await cache.invalidateQueries({ queryKey: ['nodes'], exact: true });
      }
    },
  });

  const items = list.data?.items;
  const ordered = useMemo(() => {
    if (!items || !pendingOrder) return items ?? [];
    const byID = new Map(items.map(node => [node.id, node]));
    const placed = new Set(pendingOrder);
    return [...pendingOrder.flatMap(id => byID.get(id) ?? []), ...items.filter(node => !placed.has(node.id))];
  }, [items, pendingOrder]);
  // The fleet's inbounds are its own nodes; this view holds what the sources import, in the pool's order.
  const imported = useMemo(() => ordered.filter(node => node.origin.kind !== 'inbound'), [ordered]);
  // Sources keep the order the rail was dragged into, saved on the server.
  const { move: moveSource, ordered: sources } = useSavedOrder({
    failed: t('subscriptions.sources.orderSaveFailed'),
    items: sourceList.data,
    queryKey: queries.sources(client).queryKey,
    save: ids => client.setSubscriptionSourceOrder(ids),
    stale: t('subscriptions.sources.orderStale'),
  });
  // A drag in the rail completes a click on the source it ends over; that click is not the user's.
  const railDraggingRef = useRef(false);
  const railClickRef = useRef(false);
  const protocolChoices = useMemo(() => [
    { label: t('subscriptions.pool.allProtocols'), value: ALL_PROTOCOLS },
    ...[...new Set(imported.map(node => node.protocol))].sort(compareText).map(value => ({ label: value, value })),
  ], [imported, t]);
  // A filter whose choice left the pool shows everything again.
  const originValue = sources.some(source => `source:${source.id}` === origin) ? origin : ALL_ORIGINS;
  const protocolValue = protocolChoices.some(choice => choice.value === protocol) ? protocol : ALL_PROTOCOLS;
  const shown = useMemo(() => imported.filter(node =>
    (originValue === ALL_ORIGINS || originFilter(node) === originValue)
    && (protocolValue === ALL_PROTOCOLS || node.protocol === protocolValue)
    && matchesNode(node, query)), [imported, originValue, protocolValue, query]);
  const byID = useMemo(() => new Map(imported.map(node => [node.id, node])), [imported]);
  const sortItems = useMemo(() => shown.map(node => ({ id: node.id, label: node.display_name })), [shown]);
  const sourceItems = useMemo(() => sources.map(source => ({ id: source.id, label: source.name })), [sources]);

  function move(activeID: string, overID: string) {
    if (saving) return;
    const order = ordered.map(node => node.id);
    const next = reorderVisibleNodes(order, shown.map(node => node.id), activeID, overID);
    if (next !== order) saveOrder.mutate(next);
  }

  const empty = imported.length === 0;
  let content;
  if (list.isPending && !listError) {
    content = <SubscriptionContentState loading />;
  } else if (list.data === undefined) {
    content = <RegionError className='flex-1' error={listError} reload={() => void list.refetch()} title={t('subscriptions.pool.loadFailed')} />;
  } else if (empty && sourceList.data === undefined) {
    content = sourceError
      ? <RegionError className='flex-1' error={sourceError} reload={() => void sourceList.refetch()} title={t('subscriptions.sources.loadFailed')} />
      : <SubscriptionContentState loading />;
  } else if (empty) {
    content = <SubscriptionContentState kind='nodes' title={sources.length ? t('subscriptions.pool.empty') : t('subscriptions.sources.empty')} />;
  } else if (shown.length === 0) {
    content = <SubscriptionContentState kind='search' title={t('subscriptions.pool.noMatch')} />;
  } else {
    content = (
      <ScrollArea className='min-h-0 flex-1' contentClassName='p-4'>
        <SortContext
          ended={t('common.orderUpdated')}
          instructions={t('subscriptions.pool.dragInstructions')}
          items={sortItems}
          locked={saving}
          onDraggingChange={(dragging) => {
            draggingRef.current = dragging;
            if (dragging) suppressClickRef.current = true;
          }}
          onMove={move}
          renderOverlay={(id) => {
            const node = byID.get(id);
            return node ? <PoolNodeCardOverlay node={node} /> : null;
          }}
        >
          <PoolGrid
            nodes={shown}
            onClickCapture={(event) => {
              if (!suppressClickRef.current) return;
              event.preventDefault();
              event.stopPropagation();
            }}
            onKeyDownCapture={(event) => {
              if (!draggingRef.current && event.key !== 'F2') suppressClickRef.current = false;
            }}
            onOpen={setOpened}
            onPointerDownCapture={() => {
              if (!draggingRef.current) suppressClickRef.current = false;
            }}
            saving={saving}
          />
        </SortContext>
      </ScrollArea>
    );
  }

  return (
    <section className='flex min-h-0 min-w-0 flex-1 flex-col gap-[var(--workspace-content-gap)] [contain:size]'>
      <TitleStrip className='@container/nodes'>
        {sectionTabs}
        <StripDivider className='@max-[48rem]/nodes:hidden' />
        <WorkspaceToolbarActions className='flex-wrap gap-y-1 @max-[48rem]/nodes:basis-full'>
          <SelectField
            active={protocolValue !== ALL_PROTOCOLS}
            aria-label={t('subscriptions.pool.protocolFilter')}
            className='max-w-40 min-w-0 flex-none'
            items={protocolChoices}
            onValueChange={setProtocol}
            value={protocolValue}
            variant='flat'
          />
          <StripDivider className='max-sm:hidden' />
          <SearchField className='max-sm:order-last max-sm:basis-full' label={t('subscriptions.pool.search')} onValueChange={setSearch} value={search} />
          <StripDivider className='max-sm:hidden' />
          <StripAction
            className='ms-auto'
            icon={<CirclePlus aria-hidden='true' data-icon='inline-start' />}
            label={t('subscriptions.sources.add')}
            onClick={() => setSourceDialog({ kind: 'create' })}
          />
        </WorkspaceToolbarActions>
      </TitleStrip>
      {/* On a phone the rail takes a capped band above the grid. */}
      <div className='grid min-h-0 flex-1 grid-cols-[16rem_minmax(0,1fr)] gap-3 max-md:grid-cols-1 max-md:grid-rows-[minmax(0,10.5rem)_minmax(0,1fr)]'>
        <div
          className='contents'
          onClickCapture={(event) => {
            if (!railClickRef.current) return;
            event.preventDefault();
            event.stopPropagation();
          }}
          onKeyDownCapture={(event) => {
            if (!railDraggingRef.current && event.key !== 'F2') railClickRef.current = false;
          }}
          onPointerDownCapture={() => {
            if (!railDraggingRef.current) railClickRef.current = false;
          }}
        >
          <Rail label={t('subscriptions.pool.originFilter')}>
            <RailItem
              current={originValue === ALL_ORIGINS}
              end={<RailCount>{items ? imported.length : '—'}</RailCount>}
              icon={<Layers3 />}
              name={t('subscriptions.pool.allOrigins')}
              onClick={() => setOrigin(ALL_ORIGINS)}
            />
            <RailHeading end={<RailCount>{sourceList.data?.length ?? '—'}</RailCount>}>{t('subscriptions.pool.sources')}</RailHeading>
            <SortContext
              ended={t('subscriptions.sources.dragEnd')}
              instructions={t('subscriptions.sources.dragInstructions')}
              items={sourceItems}
              onDraggingChange={(dragging) => {
                railDraggingRef.current = dragging;
                if (dragging) railClickRef.current = true;
              }}
              onMove={moveSource}
              renderOverlay={(id) => {
                const source = sources.find(each => each.id === id);
                return source
                  ? <RailItemOverlay end={<RailCount>{source.node_count}</RailCount>} icon={source.kind === 'url' ? <Link2 /> : <FileText />} name={source.name} />
                  : null;
              }}
              strategy={verticalListSortingStrategy}
            >
              {sources.map(source => (
                <SourceRailItem
                  count={source.node_count}
                  current={originValue === `source:${source.id}`}
                  key={source.id}
                  onEdit={() => setSourceDialog({ kind: 'edit', source })}
                  onRefresh={() => void refresh(source)}
                  onSelect={() => setOrigin(`source:${source.id}`)}
                  refreshing={refreshing.has(source.id)}
                  sortable
                  source={source}
                />
              ))}
            </SortContext>
          </Rail>
        </div>
        <div className={poolCard}>{content}</div>
      </div>
      <SourceDialogs mode={sourceDialog} onModeChange={setSourceDialog} onRefresh={refresh} sources={sources} />
      {opened ? <SubscriptionNodeDialog key={opened.id} node={opened} onClose={() => setOpened(null)} /> : null}
    </section>
  );
}

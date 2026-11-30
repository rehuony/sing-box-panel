import type { KeyboardEvent } from 'react';

import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@shared/components/ui/button';
import { useDeferredValue, useRef, useState } from 'react';
import { toast } from '@shared/components/ui/toast-manager';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { ArrowLeftRight, CircleCheck, Copy, Search, Server } from 'lucide-react';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@shared/components/ui/input-group';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@shared/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@shared/components/ui/dialog';

import type { FleetNode } from '@/api/api-client';

import { queries } from '@/api/queries';
import { useApiClient } from '@/api/api-client-context';
import { LoadingState } from '@/components/loading-state';
import { useCurrentNode } from '@/stores/current-node.store';
import { useHeldQueryError } from '@/hooks/use-held-query-error';
import { RegionError, RegionState } from '@/components/region-state';
import { formatLogTimeCompact } from '@/utils/panel-log-presentation';

import { ConfigurationDiff } from './configuration-diff';
import { ConfigurationDiffPanel } from './configuration-diff-panel';

/** The source the dialog compares; nothing is chosen when it opens. */
const NO_SOURCE = '';

interface ConfigurationCopyProps {
  /** The editor's draft, which the copy replaces. */
  draft: string;
  disabled: boolean;
  onReplace: (content: string) => void;
}

/** A node's state as a dot, named for a reader. */
function StateDot({ state }: { state: FleetNode['state'] }) {
  const { t } = useTranslation();
  return (
    <span
      aria-label={t(`nodes.state.${state}`)}
      className={`size-1.5 flex-none self-center rounded-full ${state === 'online' ? 'bg-[var(--color-success)]' : 'bg-[var(--color-text-faint)]'}`}
      role='img'
    />
  );
}

/**
 * Copies another node's saved configuration into this node's editor: pick the
 * source from the fleet, see what replacing the draft changes, then replace it.
 * Nothing is saved; the draft stays unsaved until it is.
 */
export function ConfigurationCopyDialog({ disabled, draft, onReplace }: ConfigurationCopyProps) {
  const { i18n, t } = useTranslation();
  const client = useApiClient();
  const node = useCurrentNode();
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState(NO_SOURCE);
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search).trim().toLowerCase();
  const listRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLButtonElement>(null);
  // The dialog opens on its title, so no field takes the caret or a phone's keyboard before a choice.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const nodes = useQuery({ ...queries.fleetNodes(client), enabled: open });
  const others = (nodes.data?.items ?? []).filter(item => item.id !== node.id);
  const shown = others.filter(item => !query || `${item.name} ${item.hostname}`.toLowerCase().includes(query));
  const chosen = others.find(item => item.id === source);
  const file = useQuery({
    enabled: open && source !== NO_SOURCE,
    gcTime: 0,
    queryFn: ({ signal }) => client.forNode(source).getConfigurationFile(signal),
    queryKey: ['configurationCopy', source],
  });
  // Failed reads stay failed while they read again, so neither region flashes its loading state.
  const nodesError = useHeldQueryError(nodes);
  const fileError = useHeldQueryError(file, source);
  const content = file.data?.content ?? null;

  const savedAt = file.data?.updated_at;
  const sourceLine = chosen && (
    <>
      {'· '}
      {t('configuration.copy.from')}
      {' '}
      <span className='font-medium text-[var(--color-text-secondary)]'>{chosen.name}</span>
      {savedAt
        ? ` · ${t('configuration.copy.savedAt', { time: formatLogTimeCompact(savedAt, i18n.language, { seconds: false }) })}`
        : null}
    </>
  );
  let difference;
  if (!chosen) {
    difference = <ConfigurationDiffPanel><RegionState className='flex-1' icon={ArrowLeftRight} title={t('configuration.copy.choose')} /></ConfigurationDiffPanel>;
  } else if (file.isPending && fileError === null) {
    difference = <ConfigurationDiffPanel source={sourceLine}><LoadingState className='flex-1' fullScreen={false} label={t('configuration.copy.loading')} /></ConfigurationDiffPanel>;
  } else if (content === null) {
    difference = (
      <ConfigurationDiffPanel source={sourceLine}>
        <RegionError className='flex-1' error={fileError} reload={() => void file.refetch()} title={t('configuration.copy.failed', { name: chosen.name })} />
      </ConfigurationDiffPanel>
    );
  } else if (content === draft) {
    difference = (
      <ConfigurationDiffPanel end={t('configuration.copy.noChanges')} source={sourceLine}>
        <RegionState className='flex-1' icon={CircleCheck} title={t('configuration.copy.same')} />
      </ConfigurationDiffPanel>
    );
  } else {
    difference = <ConfigurationDiff next={content} original={draft} source={sourceLine} />;
  }

  function choose(id: string) {
    setSource(id);
  }

  /** Arrows, Home and End move through the list; from the search, Down enters it and Enter picks the first match. */
  function navigate(event: KeyboardEvent) {
    const rows = [...listRef.current?.querySelectorAll<HTMLButtonElement>('[role=option]') ?? []];
    if (rows.length === 0) return;
    const fromSearch = event.target instanceof HTMLInputElement;
    if (fromSearch && event.key === 'Enter') {
      event.preventDefault();
      choose(shown[0].id);
      return;
    }
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    const target = {
      ArrowDown: fromSearch ? 0 : Math.min(rows.length - 1, index + 1),
      ArrowUp: fromSearch ? undefined : Math.max(0, index - 1),
      End: fromSearch ? undefined : rows.length - 1,
      Home: fromSearch ? undefined : 0,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    rows[target].focus();
  }

  function replace() {
    if (!chosen) {
      toast.add({ title: t('configuration.copy.chooseFirst') });
      // The list beside the difference, or on a phone the select above it.
      const row = listRef.current?.querySelector<HTMLElement>('[role=option]');
      (row?.offsetParent ? row : pickerRef.current)?.focus();
      return;
    }
    if (content === null) return;
    if (content === draft) {
      toast.add({ title: t('configuration.copy.unchanged'), description: t('configuration.copy.same') });
      return;
    }
    onReplace(content);
    setOpen(false);
    toast.add({
      title: t('configuration.copy.replaced', { name: chosen.name }),
      description: t('configuration.copy.replacedDescription', { name: node.name }),
      type: 'success',
    });
  }

  let list;
  if (nodes.isPending && nodesError === null) {
    list = <LoadingState className='flex-1' fullScreen={false} label={t('configuration.copy.loadingNodes')} />;
  } else if (nodesError !== null) {
    list = <RegionError className='flex-1' error={nodesError} reload={() => void nodes.refetch()} title={t('configuration.copy.nodesFailed')} />;
  } else if (others.length === 0) {
    list = <RegionState className='flex-1' icon={Server} title={t('configuration.copy.noNodes')} />;
  } else {
    list = (
      // The list scrolls only down: its rows take the panel's width and truncate within it.
      <ScrollArea className='min-h-0 flex-1' contentClassName='min-w-0! p-1'>
        <div aria-label={t('configuration.copy.source')} className='flex flex-col gap-0.5' onKeyDown={navigate} ref={listRef} role='listbox'>
          {shown.map((item, index) => (
            <button
              aria-selected={item.id === source}
              className='flex h-10 min-w-0 flex-none cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] px-2.5 text-start text-sm outline-none transition-colors duration-[var(--dur-micro)] ease-out hover:bg-[var(--color-hover)] focus-visible:shadow-[inset_0_0_0_1px_var(--ring)] aria-selected:bg-accent'
              key={item.id}
              onClick={() => choose(item.id)}
              role='option'
              // One stop in the tab order: the chosen node, else the first.
              tabIndex={item.id === source || (!shown.some(other => other.id === source) && index === 0) ? 0 : -1}
              type='button'
            >
              <StateDot state={item.state} />
              {/* The host gives way first, so the name stays whole as long as it can. */}
              <span className='min-w-0 truncate font-medium'>{item.name}</span>
              <span className='min-w-0 flex-1 truncate font-[family-name:var(--font-data)] text-xs text-[var(--color-text-faint)]'>{item.hostname}</span>
            </button>
          ))}
          {shown.length === 0 ? <p className='m-0 px-3 py-6 text-center text-sm text-muted-foreground'>{t('configuration.copy.noMatch')}</p> : null}
        </div>
      </ScrollArea>
    );
  }

  return (
    <>
      {/* In the bar's secondary colour at rest, as the version select beside it. */}
      <Button
        className='font-normal text-[var(--color-text-secondary)] hover:text-foreground [&_svg]:text-muted-foreground'
        disabled={disabled}
        onClick={() => {
          setSource(NO_SOURCE);
          setSearch('');
          setOpen(true);
        }}
        size='sm'
        type='button'
        variant='flat'
      >
        <Copy aria-hidden='true' data-icon='inline-start' />
        <span className='max-sm:sr-only'>{t('configuration.copy.action')}</span>
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent className='flex h-[min(44rem,calc(100dvh-2rem))] flex-col overflow-hidden max-sm:gap-4 max-sm:p-4' initialFocus={titleRef} size='workspace'>
          <DialogHeader>
            <DialogTitle className='outline-none' ref={titleRef} tabIndex={-1}>{t('configuration.copy.title')}</DialogTitle>
            <DialogDescription>{t('configuration.copy.description', { name: node.name })}</DialogDescription>
          </DialogHeader>
          {/* From 768px the nodes sit beside the difference; below it one select picks the node above it. */}
          <div className='grid min-h-0 flex-1 grid-cols-[16rem_minmax(0,1fr)] gap-4 max-md:grid-cols-1 max-md:grid-rows-[auto_minmax(0,1fr)] max-md:gap-3'>
            <div className='flex min-h-0 flex-col overflow-hidden rounded-lg border bg-card max-md:hidden'>
              <InputGroup className='h-10 flex-none rounded-none border-0 border-b bg-transparent has-[[data-slot=input-group-control]:focus-visible]:border-b-primary dark:bg-transparent'>
                <InputGroupAddon><Search aria-hidden='true' /></InputGroupAddon>
                <InputGroupInput
                  aria-label={t('configuration.copy.search')}
                  autoComplete='off'
                  onChange={event => setSearch(event.target.value)}
                  onKeyDown={navigate}
                  placeholder={t('configuration.copy.search')}
                  value={search}
                />
              </InputGroup>
              {list}
            </div>
            <Select<string>
              items={others.map(item => ({ label: item.name, value: item.id }))}
              onValueChange={value => value !== null && choose(value)}
              value={source || null}
            >
              <SelectTrigger aria-label={t('configuration.copy.source')} className='w-full md:hidden' ref={pickerRef}>
                <SelectValue placeholder={t('configuration.copy.sourcePlaceholder')}>
                  {(value: string | null) => {
                    const item = others.find(other => other.id === value);
                    return item
                      ? (
                          <span className='flex min-w-0 items-center gap-2.5'>
                            <StateDot state={item.state} />
                            <span className='truncate font-medium'>{item.name}</span>
                          </span>
                        )
                      : t('configuration.copy.sourcePlaceholder');
                  }}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {others.map(item => (
                    <SelectItem key={item.id} value={item.id}>
                      <StateDot state={item.state} />
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {difference}
          </div>
          <DialogFooter>
            <Button onClick={() => setOpen(false)} type='button' variant='outline'>{t('common.cancel')}</Button>
            <Button onClick={replace} type='button'>{t('configuration.copy.replace')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

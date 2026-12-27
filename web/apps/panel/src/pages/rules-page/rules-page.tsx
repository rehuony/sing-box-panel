import { Save, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { toast } from '@shared/components/ui/toast-manager';
import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { Entry } from '@/utils/rule-overlaps';
import type { RuleLine, Rules } from '@/api/api-client';

import { queries } from '@/api/queries';
import { analyse } from '@/utils/rule-overlaps';
import { affectedHosts } from '@/utils/host-routing';
import { useApiClient } from '@/api/api-client-context';
import { RegionError } from '@/components/region-state';
import { toastFailure } from '@/components/error-notice';
import { usePageVisible } from '@/hooks/use-page-visible';
import { HostRouteDialog } from '@/components/host-route-dialog';
import { useHeldQueryError } from '@/hooks/use-held-query-error';
import { DEFAULT_RULE_SET_ICON } from '@/constants/rule-set-icons';
import { StripAction, StripDivider, TitleStrip } from '@/components/title-strip';
import { listsOf, ownOf, useRuleSetMatches } from '@/hooks/use-rule-set-matches';
import { SubscriptionContentState } from '@/components/subscription-content-state';

import type { LibrarySet } from './rule-library';
import type { DraftSet } from './use-rules-draft';

import { RuleFind } from './rule-find';
import { RuleSetPane } from './rule-set-pane';
import { RuleSetRail } from './rule-set-rail';
import { entryKey } from './rule-entry-filter';
import { RuleImportDialog } from './rule-import-dialog';
import { RuleLibraryDialog } from './rule-library-dialog';
import { sameLines, useRulesDraft } from './use-rules-draft';

const card = 'flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-surface-translucent)]';

/** A name not yet used, numbered after the first. */
function freeName(base: string, taken: readonly string[]): string {
  const used = new Set(taken.map(name => name.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let index = 2; ; index++) {
    const name = `${base} ${index}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}

/**
 * The set a search picked, and its entry; the token changes on every pick,
 * so picking the same again still shows it.
 */
interface Focus {
  key: string;
  token: number;
  entry: string | null;
}

/**
 * The rules window: the rule sets in the user's own order, and the selected
 * set's entries, sources or text. Sets only gather matches; where their
 * traffic goes is set on the lines of the network. The strip finds which
 * sets hold a domain, an address or a word, and saves or discards every
 * set at once.
 */
export function RulesPage() {
  const { t } = useTranslation();
  const client = useApiClient();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const visible = usePageVisible();
  const [hosts, setHosts] = useState<string[]>([]);
  // The lists' download state changes on its own; the sets are read again while in view.
  const rules = useQuery({ ...queries.rules(client), enabled: visible, refetchInterval: visible ? 30_000 : false });
  const rulesError = useHeldQueryError(rules);
  const rulesLoading = rules.isPending && !rulesError;
  const draft = useRulesDraft(rules.data);
  const fleet = useQuery(queries.fleetStatus(client));
  const routedHosts = fleet.data?.items.filter(({ node }) => node.host_tun) ?? [];
  const routing = useQuery({ ...queries.routing(client), enabled: visible && routedHosts.length > 0 });
  const statuses = useMemo(() => new Map((rules.data?.lists ?? []).map(list => [list.source, list])), [rules.data]);
  const { loading, matches } = useRuleSetMatches(draft.sets, statuses, visible);
  const [selected, setSelected] = useState<string | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  // A blank set opens with its name ready to type.
  const [naming, setNaming] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'library' | 'import' | null>(null);
  const [textInvalid, setTextInvalid] = useState(false);
  const [refreshing, setRefreshing] = useState<ReadonlySet<string>>(() => new Set());

  const sets = useMemo(() => new Map(draft.sets.map(set => [set.key, set])), [draft.sets]);
  const current = sets.has(selected ?? '') ? selected! : draft.sets[0]?.key ?? null;
  const set = current ? sets.get(current) : undefined;
  const taken = draft.sets.map(each => each.name);
  const count = useCallback((each: { lines: readonly RuleLine[] }) => {
    const listed = listsOf(each).reduce((sum, source) => sum + (statuses.get(source)?.entry_count ?? 0), 0);
    return ownOf(each).length + listed;
  }, [statuses]);
  // Comparing a set with every other reads many entries; typing elsewhere goes first.
  const deferredMatches = useDeferredValue(matches);
  const analysis = useMemo(() => {
    const own = current ? deferredMatches.get(current) : undefined;
    return own ? analyse(own, [...deferredMatches.values()].filter(each => each.key !== current)) : null;
  }, [current, deferredMatches]);

  const refresh = useMutation({
    mutationFn: (sources: string[]) => client.refreshRuleLists(sources),
    onMutate: sources => setRefreshing(new Set(sources.length > 0 ? sources : statuses.keys())),
    onSuccess: (lists, sources) => {
      cache.setQueryData<Rules>(['rules'], value => value && { ...value, lists });
      const asked = sources.length > 0 ? sources : lists.map(list => list.source);
      const failed = lists.filter(list => asked.includes(list.source) && list.last_error).length;
      if (failed > 0) toast.add({ title: t('rules.refreshedSome', { ok: asked.length - failed, failed }), type: 'warning' });
      else toast.add({ title: t('rules.refreshed', { count: asked.length }), type: 'success' });
    },
    onError: error => toastFailure(t('rules.refreshFailed'), error),
    onSettled: () => setRefreshing(new Set()),
  });

  /** Whether the text being edited lets the view leave it. */
  function canLeave(): boolean {
    if (textInvalid) toast.add({ title: t('rules.fixText'), type: 'error' });
    return !textInvalid;
  }

  function pick(key: string) {
    if (key === current || !canLeave()) return;
    setSelected(key);
    setFocus(null);
    setNaming(null);
  }

  function found(key: string, entry: Entry | null) {
    if (!canLeave()) return;
    setSelected(key);
    setFocus(value => ({ key, entry: entry && entryKey(entry), token: (value?.token ?? 0) + 1 }));
    setNaming(null);
  }

  function addSets(next: DraftSet[], after?: string) {
    draft.addSets(next, after);
    setSelected(next.at(-1)!.key);
    setFocus(null);
    setNaming(null);
  }

  function addLibrary(picked: { set: LibrarySet; name: string }[]) {
    if (picked.length === 0) {
      toast.add({ title: t('rules.pickFirst'), type: 'warning' });
      return;
    }
    setDialog(null);
    const names = [...taken];
    addSets(picked.map(({ name, set: source }) => {
      const free = freeName(name, names);
      names.push(free);
      return { key: crypto.randomUUID(), id: '', name: free, icon: source.icon, lines: source.lines };
    }));
  }

  function addBlank() {
    if (!canLeave()) return;
    const key = crypto.randomUUID();
    addSets([{ key, id: '', name: freeName(t('rules.newSet'), taken), icon: DEFAULT_RULE_SET_ICON, lines: [] }]);
    setNaming(key);
  }

  function duplicate(source: DraftSet) {
    if (!canLeave()) return;
    addSets([{ ...source, key: crypto.randomUUID(), id: '', name: freeName(t('rules.copyName', { name: source.name }), taken) }], source.key);
  }

  function remove(source: DraftSet) {
    const index = draft.sets.findIndex(each => each.key === source.key);
    draft.removeSet(source.key);
    setSelected(draft.sets[index + 1]?.key ?? draft.sets[index - 1]?.key ?? null);
    setTextInvalid(false);
    toast.add({ title: t('rules.deleted', { name: source.name }), type: 'success' });
  }

  function route(source: DraftSet) {
    if (!source.id) {
      toast.add({ title: t('rules.routeUnsaved'), type: 'warning' });
      return;
    }
    void navigate(`/network?set=${encodeURIComponent(source.id)}#network-topology`);
  }

  function save() {
    if (!canLeave()) return;
    const names = new Set<string>();
    for (const each of draft.sets) {
      const name = each.name.trim().toLowerCase();
      if (!name || names.has(name)) {
        setSelected(each.key);
        toast.add({ title: name ? t('rules.nameTaken', { name: each.name.trim() }) : t('rules.nameMissing'), type: 'error' });
        return;
      }
      names.add(name);
    }
    if (fleet.data && routedHosts.length && rules.data) {
      const current = new Map(draft.sets.map(each => [each.id, each.lines]));
      const changed = new Set(rules.data.sets.filter(each => !sameLines(each.lines, current.get(each.id) ?? []))
        .map(each => each.id));
      const units = routing.data?.tables.filter(table =>
        table.lines.some(line => line.sets.some(id => changed.has(id))));
      const affected = routing.data && units
        ? affectedHosts(fleet.data, units.map(table => table.unit), [routing.data])
        : routedHosts.map(({ node }) => node.name);
      if (changed.size && affected.length) {
        setHosts(affected);
        return;
      }
    }
    draft.save();
  }

  let pane;
  if (rules.data === undefined) {
    pane = (
      <div className={card}>
        {rulesLoading
          ? <SubscriptionContentState loading />
          : <RegionError className='flex-1' error={rulesError} reload={() => void rules.refetch()} title={t('rules.loadFailed')} />}
      </div>
    );
  } else if (set) {
    const shownFocus = focus?.key === set.key ? focus : null;
    pane = (
      <RuleSetPane
        analysis={analysis}
        entryCount={count(set)}
        highlight={shownFocus?.entry ?? null}
        key={`${set.key}:${shownFocus?.token ?? 0}`}
        loading={loading}
        onChange={patch => draft.updateSet(set.key, patch)}
        onDelete={() => remove(set)}
        onDuplicate={() => duplicate(set)}
        onRefresh={source => !refresh.isPending && refresh.mutate([source])}
        onRenameEnd={() => setNaming(null)}
        onRoute={() => route(set)}
        onTextInvalid={setTextInvalid}
        refreshing={refreshing}
        set={set}
        sets={sets}
        startRenaming={naming === set.key}
        statuses={statuses}
        takenNames={taken.filter(name => name !== set.name)}
      />
    );
  } else {
    pane = <div className={card}><SubscriptionContentState kind='rules' title={t('rules.empty')} /></div>;
  }

  const lastFetched = [...statuses.values()].map(list => list.fetched_at ?? '').sort().at(-1) || undefined;
  return (
    <section className='flex min-h-0 min-w-0 flex-1 flex-col gap-[var(--workspace-content-gap)] [contain:size]'>
      <h1 className='sr-only'>{t('nav.rules')}</h1>
      <TitleStrip>
        <RuleFind loading={loading} matches={matches} onPick={found} sets={draft.sets} />
        <StripDivider />
        <span className='text-compact whitespace-nowrap text-[var(--color-text-faint)] tabular-nums max-sm:hidden' role='status'>
          {draft.changes > 0 ? t('common.pendingChanges', { count: draft.changes }) : null}
        </span>
        <StripAction
          icon={<Undo2 aria-hidden='true' data-icon='inline-start' />}
          disabled={draft.saving || draft.changes === 0}
          label={t('common.revert')}
          labelClassName='max-sm:sr-only'
          onClick={() => {
            draft.discard();
            setTextInvalid(false);
          }}
        />
        <StripDivider />
        <StripAction
          aria-busy={draft.saving || undefined}
          disabled={draft.saving || draft.changes === 0}
          icon={<Save aria-hidden='true' data-icon='inline-start' />}
          aria-label={draft.saving ? t('common.saving') : undefined}
          label={t('common.save')}
          labelClassName='max-sm:sr-only'
          onClick={save}
        />
      </TitleStrip>
      <div className='grid min-h-0 flex-1 grid-cols-[16rem_minmax(0,1fr)] gap-3 max-md:grid-cols-1 max-md:grid-rows-[minmax(0,10.5rem)_minmax(0,1fr)]'>
        {rules.data === undefined
          ? <div className={card}>{rulesLoading ? <SubscriptionContentState loading /> : null}</div>
          : (
              <RuleSetRail
                count={count}
                current={current}
                failed={[...statuses.values()].filter(list => list.last_error).length}
                lastFetched={lastFetched}
                listCount={statuses.size}
                onBlank={addBlank}
                onImport={() => canLeave() && setDialog('import')}
                onLibrary={() => canLeave() && setDialog('library')}
                onMove={draft.moveSet}
                onPick={pick}
                onRefresh={() => !refresh.isPending && refresh.mutate([])}
                refreshing={refresh.isPending && refreshing.size === statuses.size}
                sets={draft.sets}
              />
            )}
        {pane}
      </div>
      {dialog === 'library' ? <RuleLibraryDialog onAdd={addLibrary} onClose={() => setDialog(null)} taken={taken} /> : null}
      {dialog === 'import'
        ? (
            <RuleImportDialog
              onClose={() => setDialog(null)}
              onImport={(name, lines) => {
                setDialog(null);
                addSets([{ key: crypto.randomUUID(), id: '', name: freeName(name, taken), icon: DEFAULT_RULE_SET_ICON, lines }]);
              }}
            />
          )
        : null}
      {hosts.length > 0 && <HostRouteDialog apply={draft.save} close={() => setHosts([])} names={hosts} />}
    </section>
  );
}

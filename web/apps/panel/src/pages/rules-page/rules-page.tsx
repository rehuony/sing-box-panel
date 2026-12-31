import { Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { toast } from '@shared/components/ui/toast-manager';
import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { Entry } from '@/utils/rule-overlaps';
import type { RuleLine, RuleListStatus, Rules, RulesSave } from '@/api/api-client';

import { queries } from '@/api/queries';
import { affectedHosts } from '@/utils/host-routing';
import { TitleStrip } from '@/components/title-strip';
import { useApiClient } from '@/api/api-client-context';
import { FormActions } from '@/components/form-actions';
import { toastFailure } from '@/components/error-notice';
import { usePageVisible } from '@/hooks/use-page-visible';
import { analyse, findOverlap } from '@/utils/rule-overlaps';
import { HostRouteDialog } from '@/components/host-route-dialog';
import { useHeldQueryError } from '@/hooks/use-held-query-error';
import { DEFAULT_RULE_SET_ICON } from '@/constants/rule-set-icons';
import { RegionError, RegionState } from '@/components/region-state';
import { listsOf, ownOf, useRuleSetMatches } from '@/hooks/use-rule-set-matches';
import { SubscriptionContentState } from '@/components/subscription-content-state';

import type { RuleTab } from './rule-set-pane';
import type { DraftSet } from './use-rules-draft';

import { RuleFind } from './rule-find';
import { sameLines } from './rule-lines';
import { RuleSetPane } from './rule-set-pane';
import { RuleSetRail } from './rule-set-rail';
import { entryKey } from './rule-entry-filter';
import { useRulesDraft } from './use-rules-draft';
import { RuleImportDialog } from './rule-import-dialog';
import { RuleLibraryDialog } from './rule-library-dialog';

const card = 'flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-surface-translucent)]';

function waitingForDownload(list: RuleListStatus) {
  return !list.fetched_at && !list.last_error;
}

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
 * Reopen a pane on search or discard, clearing its local filters and editor.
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
 * sets hold a domain, an address or a word. The footer acts on this set only.
 */
export function RulesPage() {
  const { t } = useTranslation();
  const client = useApiClient();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const visible = usePageVisible();
  const [confirmation, setConfirmation] = useState<{ names: string[]; apply: () => void } | null>(null);
  // Saving schedules the first download. Follow its result without starting a second download.
  const rules = useQuery({
    ...queries.rules(client),
    enabled: visible,
    refetchInterval: ({ state }) => visible && (state.data?.lists.some(waitingForDownload) ? 1_000 : 30_000),
  });
  const rulesError = useHeldQueryError(rules);
  const rulesLoading = rules.isPending && !rulesError;
  const [tab, setTab] = useState<RuleTab>('entries');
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

  const sets = useMemo(() => new Map(draft.sets.map(set => [set.key, set])), [draft.sets]);
  const current = sets.has(selected ?? '') ? selected! : draft.sets[0]?.key ?? null;
  const set = current ? sets.get(current) : undefined;
  const changed = !!set && draft.dirty(set.key);
  const textInvalid = !!set && draft.textInvalid(set.key);
  const saved = rules.data?.sets ?? [];
  // A different draft can be reverted, so it still reserves its persisted name.
  const reserved = [...draft.sets, ...saved.map(each => ({ key: each.id, name: each.name }))];
  const taken = reserved.map(each => each.name);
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
    onSuccess: async (lists, sources) => {
      await cache.cancelQueries({ queryKey: ['rules'], exact: true });
      cache.setQueryData<Rules>(['rules'], value => value && { ...value, lists });
      const asked = sources.length > 0 ? sources : lists.map(list => list.source);
      const failed = lists.filter(list => asked.includes(list.source) && list.last_error).length;
      if (failed > 0) toast.add({ title: t('rules.refreshedSome', { ok: asked.length - failed, failed }), type: 'warning' });
      else toast.add({ title: t('rules.refreshed', { count: asked.length }), type: 'success' });
    },
    onError: error => toastFailure(t('rules.refreshFailed'), error),
  });
  const pending = new Set(rules.data?.lists.filter(waitingForDownload).map(list => list.source));
  const refreshing = refresh.isPending
    ? new Set(refresh.variables.length ? refresh.variables : statuses.keys())
    : pending;

  /** Whether the text being edited lets the view leave it. */
  function canLeave(): boolean {
    if (textInvalid) toast.add({ title: t('rules.fixText'), type: 'error' });
    if (set?.editing) toast.add({ title: t('rules.entries.finishEdit'), type: 'warning' });
    return !draft.saving && !textInvalid && !set?.editing;
  }

  function pick(key: string) {
    if (key === current || !canLeave()) return;
    setSelected(key);
    setFocus(null);
    setNaming(null);
  }

  function openPane(key: string, entry: Entry | null) {
    setSelected(key);
    if (entry) setTab('entries');
    setFocus(value => ({ key, entry: entry && entryKey(entry), token: (value?.token ?? 0) + 1 }));
    setNaming(null);
  }

  function selectNeighbor(key: string) {
    const index = draft.sets.findIndex(each => each.key === key);
    setSelected(draft.sets[index + 1]?.key ?? draft.sets[index - 1]?.key ?? null);
    setFocus(null);
    setNaming(null);
  }

  function revert() {
    if (!set) return;
    draft.discard(set);
    if (!set.removed && !saved.some(each => each.id === set.id)) selectNeighbor(set.key);
    else openPane(set.key, null);
  }

  function addSets(next: DraftSet[], after?: string) {
    draft.addSets(next, after);
    setTab('entries');
    setSelected(next.at(-1)!.key);
    setFocus(null);
    setNaming(null);
  }

  function addLibrary(picked: RulesSave['sets']) {
    draft.addLibrary(picked, (id) => {
      setDialog(null);
      setTab('entries');
      openPane(id, null);
    });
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
    if (!canLeave()) return;
    if (source.id) draft.updateSet(source, { removed: true });
    else revert();
  }

  function route(source: DraftSet) {
    if (!source.id) {
      toast.add({ title: t('rules.routeUnsaved'), type: 'warning' });
      return;
    }
    void navigate(`/network?set=${encodeURIComponent(source.id)}#network-topology`);
  }

  function save() {
    if (!set || !canLeave()) return;
    const name = set.name.trim().toLowerCase();
    if (!set.removed && (!name || saved.some(each => each.id !== set.id && each.name.toLowerCase() === name))) {
      toast.add({ title: name ? t('rules.nameTaken', { name: set.name }) : t('rules.nameMissing'), type: 'error' });
      return;
    }
    const apply = () => draft.save(set, (id) => {
      if (!id) selectNeighbor(set.key);
      else if (id !== set.key) openPane(id, null);
    });
    const original = saved.find(each => each.id === set.id);
    if (original && (set.removed || !sameLines(original.lines, set.lines)) && fleet.data && routedHosts.length) {
      const units = routing.data?.tables.filter(table => table.lines.some(line => line.sets.includes(set.id)));
      const affected = routing.data && units
        ? affectedHosts(fleet.data, units.map(table => table.unit), [routing.data])
        : routedHosts.map(({ node }) => node.name);
      if (affected.length) {
        setConfirmation({ names: affected, apply });
        return;
      }
    }
    apply();
  }

  let pane;
  if (rules.data === undefined) {
    pane = (
      rulesLoading
        ? <SubscriptionContentState loading />
        : <RegionError className='flex-1' error={rulesError} reload={() => void rules.refetch()} title={t('rules.loadFailed')} />
    );
  } else if (set?.removed) {
    pane = <RegionState className='min-h-0 flex-1' icon={Trash2} title={t('rules.pendingDelete', { name: set.name })} />;
  } else if (set) {
    const shownFocus = focus?.key === set.key ? focus : null;
    pane = (
      <RuleSetPane
        analysis={analysis}
        entryCount={count(set)}
        highlight={shownFocus?.entry ?? null}
        key={`${set.key}:${shownFocus?.token ?? 0}`}
        loading={loading || listsOf(set).some(source => pending.has(source))}
        onChange={(patch, invalid) => {
          setSelected(set.key);
          draft.updateSet(set, patch, invalid);
        }}
        onDelete={() => remove(set)}
        onDuplicate={() => duplicate(set)}
        onOverlap={(key, row) => {
          const other = matches.get(key);
          if (!other || !canLeave()) return;
          const found = findOverlap(row, other);
          if (found) openPane(key, found);
        }}
        onRefresh={source => !refresh.isPending && refresh.mutate([source])}
        onRenameEnd={() => setNaming(null)}
        onRoute={() => route(set)}
        onTabChange={setTab}
        refreshing={refreshing}
        set={set}
        sets={sets}
        startRenaming={naming === set.key}
        statuses={statuses}
        tab={tab}
        takenNames={reserved.filter(each => each.key !== set.key).map(each => each.name)}
      />
    );
  } else {
    pane = <SubscriptionContentState kind='rules' title={t('rules.empty')} />;
  }

  const lastFetched = [...statuses.values()].map(list => list.fetched_at ?? '').sort().at(-1) || undefined;
  return (
    <section className='flex min-h-0 min-w-0 flex-1 flex-col gap-[var(--workspace-content-gap)] [contain:size]'>
      <h1 className='sr-only'>{t('nav.rules')}</h1>
      <TitleStrip>
        <RuleFind
          loading={loading || pending.size > 0}
          matches={matches}
          onPick={(key, entry) => canLeave() && openPane(key, entry)}
          sets={draft.sets}
        />
      </TitleStrip>
      <div className='grid min-h-0 flex-1 grid-cols-[16rem_minmax(0,1fr)] gap-3 max-md:grid-cols-1 max-md:grid-rows-[minmax(0,10.5rem)_minmax(0,1fr)]'>
        {rules.data === undefined
          ? <div className={card}>{rulesLoading ? <SubscriptionContentState loading /> : null}</div>
          : (
              <RuleSetRail
                count={count}
                current={current}
                downloading={pending.size}
                failed={[...statuses.values()].filter(list => list.last_error).length}
                lastFetched={lastFetched}
                listCount={statuses.size}
                onBlank={addBlank}
                onImport={() => canLeave() && setDialog('import')}
                onLibrary={() => canLeave() && setDialog('library')}
                onMove={(from, to) => {
                  setSelected(current);
                  draft.moveSet(from, to);
                }}
                onPick={pick}
                onRefresh={() => !refresh.isPending && refresh.mutate([])}
                refreshing={refresh.isPending}
                saving={draft.saving}
                sets={draft.sets}
              />
            )}
        <div className={card}>
          <div className='contents' inert={draft.saving}>{pane}</div>
          {set && (
            <FormActions
              canSave={changed && !set.editing && !textInvalid && !draft.sorting}
              dirty={changed}
              onRevert={revert}
              onSave={save}
              saving={draft.saving}
              status={changed && !set.removed ? t('common.pendingChanges', { count: 1 }) : null}
            />
          )}
        </div>
      </div>
      {dialog === 'library' && (
        <RuleLibraryDialog
          busy={draft.saving || draft.sorting}
          onAdd={addLibrary}
          onClose={() => setDialog(null)}
          taken={taken}
        />
      )}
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
      {confirmation && (
        <HostRouteDialog apply={confirmation.apply} close={() => setConfirmation(null)} names={confirmation.names} />
      )}
    </section>
  );
}

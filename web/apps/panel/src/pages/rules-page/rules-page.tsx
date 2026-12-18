import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { CirclePlus, Save, Undo2 } from 'lucide-react';
import { toast } from '@shared/components/ui/toast-manager';
import { useCallback, useDeferredValue, useMemo, useState } from 'react';

import { queries } from '@/api/queries';
import { matchTarget } from '@/utils/traffic-target';
import { useApiClient } from '@/api/api-client-context';
import { RegionError } from '@/components/region-state';
import { usePageVisible } from '@/hooks/use-page-visible';
import { usePhoneLayout } from '@/hooks/use-phone-layout';
import { DEFAULT_RULE_SET_ICON } from '@/constants/rule-set-icons';
import { SubscriptionContentState } from '@/components/subscription-content-state';
import { StripAction, StripDivider, StripSearch, TitleStrip } from '@/components/title-strip';

import type { SetSize } from './rule-set-list';
import type { LibrarySet } from './rule-library';
import type { DraftSet } from './use-rules-draft';
import type { RoutingContext } from './rule-set-pane';

import { trouble } from './rule-ways';
import { lineKey } from './rule-lines';
import { targetNodes } from './target-nodes';
import { RuleSetList } from './rule-set-list';
import { useRulesDraft } from './use-rules-draft';
import { RestPane, RuleSetPane } from './rule-set-pane';
import { RuleLibraryDialog } from './rule-library-dialog';

/** The selection that is the rest of the traffic rather than a set. */
const REST = 'rest';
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
 * The rules window: one ordered list of rule sets every client follows,
 * then where the rest of the traffic goes, beside the selected set's
 * destination and lines. The strip searches the sets, or, given a domain
 * or an address, asks the saved rules where it goes and marks the set and
 * line that decide it; it adds sets from the library and saves or discards
 * the whole list at once.
 */
export function RulesPage() {
  const { t } = useTranslation();
  const client = useApiClient();
  const visible = usePageVisible();
  const phone = usePhoneLayout();
  // The lists' download state changes on its own; the list is read again while in view.
  const rules = useQuery({ ...queries.rules(client), enabled: visible, refetchInterval: visible ? 30_000 : false });
  const pool = useQuery({ ...queries.nodes(client), enabled: visible });
  const fleet = useQuery({ ...queries.fleetStatus(client), enabled: visible });
  // Where the saved rules send traffic changes with the fleet; it is read again while in view.
  const network = useQuery({ ...queries.network(client), enabled: visible, refetchInterval: visible ? 30_000 : false });
  const draft = useRulesDraft(rules.data);
  const [selected, setSelected] = useState<string | null>(null);
  const [paneOpen, setPaneOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [textInvalid, setTextInvalid] = useState(false);
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search.trim().toLowerCase());
  const target = matchTarget(query);
  const match = useQuery({
    queryKey: ['rules', 'match', target],
    queryFn: ({ signal }) => client.matchRule(target!, signal),
    enabled: target !== null && visible,
    staleTime: 5_000,
  });

  const nodes = useMemo(() => targetNodes(fleet.data?.items ?? [], pool.data?.items ?? []), [fleet.data, pool.data]);
  const context: RoutingContext = useMemo(() => ({
    entries: network.data?.entries.map(entry => entry.node_id) ?? [],
    network: network.data,
  }), [network.data]);
  const savedSets = useMemo(() => new Map((rules.data?.sets ?? []).map(each => [each.id, each])), [rules.data]);
  const lists = useMemo(() => new Map((rules.data?.lists ?? []).map(list => [list.source, list])), [rules.data]);
  const size: SetSize = useCallback(set => set.lines.reduce((sum, line) => sum + (line.kind === 'list' ? lists.get(line.value)?.entry_count ?? 0 : 1), 0), [lists]);

  const hit = target !== null && match.data ? match.data : null;
  const hitSet = hit?.set_id ? draft.sets.find(set => set.id === hit.set_id)?.key ?? null : null;
  const restHit = hit !== null && !hit.set_id;
  let hitLine: string | null = null;
  if (hit?.list) hitLine = lineKey({ kind: 'list', value: hit.list });
  else if (hit?.line) hitLine = lineKey(hit.line);
  const shown = target !== null || query === ''
    ? draft.sets
    : draft.sets.filter(set =>
        set.name.toLowerCase().includes(query) || set.lines.some(line => line.value.includes(query)));
  let current: string | null = selected === REST || shown.some(set => set.key === selected)
    ? selected
    : shown[0]?.key ?? REST;
  if (hitSet) current = hitSet;
  else if (restHit) current = REST;
  const set = draft.sets.find(each => each.key === current);
  const taken = draft.sets.map(each => each.name);

  function pick(key: string) {
    setSelected(key);
    setPaneOpen(true);
    if (target !== null) setSearch('');
  }

  function addLibrary(picked: { set: LibrarySet; name: string }[]) {
    setAdding(false);
    if (picked.length === 0) return;
    const names = [...taken];
    const sets: DraftSet[] = picked.map(({ name, set: source }) => {
      const free = freeName(name, names);
      names.push(free);
      return { key: crypto.randomUUID(), id: '', name: free, icon: source.icon, lines: source.lines, target: source.target, exceptions: [] };
    });
    draft.addSets(sets);
    setSelected(sets.at(-1)!.key);
    setSearch('');
  }

  function addBlank() {
    setAdding(false);
    const key = crypto.randomUUID();
    draft.addSets([{ key, id: '', name: freeName(t('rules.newSet'), taken), icon: DEFAULT_RULE_SET_ICON, lines: [], target: { kind: 'auto' }, exceptions: [] }]);
    setSelected(key);
    setPaneOpen(true);
    setSearch('');
  }

  function remove(key: string) {
    const index = draft.sets.findIndex(each => each.key === key);
    draft.removeSet(key);
    setSelected(draft.sets[index + 1]?.key ?? draft.sets[index - 1]?.key ?? REST);
  }

  function save() {
    if (textInvalid) {
      toast.add({ title: t('rules.fixText'), type: 'error' });
      return;
    }
    const names = new Set<string>();
    for (const each of draft.sets) {
      const name = each.name.trim().toLowerCase();
      if (!name || names.has(name)) {
        setSelected(each.key);
        setSearch('');
        toast.add({ title: name ? t('rules.nameTaken', { name: each.name.trim() }) : t('rules.nameMissing'), type: 'error' });
        return;
      }
      names.add(name);
    }
    draft.save();
  }

  let pane;
  if (rules.data === undefined) {
    pane = rules.isPending
      ? <SubscriptionContentState loading />
      : <RegionError className='flex-1' error={rules.error} reload={() => void rules.refetch()} title={t('rules.loadFailed')} />;
  } else if (set) {
    pane = (
      <RuleSetPane
        hitLine={current === hitSet ? hitLine : null}
        key={set.key}
        lists={lists}
        context={context}
        nodes={nodes}
        onBack={phone ? () => setPaneOpen(false) : undefined}
        onChange={patch => draft.updateSet(set.key, patch)}
        onDelete={() => remove(set.key)}
        onTextInvalid={setTextInvalid}
        saved={savedSets.get(set.id)}
        set={set}
        takenNames={taken.filter(name => name !== set.name)}
      />
    );
  } else {
    pane = (
      <RestPane
        context={context}
        final={draft.final}
        nodes={nodes}
        onBack={phone ? () => setPaneOpen(false) : undefined}
        onFinal={draft.setFinal}
        saved={rules.data?.final}
      />
    );
  }

  return (
    <section className='flex min-h-0 min-w-0 flex-1 flex-col gap-[var(--workspace-content-gap)] [contain:size]'>
      <h1 className='sr-only'>{t('nav.rules')}</h1>
      <TitleStrip>
        <StripSearch label={t('rules.search')} onValueChange={setSearch} value={search} />
        <StripDivider />
        <StripAction icon={<CirclePlus aria-hidden='true' data-icon='inline-start' />} label={t('rules.addSets')} labelClassName='max-sm:sr-only' onClick={() => setAdding(true)} />
        <StripDivider />
        <span className='text-compact whitespace-nowrap text-[var(--color-text-faint)] tabular-nums max-sm:hidden' role='status'>
          {draft.changes > 0 ? t('rules.unsaved', { count: draft.changes }) : null}
        </span>
        {draft.changes > 0
          ? <StripAction disabled={draft.saving} icon={<Undo2 aria-hidden='true' data-icon='inline-start' />} label={t('rules.discard')} labelClassName='max-sm:sr-only' onClick={draft.discard} />
          : null}
        <StripAction
          disabled={draft.saving || draft.changes === 0}
          icon={<Save aria-hidden='true' data-icon='inline-start' />}
          label={t(draft.saving ? 'rules.saving' : 'rules.save')}
          labelClassName='max-sm:sr-only'
          onClick={save}
        />
      </TitleStrip>
      <div className='grid min-h-0 flex-1 grid-cols-[minmax(0,26rem)_minmax(0,1fr)] gap-3 max-sm:grid-cols-1 max-lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]'>
        {!phone || !paneOpen
          ? (
              rules.data === undefined
                ? <div className={card}>{rules.isPending ? <SubscriptionContentState loading /> : null}</div>
                : (
                    <RuleSetList
                      current={current === REST ? null : current}
                      final={draft.final}
                      hit={hitSet}
                      nodes={nodes}
                      onFinal={draft.setFinal}
                      trouble={each => trouble(each, savedSets.get(each.id), network.data)}
                      onMove={draft.moveSet}
                      onPick={pick}
                      onPickRest={() => pick(REST)}
                      onTarget={(key, value) => draft.updateSet(key, { target: value })}
                      restCurrent={current === REST}
                      searching={query !== ''}
                      sets={shown}
                      size={size}
                    />
                  )
            )
          : null}
        {!phone || paneOpen ? <section aria-label={set?.name ?? t('rules.rest')} className={card}>{pane}</section> : null}
      </div>
      {adding
        ? <RuleLibraryDialog onAdd={addLibrary} onBlank={addBlank} onClose={() => setAdding(false)} taken={taken} />
        : null}
    </section>
  );
}

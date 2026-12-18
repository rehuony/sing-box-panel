import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@shared/components/ui/toast-manager';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { RuleException, RuleLine, Rules, RuleSet, RuleTarget } from '@/api/api-client';

import { ApiRequestError } from '@/api/api-client';
import { useApiClient } from '@/api/api-client-context';
import { toastFailure } from '@/components/error-notice';
import { remindRestart } from '@/components/status-line';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';

import { lineKey } from './rule-lines';

/** A set of the draft; key stays the same while it is edited, and a new set has no id yet. */
export interface DraftSet extends RuleSet {
  key: string;
}

interface Draft {
  /** The version the draft saves over. */
  base: string;
  sets: DraftSet[];
  final: RuleTarget;
}

function fromSaved(rules: Rules): Draft {
  return { sets: rules.sets.map(set => ({ ...set, key: set.id })), final: rules.final, base: rules.updated_at };
}

export function sameTarget(a: RuleTarget, b: RuleTarget): boolean {
  return a.kind === b.kind && (a.node_id ?? '') === (b.node_id ?? '') && (a.backup_node_id ?? '') === (b.backup_node_id ?? '');
}

function sameLines(a: readonly RuleLine[], b: readonly RuleLine[]): boolean {
  return a.length === b.length && a.every((line, index) => lineKey(line) === lineKey(b[index]!));
}

export function sameExceptions(a: readonly RuleException[], b: readonly RuleException[]): boolean {
  return a.length === b.length && a.every((each, index) =>
    each.entry_node_id === b[index]!.entry_node_id && sameTarget(each.target, b[index]!.target));
}

function sameSet(a: RuleSet, b: RuleSet): boolean {
  return a.name === b.name && a.icon === b.icon && sameTarget(a.target, b.target)
    && sameExceptions(a.exceptions, b.exceptions) && sameLines(a.lines, b.lines);
}

/** Sets added, changed or removed, one for a new order and one for the rest of the traffic. */
function countChanges(draft: Draft, saved: Rules): number {
  const byID = new Map(saved.sets.map(set => [set.id, set]));
  let count = draft.sets.filter((set) => {
    const before = byID.get(set.id);
    return !before || !sameSet(set, before);
  }).length;
  const kept = new Set(draft.sets.map(set => set.id));
  count += saved.sets.filter(set => !kept.has(set.id)).length;
  const order = draft.sets.filter(set => byID.has(set.id)).map(set => set.id);
  const savedOrder = saved.sets.filter(set => kept.has(set.id)).map(set => set.id);
  if (order.some((id, index) => id !== savedOrder[index])) count += 1;
  if (!sameTarget(draft.final, saved.final)) count += 1;
  return count;
}

/**
 * The rule list as it is edited: every set and the rest of the traffic in
 * one draft, saved as a whole at the version it started from. Leaving with
 * changes asks first. A save over a list changed elsewhere keeps the draft,
 * so saving again replaces what changed.
 */
export function useRulesDraft(saved: Rules | undefined) {
  const { t } = useTranslation();
  const client = useApiClient();
  const cache = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const current = draft ?? (saved ? fromSaved(saved) : null);
  const changes = draft && saved ? countChanges(draft, saved) : 0;

  const save = useMutation({
    mutationFn: (next: Draft) => client.saveRules({
      sets: next.sets.map(({ exceptions, icon, id, lines, name, target }) =>
        ({ ...(id ? { id } : {}), exceptions, icon, lines, name, target })),
      final: next.final,
    }, next.base),
    onSuccess: (rules) => {
      cache.setQueryData(['rules'], rules);
      setDraft(null);
      toast.add({ title: t('rules.saved'), type: 'success' });
      void remindRestart({ cache, client, t });
    },
    onError: async (error) => {
      if (error instanceof ApiRequestError && error.status === 412) {
        toast.add({ title: t('rules.stale'), type: 'warning' });
        const latest = await cache.fetchQuery({ queryKey: ['rules'], queryFn: () => client.getRules(), staleTime: 0 }).catch(() => null);
        if (latest) setDraft(value => value && { ...value, base: latest.updated_at });
        return;
      }
      toastFailure(t('rules.saveFailed'), error);
    },
  });

  function discard() {
    setDraft(null);
  }
  useUnsavedChanges(changes > 0, discard, save.isPending);

  function edit(change: (value: Draft) => Draft) {
    setDraft((value) => {
      const base = value ?? (saved ? fromSaved(saved) : null);
      if (!base) return null;
      const next = change(base);
      // A draft back where it started follows the saved list again.
      return saved && next.base === saved.updated_at && countChanges(next, saved) === 0 ? null : next;
    });
  }

  return {
    sets: current?.sets ?? [],
    final: current?.final ?? { kind: 'auto' as const },
    changes,
    saving: save.isPending,
    discard,
    save: () => current && changes > 0 && !save.isPending && save.mutate(current),
    updateSet: (key: string, patch: Partial<RuleSet>) =>
      edit(value => ({ ...value, sets: value.sets.map(set => set.key === key ? { ...set, ...patch } : set) })),
    addSets: (sets: DraftSet[]) => edit(value => ({ ...value, sets: [...value.sets, ...sets] })),
    removeSet: (key: string) => edit(value => ({ ...value, sets: value.sets.filter(set => set.key !== key) })),
    moveSet: (from: string, to: string) => edit((value) => {
      const sets = [...value.sets];
      const start = sets.findIndex(set => set.key === from);
      const end = sets.findIndex(set => set.key === to);
      if (start < 0 || end < 0) return value;
      sets.splice(end, 0, sets.splice(start, 1)[0]!);
      return { ...value, sets };
    }),
    setFinal: (final: RuleTarget) => edit(value => ({ ...value, final })),
  };
}

export type RulesDraft = ReturnType<typeof useRulesDraft>;

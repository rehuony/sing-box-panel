import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@shared/components/ui/toast-manager';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { RuleLine, Rules, RuleSet } from '@/api/api-client';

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
}

function fromSaved(rules: Rules): Draft {
  return { sets: rules.sets.map(set => ({ ...set, key: set.id })), base: rules.updated_at };
}

function sameLines(a: readonly RuleLine[], b: readonly RuleLine[]): boolean {
  return a.length === b.length && a.every((line, index) => lineKey(line) === lineKey(b[index]!));
}

function sameSet(a: RuleSet, b: RuleSet): boolean {
  return a.name === b.name && a.icon === b.icon && sameLines(a.lines, b.lines);
}

/** Sets added, changed or removed, and one for a new order. */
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
  return count;
}

/**
 * The rule sets as they are edited, in one draft saved as a whole at the
 * version it started from. Leaving with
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
      sets: next.sets.map(({ icon, id, lines, name }) => ({ ...(id ? { id } : {}), icon, lines, name })),
    }, next.base),
    onSuccess: (rules) => {
      cache.setQueryData(['rules'], rules);
      // Saving drops removed sets from the routing.
      void cache.invalidateQueries({ queryKey: ['routing'] });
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
    changes,
    saving: save.isPending,
    discard,
    save: () => current && changes > 0 && !save.isPending && save.mutate(current),
    updateSet: (key: string, patch: Partial<RuleSet>) =>
      edit(value => ({ ...value, sets: value.sets.map(set => set.key === key ? { ...set, ...patch } : set) })),
    /** Adds sets at the end, or after the set at a key. */
    addSets: (sets: DraftSet[], after?: string) => edit((value) => {
      const at = after ? value.sets.findIndex(set => set.key === after) + 1 : 0;
      const next = [...value.sets];
      next.splice(at > 0 ? at : next.length, 0, ...sets);
      return { ...value, sets: next };
    }),
    removeSet: (key: string) => edit(value => ({ ...value, sets: value.sets.filter(set => set.key !== key) })),
    moveSet: (from: string, to: string) => edit((value) => {
      const sets = [...value.sets];
      const start = sets.findIndex(set => set.key === from);
      const end = sets.findIndex(set => set.key === to);
      if (start < 0 || end < 0) return value;
      sets.splice(end, 0, sets.splice(start, 1)[0]!);
      return { ...value, sets };
    }),
  };
}

export type RulesDraft = ReturnType<typeof useRulesDraft>;

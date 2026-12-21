import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@shared/components/ui/toast-manager';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { Routing } from '@/api/api-client';

import { ApiRequestError } from '@/api/api-client';
import { useApiClient } from '@/api/api-client-context';
import { toastFailure } from '@/components/error-notice';
import { remindRestart } from '@/components/status-line';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';

import type { Plan } from './routing-graph';

import { DIRECT, tidyPlan } from './routing-graph';

interface Draft {
  plan: Plan;
  /** The version the draft saves over. */
  base: string;
  redo: Plan[];
  undo: Plan[];
}

const HISTORY = 80;

/** What one unit or group holds: its table and its group, as text to compare. */
function signatures(plan: Plan): Map<string, string> {
  const out = new Map<string, string>();
  const ids = new Set([...plan.tables.map(table => table.unit), ...plan.groups.map(group => group.id)]);
  for (const id of ids) {
    const table = plan.tables.find(each => each.unit === id);
    const group = plan.groups.find(each => each.id === id);
    out.set(id, JSON.stringify([table?.lines ?? [], table?.rest ?? DIRECT, group ?? null]));
  }
  return out;
}

/** The units and groups whose lines, rest or members differ. */
function countChanges(plan: Plan, saved: Plan): number {
  const a = signatures(plan);
  const b = signatures(saved);
  const empty = JSON.stringify([[], DIRECT, null]);
  return [...new Set([...a.keys(), ...b.keys()])].filter(id => (a.get(id) ?? empty) !== (b.get(id) ?? empty)).length;
}

/**
 * The network's routing as it is edited, in one draft saved as a whole at
 * the version it started from, with its own undo and redo. Leaving with
 * changes asks first. A save over a routing changed elsewhere keeps the
 * draft, so saving again replaces what changed.
 */
export function useRoutingDraft(saved: Routing | undefined) {
  const { t } = useTranslation();
  const client = useApiClient();
  const cache = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const savedPlan = useMemo(() => (saved ? tidyPlan({ groups: saved.groups, tables: saved.tables }) : null), [saved]);
  const plan = draft?.plan ?? savedPlan;
  const changes = draft && savedPlan ? countChanges(draft.plan, savedPlan) : 0;

  const save = useMutation({
    mutationFn: (next: Draft) => client.saveRouting(tidyPlan(next.plan), next.base),
    onSuccess: (routing) => {
      cache.setQueryData(['routing'], routing);
      void cache.invalidateQueries({ queryKey: ['network'] });
      setDraft(null);
      toast.add({ title: t('network.edit.saved'), type: 'success' });
      void remindRestart({ cache, client, t });
    },
    onError: async (error) => {
      if (error instanceof ApiRequestError && error.status === 412) {
        toast.add({ title: t('network.edit.stale'), type: 'warning' });
        const latest = await cache.fetchQuery({ queryKey: ['routing'], queryFn: () => client.getRouting(), staleTime: 0 }).catch(() => null);
        if (latest) setDraft(value => value && { ...value, base: latest.updated_at });
        return;
      }
      toastFailure(t('network.edit.saveFailed'), error);
    },
  });

  const start = (value: Draft | null): Draft | null => {
    if (value) return value;
    return saved && savedPlan ? { base: saved.updated_at, plan: savedPlan, redo: [], undo: [] } : null;
  };

  /** Applies a change; one that returns the same plan changes nothing and is not remembered. */
  function edit(change: (plan: Plan) => Plan) {
    setDraft((value) => {
      const current = start(value);
      if (!current) return value;
      const next = change(current.plan);
      if (next === current.plan) return value;
      return { ...current, plan: next, redo: [], undo: [...current.undo, current.plan].slice(-HISTORY) };
    });
  }

  function step(back: boolean) {
    setDraft((value) => {
      if (!value) return value;
      const from = back ? value.undo : value.redo;
      if (from.length === 0) return value;
      const plan = from.at(-1)!;
      const kept = from.slice(0, -1);
      const pushed = [...(back ? value.redo : value.undo), value.plan];
      return back ? { ...value, plan, redo: pushed, undo: kept } : { ...value, plan, redo: kept, undo: pushed };
    });
  }

  function discard() {
    if (savedPlan) edit(() => savedPlan);
  }
  // Switching between the map and the topology keeps the draft.
  useUnsavedChanges(changes > 0, () => setDraft(null), save.isPending, { allowSamePathNavigation: true });

  return {
    plan,
    changes,
    saving: save.isPending,
    canUndo: (draft?.undo.length ?? 0) > 0,
    canRedo: (draft?.redo.length ?? 0) > 0,
    edit,
    undo: () => step(true),
    redo: () => step(false),
    discard,
    save: () => {
      if (draft && changes > 0 && !save.isPending) save.mutate(draft);
    },
  };
}

export type RoutingDraft = ReturnType<typeof useRoutingDraft>;

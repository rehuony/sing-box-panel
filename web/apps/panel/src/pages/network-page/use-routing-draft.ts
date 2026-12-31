import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@shared/components/ui/toast-manager';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { Routing } from '@/api/api-client';

import { ApiRequestError } from '@/api/api-client';
import { useApiClient } from '@/api/api-client-context';
import { toastFailure } from '@/components/error-notice';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';

import type { Plan } from './routing-graph';
import type { Workspace } from './topology-workspace';

import { DIRECT, tidyPlan } from './routing-graph';

interface Draft {
  base: string;
  original: Plan;
  redo: Workspace[];
  undo: Workspace[];
  current: Workspace;
}

const HISTORY = 80;

/** What one unit or group holds: its table and its group, as text to compare. */
function signatures(plan: Plan): Map<string, string> {
  const out = new Map<string, string>();
  const tables = new Map(plan.tables.map(table => [table.unit, table]));
  const groups = new Map(plan.groups.map(group => [group.id, group]));
  for (const id of new Set([...tables.keys(), ...groups.keys()])) {
    const table = tables.get(id);
    const group = groups.get(id);
    out.set(id, JSON.stringify([table?.lines ?? [], table?.rest ?? DIRECT, group ?? null]));
  }
  return out;
}

/** Only routing and membership can affect a managed host's traffic. */
function changedUnits(plan: Plan, saved: Plan): string[] {
  const a = signatures(plan);
  const b = signatures(saved);
  const empty = JSON.stringify([[], DIRECT, null]);
  return [...new Set([...a.keys(), ...b.keys()])].filter(id => (a.get(id) ?? empty) !== (b.get(id) ?? empty));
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
  const original = useMemo(() => {
    const document = saved?.unresolved ?? saved;
    return document ? tidyPlan(document) : null;
  }, [saved]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const initial = useMemo<Draft | null>(() => original && saved
    ? ({
        base: saved.updated_at, original, redo: [], undo: [],
        current: { plan: original, keep: new Set<string>(), kept: null, cleanup: [] },
      })
    : null, [original, saved]);
  const current = draft?.current ?? initial?.current;
  const previous = draft?.original;
  const plan = current?.plan;
  const changes = useMemo(() => plan && previous ? changedUnits(plan, previous) : [], [plan, previous]);
  const dirty = useMemo(() => {
    if (!plan || !previous) return false;
    const nodes = new Set(plan.nodes);
    const saved = previous.nodes ?? [];
    return changes.length > 0 || saved.length !== nodes.size || saved.some(id => !nodes.has(id));
  }, [changes, plan, previous]);

  // A local move must never turn a newer remote document into a draft.
  if (draft && initial && !dirty && draft.original !== initial.original) {
    setDraft({ ...initial, current: { ...initial.current, keep: draft.current.keep, kept: draft.current.kept } });
  }

  const save = useMutation({
    mutationFn: ({ current, base }: Draft) => client.saveRouting({
      ...tidyPlan(current.plan),
      ...(current.cleanup.length && { cleanup: current.cleanup }),
    }, base),
    onSuccess: (routing) => {
      cache.setQueryData(['routing'], routing);
      void cache.invalidateQueries({ queryKey: ['network'] });
      void cache.invalidateQueries({ queryKey: ['preview'] });
      const original = tidyPlan(routing.unresolved ?? routing);
      setDraft(value => value && {
        base: routing.updated_at, original, redo: [], undo: [],
        current: { ...value.current, plan: original, cleanup: [] },
      });
      toast.add({ title: t('network.edit.saved'), type: 'success' });
    },
    onError: async (error, { current }) => {
      if (error instanceof ApiRequestError && error.status === 412) {
        toast.add({ title: t('network.edit.stale'), type: 'warning' });
        const latest = await cache.fetchQuery({ queryKey: ['routing'], queryFn: () => client.getRouting(), staleTime: 0 }).catch(() => null);
        // A retry replaces the latest document, including any TUN routes
        // another editor added since this draft started.
        if (latest) {
          setDraft(value => value && {
            ...value, base: latest.updated_at, original: tidyPlan(latest.unresolved ?? latest),
          });
        }
        return;
      }
      if (error instanceof ApiRequestError && error.status === 409 && current.cleanup.length) {
        for (const key of ['routing', 'network', 'nodes', 'rules']) void cache.invalidateQueries({ queryKey: [key] });
        toast.add({ title: t('network.canvas.changed'), type: 'warning' });
        return;
      }
      toastFailure(t('network.edit.saveFailed'), error);
    },
  });

  function edit(change: (workspace: Workspace) => Workspace) {
    if (save.isPending) return;
    setDraft((value) => {
      const state = value ?? initial;
      if (!state) return value;
      const next = change(state.current);
      if (next === state.current) return value;
      return { ...state, current: next, redo: [], undo: [...state.undo, state.current].slice(-HISTORY) };
    });
  }

  function step(back: boolean) {
    if (save.isPending) return;
    setDraft((value) => {
      if (!value) return value;
      const from = back ? value.undo : value.redo;
      if (from.length === 0) return value;
      const current = from.at(-1)!;
      const kept = from.slice(0, -1);
      const pushed = [...(back ? value.redo : value.undo), value.current];
      return back ? { ...value, current, redo: pushed, undo: kept } : { ...value, current, redo: kept, undo: pushed };
    });
  }

  // Switching between the map and the topology keeps the draft.
  useUnsavedChanges(dirty, () => setDraft(null), save.isPending, { allowSamePathNavigation: true });

  return {
    plan,
    changes,
    workspace: current,
    unresolved: saved?.unresolved,
    dirty,
    saving: save.isPending,
    canUndo: (draft?.undo.length ?? 0) > 0,
    canRedo: (draft?.redo.length ?? 0) > 0,
    edit,
    undo: () => step(true),
    redo: () => step(false),
    save: () => {
      if (draft && dirty && !save.isPending) save.mutate(draft);
    },
  };
}

export type RoutingDraft = ReturnType<typeof useRoutingDraft>;

import { arrayMove } from '@dnd-kit/sortable';
import { useTranslation } from 'react-i18next';
import { useMemo, useRef, useState } from 'react';
import { toast } from '@shared/components/ui/toast-manager';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { Rules, RuleSet, RulesSave } from '@/api/api-client';

import { queries } from '@/api/queries';
import { ApiRequestError } from '@/api/api-client';
import { useApiClient } from '@/api/api-client-context';
import { toastFailure } from '@/components/error-notice';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';

import { sameLines } from './rule-lines';

/** New sets have a local key until the server assigns their ID. */
export interface DraftSet extends RuleSet {
  key: string;
  editing?: boolean;
}

interface Edit {
  value: DraftSet;
  /** Detect a change to this set even if a background read already advanced the list version. */
  original?: RuleSet;
  textInvalid?: boolean;
}

function sameSet(a: RuleSet, b: RuleSet): boolean {
  return a.name === b.name && a.icon === b.icon && sameLines(a.lines, b.lines);
}

/** Only reorder persisted rows. A local key has no place in a PUT until its own save. */
function ordered(sets: RuleSet[], keys: readonly string[]) {
  const positions = new Map(keys.map((key, index) => [key, index]));
  return [...sets].sort((a, b) => (positions.get(a.id) ?? keys.length) - (positions.get(b.id) ?? keys.length));
}

export function useRulesDraft(saved: Rules | undefined) {
  const { t } = useTranslation();
  const client = useApiClient();
  const cache = useQueryClient();
  const [edits, setEdits] = useState(() => new Map<string, Edit>());
  // The visible slots of new sets survive a save, a reorder and its rollback.
  const [layout, setLayout] = useState<string[]>([]);
  const orderRef = useRef<{ confirmed: string[]; pending: string[] } | null>(null);

  async function write(sets: RulesSave['sets'], version: string) {
    const result = await client.saveRules({ sets }, version);
    await cache.cancelQueries({ queryKey: ['rules'], exact: true });
    cache.setQueryData(['rules'], result);
    return result;
  }

  const order = useMutation({
    mutationFn: async (base: Rules) => {
      // While a request is in flight keep only the most recent drop. Its
      // content and If-Match come from the preceding successful response.
      const queue = orderRef.current!;
      let current = base;
      while (queue.pending !== queue.confirmed) {
        const keys = queue.pending;
        current = await write(ordered(current.sets, keys), current.updated_at);
        queue.confirmed = keys;
      }
      orderRef.current = null;
    },
    onError: async (error) => {
      const { confirmed, pending } = orderRef.current!;
      orderRef.current = null;
      // Restore local slots too, unless the user inserted or removed a draft while waiting.
      setLayout(keys => keys === pending ? confirmed : keys);
      if (error instanceof ApiRequestError && error.status === 412) {
        toast.add({ title: t('rules.orderStale'), type: 'warning' });
      } else {
        toastFailure(t('rules.orderFailed'), error);
      }
      await cache.invalidateQueries({ queryKey: ['rules'], exact: true });
    },
  });

  const sets = useMemo(() => {
    if (!saved) return [];
    const persisted = order.isPending ? ordered(saved.sets, layout) : saved.sets;
    const rows = persisted.map(set => edits.get(set.id)?.value ?? { ...set, key: set.id });
    const ids = new Set(persisted.map(set => set.id));
    // A draft removed by another editor stays available for copying or reverting.
    const local = [...edits.values()].filter(edit => !ids.has(edit.value.key));
    const positions = new Map(layout.map((key, index) => [key, index]));
    const at = (edit: Edit) => positions.get(edit.value.key) ?? layout.length;
    for (const edit of local.sort((a, b) => at(a) - at(b))) {
      rows.splice(at(edit), 0, edit.value);
    }
    return rows;
  }, [saved, edits, layout, order.isPending]);

  function forget(key: string, replacement: string | null) {
    setEdits((before) => {
      const next = new Map(before);
      next.delete(key);
      return next;
    });
    if (replacement === null) setLayout(keys => keys.filter(each => each !== key));
    else if (replacement !== key) setLayout(keys => keys.map(each => each === key ? replacement : each));
  }

  function updateSet(set: DraftSet, patch: Partial<DraftSet>, invalid?: boolean) {
    setEdits((before) => {
      const edit = before.get(set.key);
      const value = { ...(edit?.value ?? set), ...patch };
      const original = edit?.original ?? saved?.sets.find(each => each.id === set.id);
      const textInvalid = invalid ?? edit?.textInvalid;
      const next = new Map(before);
      if (original && !textInvalid && !value.editing && sameSet(value, original)) {
        next.delete(set.key);
      } else {
        next.set(set.key, { value, original, textInvalid });
      }
      return next;
    });
  }

  function addSets(added: DraftSet[], after?: string) {
    const keys = sets.map(set => set.key);
    keys.splice(after ? keys.indexOf(after) + 1 : keys.length, 0, ...added.map(set => set.key));
    setLayout(keys);
    setEdits((before) => {
      const next = new Map(before);
      for (const value of added) next.set(value.key, { value });
      return next;
    });
  }

  function acknowledge(key: string, original: RuleSet) {
    setEdits((before) => {
      const edit = before.get(key);
      return edit ? new Map(before).set(key, { ...edit, original }) : before;
    });
  }

  const save = useMutation({
    mutationFn: ({ input, version }: { input: RulesSave['sets']; key?: string; version: string; deleting?: boolean }) => write(input, version),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['routing'] });
    },
    onError: async (error, { key, deleting }) => {
      if (error instanceof ApiRequestError && error.status === 412) {
        toast.add({ title: t(deleting ? 'rules.deleteStale' : key ? 'rules.stale' : 'rules.libraryStale'), type: 'warning' });
        try {
          const latest = await cache.fetchQuery({ ...queries.rules(client), staleTime: 0 });
          const original = latest.sets.find(each => each.id === key);
          if (original) acknowledge(original.id, original);
        } catch (readError) {
          toastFailure(t('rules.loadFailed'), readError);
        }
        return;
      }
      toastFailure(t(deleting ? 'rules.deleteFailed' : 'rules.saveFailed'), error);
    },
  });

  /** Save a library selection in one write, leaving all local edits in their slots. */
  function addLibrary(added: RulesSave['sets'], onSaved: (id: string) => void) {
    if (!saved || save.isPending || order.isPending) return;
    save.mutate({ input: [...saved.sets, ...added], version: saved.updated_at }, {
      onSuccess: result => onSaved(result.sets.at(-1)!.id),
    });
  }

  function saveSet(set: DraftSet, action: 'save' | 'delete', onSaved: (id: string | null) => void) {
    const deleting = action === 'delete';
    const edit = edits.get(set.key);
    if (!saved || save.isPending || order.isPending || (!edit && !deleting) || edit?.textInvalid || set.editing) return;
    const { icon, id, lines, name } = set;
    if (deleting && !id) {
      forget(set.key, null);
      onSaved(null);
      return;
    }
    const input: RulesSave['sets'] = [...saved.sets];
    let index = input.findIndex(each => each.id === id);
    if (id) {
      const current = saved.sets[index];
      if (!current) {
        toast.add({ title: t('rules.missing'), type: 'warning' });
        return;
      }
      if (edit?.original && !sameSet(current, edit.original)) {
        acknowledge(set.key, current);
        toast.add({ title: t(deleting ? 'rules.deleteStale' : 'rules.stale'), type: 'warning' });
        return;
      }
      if (deleting) input.splice(index, 1);
      else input[index] = { id, icon, lines, name };
    } else {
      const before = new Set(sets.slice(0, sets.findIndex(each => each.key === set.key)).map(each => each.id));
      index = saved.sets.filter(each => before.has(each.id)).length;
      input.splice(index, 0, { icon, lines, name });
    }
    save.mutate({ input, version: saved.updated_at, key: set.key, deleting }, {
      onSuccess: (result) => {
        const key = deleting ? null : result.sets[index]!.id;
        forget(set.key, key);
        onSaved(key);
      },
    });
  }

  function moveSet(from: string, to: string) {
    if (!saved || save.isPending || from === to) return;
    if (order.isPending && !orderRef.current) return; // Reloading after a failed write.
    const keys = sets.map(set => set.key);
    const start = keys.indexOf(from);
    const end = keys.indexOf(to);
    if (start < 0 || end < 0) return;
    const next = arrayMove(keys, start, end);
    setLayout(next);
    const ids = new Set(saved.sets.map(set => set.id));
    const persisted = next.filter(key => ids.has(key));
    if (keys.filter(key => ids.has(key)).every((key, i) => key === persisted[i])) return;
    if (orderRef.current) {
      orderRef.current.pending = next;
    } else {
      orderRef.current = { confirmed: keys, pending: next };
      order.mutate(saved);
    }
  }

  function discard(set: DraftSet) {
    forget(set.key, saved?.sets.some(each => each.id === set.id) ? set.key : null);
  }

  useUnsavedChanges(edits.size > 0, () => setEdits(new Map()), save.isPending);
  return {
    sets,
    dirty: (key: string) => edits.has(key),
    saving: save.isPending,
    sorting: order.isPending,
    textInvalid: (key: string) => !!edits.get(key)?.textInvalid,
    discard,
    save: saveSet,
    updateSet,
    addLibrary,
    addSets,
    moveSet,
  };
}

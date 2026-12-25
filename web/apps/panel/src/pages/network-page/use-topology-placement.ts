import { useState } from 'react';

import type { Box, Positions } from './topology-layout';

/** Placement belongs to this Network workspace, never to a saved routing table. */
export function useTopologyPlacement() {
  const [keep, setKeep] = useState<ReadonlySet<string>>(() => new Set());
  const [kept, setKept] = useState<Positions | null>(null);

  function include(id: string, box?: Box) {
    setKeep(value => new Set(value).add(id));
    if (box) setKept(value => value && new Map(value).set(id, box));
  }

  function remove(id: string) {
    setKeep((value) => {
      const next = new Set(value);
      next.delete(id);
      return next;
    });
    setKept((value) => {
      if (!value?.has(id)) return value;
      const next = new Map(value);
      next.delete(id);
      return next;
    });
  }

  return { keep, kept, setKept, include, remove };
}

export type TopologyPlacement = ReturnType<typeof useTopologyPlacement>;

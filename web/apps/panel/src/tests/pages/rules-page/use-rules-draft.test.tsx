import type { PropsWithChildren } from 'react';

import { useQuery } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

import type { Rules } from '@/api/api-client';

import { queries } from '@/api/queries';
import { deferred } from '@/tests/deferred';
import { TestRouter } from '@/tests/test-router';
import { ApiRequestError } from '@/api/api-client';
import { useRulesDraft } from '@/pages/rules-page/use-rules-draft';
import { ApiClientProvider, useApiClient } from '@/api/api-client-context';
import { createMockApiClient, testRules } from '@/tests/api/mock-api-client';

const [streaming, direct] = testRules.sets;
const extra = { id: 'rule_set_extra', name: 'Extra', icon: 'layers', lines: [] };

async function mount(initial = testRules) {
  const client = createMockApiClient();
  client.getRules.mockResolvedValue(initial);
  const { result } = renderHook(() => {
    const rules = useQuery(queries.rules(useApiClient()));
    return useRulesDraft(rules.data);
  }, {
    wrapper: ({ children }: PropsWithChildren) => (
      <TestRouter initialEntries={['/rules']}><ApiClientProvider client={client}>{children}</ApiClientProvider></TestRouter>
    ),
  });
  await waitFor(() => expect(result.current.sets).toHaveLength(initial.sets.length));
  return { client, draft: result, names: () => result.current.sets.map(set => set.name) };
}

describe('rule set order', () => {
  it('rolls a stale drop back to the latest server order without saving or losing a local edit', async () => {
    const { client, draft, names } = await mount();
    const pending = deferred<Rules>();
    client.saveRules.mockReturnValueOnce(pending.promise);
    client.getRules.mockResolvedValue({ ...testRules, sets: [extra, streaming, direct], updated_at: '2026-08-26T08:00:00Z' });
    act(() => draft.current.updateSet(draft.current.sets[0], { name: 'Edited' }));
    act(() => draft.current.moveSet(streaming.id, direct.id));
    await waitFor(() => expect(names()).toEqual(['Direct', 'Edited']));
    expect(client.saveRules).toHaveBeenCalledWith({ sets: [direct, streaming] }, testRules.updated_at);
    pending.reject(new ApiRequestError('stale', { status: 412, code: 'precondition_failed' }));
    await waitFor(() => expect(names()).toEqual(['Extra', 'Edited', 'Direct']));
    expect(client.saveRules).toHaveBeenCalledOnce();
  });

  it('restores an inserted draft’s slot when a persisted set fails to move past it', async () => {
    const { client, draft, names } = await mount();
    client.saveRules.mockRejectedValueOnce(new ApiRequestError('failed', { status: 503, code: 'unavailable' }));
    act(() => draft.current.addSets([{ ...extra, id: '', key: 'local' }], streaming.id));
    act(() => draft.current.moveSet(streaming.id, direct.id));
    await waitFor(() => expect(client.saveRules).toHaveBeenCalledOnce());
    expect(client.saveRules).toHaveBeenCalledWith({ sets: [direct, streaming] }, testRules.updated_at);
    await waitFor(() => expect(names()).toEqual(['Streaming', 'Extra', 'Direct']));
    expect(draft.current.dirty('local')).toBe(true);
  });

  it('combines drops during a write and sends the final order at the returned version', async () => {
    const { client, draft, names } = await mount({ ...testRules, sets: [streaming, direct, extra] });
    const pending = deferred<Rules>();
    client.saveRules.mockReturnValueOnce(pending.promise);
    act(() => draft.current.moveSet(streaming.id, direct.id));
    await waitFor(() => expect(names()).toEqual(['Direct', 'Streaming', 'Extra']));
    act(() => draft.current.moveSet(extra.id, direct.id));
    act(() => draft.current.moveSet(streaming.id, direct.id));
    expect(names()).toEqual(['Extra', 'Streaming', 'Direct']);
    expect(client.saveRules).toHaveBeenCalledOnce();
    const updated = '2026-08-26T08:00:00.000000002Z';
    pending.resolve({ ...testRules, sets: [direct, streaming, extra], updated_at: updated });
    await waitFor(() => expect(draft.current.sorting).toBe(false));
    expect(client.saveRules).toHaveBeenCalledTimes(2);
    expect(client.saveRules).toHaveBeenLastCalledWith({ sets: [extra, streaming, direct] }, updated);
    expect(names()).toEqual(['Extra', 'Streaming', 'Direct']);
  });

  it('keeps inserted drafts in place when reverting the preceding set and saving the first of the batch', async () => {
    const { client, draft, names } = await mount();
    const added = ['C', 'D'].map(name => ({ ...extra, name, id: '', key: name }));
    act(() => draft.current.updateSet(draft.current.sets[0], { name: 'Edited' }));
    act(() => draft.current.addSets(added, streaming.id));
    act(() => draft.current.discard(draft.current.sets[0]));
    expect(names()).toEqual(['Streaming', 'C', 'D', 'Direct']);
    const saved = vi.fn();
    act(() => draft.current.save(draft.current.sets[1], 'save', saved));
    await waitFor(() => expect(draft.current.sets[1].id).toBeTruthy());
    expect(saved).toHaveBeenCalledWith(draft.current.sets[1].id);
    expect(client.saveRules.mock.calls[0][0].sets.map(set => set.name)).toEqual(['Streaming', 'C', 'Direct']);
    expect(names()).toEqual(['Streaming', 'C', 'D', 'Direct']);
    expect(draft.current.dirty('D')).toBe(true);
  });
});

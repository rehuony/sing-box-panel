import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor, within } from '@testing-library/react';

import '@/i18n';
import type { ApiClient } from '@/api/api-client';

import { TestRouter } from '@/tests/test-router';
import { ApiRequestError } from '@/api/api-client';
import { RulesPage } from '@/pages/rules-page/rules-page';
import { ApiClientProvider } from '@/api/api-client-context';
import { createMockApiClient, testFleetStatus, testMetrics, testNetwork, testNode, testRules } from '@/tests/api/mock-api-client';

function mount(client = createMockApiClient()) {
  render(<TestRouter initialEntries={['/rules']}><ApiClientProvider client={client}><RulesPage /></ApiClientProvider></TestRouter>);
  return client;
}

describe('rules page', () => {
  it('adds library sets and typed rules, then saves every set at once at the version it was read', async () => {
    const user = userEvent.setup();
    const client = mount();
    await screen.findByRole('button', { name: /^Streaming/ });
    await user.click(screen.getByRole('button', { name: 'Add rule sets' }));
    const library = await screen.findByRole('dialog', { name: 'Add rule sets' });
    await user.click(within(library).getByRole('checkbox', { name: 'Telegram' }));
    await user.click(within(library).getByRole('checkbox', { name: 'GitHub' }));
    await user.click(within(library).getByRole('button', { name: 'Add 2' }));
    // The last set added opens; a line typed into it joins its rules.
    const pane = await screen.findByRole('region', { name: 'GitHub' });
    await user.type(within(pane).getByRole('textbox', { name: 'Add rules' }), 'gist.example.com{Enter}');
    expect(within(within(pane).getByRole('list', { name: 'Rules of GitHub' })).getByText('gist.example.com')).toBeVisible();
    expect(screen.getByText('2 unsaved changes')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(client.saveRules).toHaveBeenCalledOnce());
    const [input, version] = vi.mocked(client.saveRules).mock.calls[0];
    expect(version).toBe(testRules.updated_at);
    expect(input.sets.map(set => set.name)).toEqual(['Streaming', 'Direct', 'Telegram', 'GitHub']);
    expect(input.sets[0].id).toBe('rule_set_streaming');
    expect(input.sets[2].id).toBeUndefined();
    expect(input.sets[3].lines).toContainEqual({ kind: 'domain_suffix', value: 'gist.example.com' });
    await waitFor(() => expect(screen.queryByText(/unsaved change/)).not.toBeInTheDocument());
  });

  it('keeps the draft when the rules changed elsewhere, so saving again replaces them', async () => {
    const user = userEvent.setup();
    const client = mount(createMockApiClient({
      saveRules: vi.fn<ApiClient['saveRules']>()
        .mockRejectedValueOnce(new ApiRequestError('stale', { status: 412, code: 'precondition_failed' }))
        .mockImplementation(async input => ({
          ...testRules,
          ...input,
          sets: input.sets.map((set, index) => ({ ...set, id: set.id || `new_${index}`, exceptions: set.exceptions ?? [] })),
          updated_at: '2026-08-26T09:00:00Z',
        })),
      getRules: vi.fn()
        .mockResolvedValueOnce(testRules)
        .mockResolvedValue({ ...testRules, updated_at: '2026-08-26T08:00:00Z' }),
    }));
    await user.click(await screen.findByRole('button', { name: /^Direct/ }));
    await user.click(screen.getByRole('button', { name: 'Delete Direct' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(client.saveRules).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(client.getRules).toHaveBeenCalledTimes(2));
    expect(screen.getByText('1 unsaved change')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(client.saveRules).toHaveBeenLastCalledWith(expect.objectContaining({ sets: [expect.objectContaining({ name: 'Streaming' })] }), '2026-08-26T08:00:00Z'));
  });

  it('opens the set a typed domain matches, with the matching rule marked', async () => {
    const user = userEvent.setup();
    const client = mount(createMockApiClient({
      matchRule: vi.fn().mockResolvedValue({ set_id: 'rule_set_streaming', line: { kind: 'domain_suffix', value: 'netflix.com' }, target: { kind: 'auto' } }),
    }));
    await screen.findByRole('button', { name: /^Streaming/ });
    await user.type(screen.getByRole('searchbox', { name: 'Search rule sets, or enter a domain or address' }), 'www.netflix.com');
    await waitFor(() => expect(client.matchRule).toHaveBeenCalledWith('www.netflix.com', expect.any(AbortSignal)));
    const pane = await screen.findByRole('region', { name: 'Streaming' });
    await waitFor(() => expect(within(pane).getByText('netflix.com').closest('li')).toHaveAttribute('aria-current', 'true'));
  });

  it('sends a set elsewhere from one entry and shows the way it takes from the others', async () => {
    const user = userEvent.setup();
    const relay = { ...testNode, id: 'node_relay', name: 'relay' };
    const client = mount(createMockApiClient({
      getFleetStatus: vi.fn().mockResolvedValue({
        items: [...testFleetStatus.items, { node: relay, metrics: testMetrics }],
      }),
      getNetwork: vi.fn().mockResolvedValue({
        ...testNetwork,
        entries: [testNode, relay].map(node => ({ node_id: node.id, inbound_tags: ['vless-in'], routes: [] })),
      }),
    }));
    const pane = await screen.findByRole('region', { name: 'Streaming' });
    await waitFor(() => expect(within(pane).getByRole('group', { name: 'The way from edge' }))
      .toHaveTextContent('Entry; it leaves here'));

    await user.click(within(pane).getByRole('button', { name: 'Send it elsewhere from one entry' }));
    await user.click(await screen.findByRole('menuitem', { name: 'relay' }));
    expect(within(pane).getByText('Other entries')).toBeVisible();
    await user.click(within(pane).getByRole('combobox', { name: 'Where Streaming goes from relay' }));
    await user.click(await screen.findByRole('option', { name: 'edge' }));

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(client.saveRules).toHaveBeenCalledOnce());
    expect(vi.mocked(client.saveRules).mock.calls[0][0].sets[0].exceptions)
      .toEqual([{ entry_node_id: 'node_relay', target: { kind: 'node', node_id: 'node_edge' } }]);
  });
});

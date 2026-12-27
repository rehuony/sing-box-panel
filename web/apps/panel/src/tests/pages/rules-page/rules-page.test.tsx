import { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { act, render, screen, waitFor, within } from '@testing-library/react';

import '@/i18n';
import type { ApiClient } from '@/api/api-client';

import { TestRouter } from '@/tests/test-router';
import { ApiRequestError } from '@/api/api-client';
import { RulesPage } from '@/pages/rules-page/rules-page';
import { ApiClientProvider } from '@/api/api-client-context';
import { createMockApiClient, testMetrics, testNode, testRouting, testRules } from '@/tests/api/mock-api-client';

function mount(client = createMockApiClient()) {
  render(<TestRouter initialEntries={['/rules']}><ApiClientProvider client={client}><RulesPage /></ApiClientProvider></TestRouter>);
  return client;
}

describe('rules page', () => {
  it('adds library sets and typed entries, then saves every set at once at the version it was read', async () => {
    const user = userEvent.setup();
    const client = mount();
    await screen.findByRole('button', { name: /^Streaming/ });
    await user.click(screen.getByRole('button', { name: 'New rule set' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Add from the library' }));
    const library = await screen.findByRole('dialog', { name: 'Add from the library' });
    await user.click(within(library).getByRole('checkbox', { name: 'Telegram' }));
    await user.click(within(library).getByRole('checkbox', { name: 'GitHub' }));
    await user.click(within(library).getByRole('button', { name: 'Add 2' }));
    // The last set added opens; entries typed into it join its own lines, and a list it has is skipped.
    const pane = await screen.findByRole('region', { name: 'GitHub' });
    await user.click(within(pane).getByRole('button', { name: 'Add entries' }));
    const adding = await screen.findByRole('dialog', { name: 'Add entries' });
    const field = EditorView.findFromDOM(within(adding).getByRole('textbox', { name: 'What to add, one a line' }))!;
    act(() => field.dispatch({ changes: { from: 0, insert: 'gist.example.com\ngeosite:github' } }));
    await user.click(within(adding).getByRole('button', { name: 'Add 1 item' }));
    expect(screen.getByText('2 unsaved changes')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(client.saveRules).toHaveBeenCalledOnce());
    const [input, version] = vi.mocked(client.saveRules).mock.calls[0];
    expect(version).toBe(testRules.updated_at);
    expect(input.sets.map(set => set.name)).toEqual(['Streaming', 'Direct', 'Telegram', 'GitHub']);
    expect(input.sets[0].id).toBe('rule_set_streaming');
    expect(input.sets[2].id).toBeUndefined();
    expect(input.sets[3].lines).toEqual([{ kind: 'list', value: 'geosite:github' }, { kind: 'domain_suffix', value: 'gist.example.com' }]);
    await waitFor(() => expect(screen.queryByText(/\d changes?$/)).not.toBeInTheDocument());
  });

  it('names a set only through its rename line: a taken name stays open, Escape restores and Enter keeps', async () => {
    const user = userEvent.setup();
    const client = mount();
    await screen.findByRole('button', { name: /^Streaming/ });
    await user.click(screen.getByRole('button', { name: 'New rule set' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Blank rule set' }));
    // A blank set opens with its name ready to type.
    const line = await screen.findByRole('textbox', { name: 'Rule set name' });
    expect(line).toHaveFocus();
    await user.clear(line);
    await user.type(line, 'direct{Enter}');
    expect(line).toHaveAttribute('aria-invalid', 'true');
    await user.clear(line);
    await user.type(line, 'Ads{Enter}');
    const pane = await screen.findByRole('region', { name: 'Ads' });
    expect(within(pane).queryByRole('textbox', { name: 'Rule set name' })).not.toBeInTheDocument();

    await user.click(within(pane).getByRole('button', { name: 'Rename' }));
    await user.type(within(pane).getByRole('textbox', { name: 'Rule set name' }), ' and trackers{Escape}');
    expect(within(pane).getByRole('button', { name: 'Rename' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(client.saveRules).toHaveBeenCalledOnce());
    expect(vi.mocked(client.saveRules).mock.calls[0][0].sets.map(set => set.name)).toEqual(['Streaming', 'Direct', 'Ads']);
  });

  it('warns about TUN hosts upstream of a changed rule and keeps the draft when cancelled', async () => {
    const user = userEvent.setup();
    const client = mount(createMockApiClient({
      getFleetStatus: async () => ({
        items: [
          { node: { ...testNode, host_tun: true }, metrics: testMetrics },
          { node: { ...testNode, id: 'other', name: 'unrelated', host_tun: true }, metrics: testMetrics },
        ],
      }),
      getRouting: async () => ({
        ...testRouting,
        groups: [{ id: 'group_a', name: 'A', kind: 'fleet', members: [testNode.id], mode: 'select' }],
        tables: [
          { unit: 'client', lines: [], rest: 'other' },
          { unit: 'group_a', lines: [], rest: 'exit' },
          { unit: 'exit', lines: [{ target: 'reject', sets: ['rule_set_direct'] }], rest: 'direct' },
        ],
      }),
    }));
    await user.click(await screen.findByRole('button', { name: /^Direct/ }));
    await user.click(within(screen.getByRole('region', { name: 'Direct' })).getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText(testNode.name)).toBeVisible();
    expect(dialog.queryByText('unrelated')).not.toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(client.saveRules).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(await screen.findByRole('button', { name: 'Apply changes' }));
    expect(client.saveRules).toHaveBeenCalledTimes(1);
  });

  it('keeps the draft when the rules changed elsewhere, so saving again replaces them', async () => {
    const user = userEvent.setup();
    const client = mount(createMockApiClient({
      saveRules: vi.fn<ApiClient['saveRules']>()
        .mockRejectedValueOnce(new ApiRequestError('stale', { status: 412, code: 'precondition_failed' }))
        .mockImplementation(async input => ({
          ...testRules,
          sets: input.sets.map((set, index) => ({ ...set, id: set.id || `new_${index}` })),
          updated_at: '2026-08-26T09:00:00Z',
        })),
      getRules: vi.fn()
        .mockResolvedValueOnce(testRules)
        .mockResolvedValue({ ...testRules, updated_at: '2026-08-26T08:00:00Z' }),
    }));
    await user.click(await screen.findByRole('button', { name: /^Direct/ }));
    await user.click(within(screen.getByRole('region', { name: 'Direct' })).getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(client.saveRules).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(client.getRules).toHaveBeenCalledTimes(2));
    expect(screen.getByText('1 unsaved change')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(client.saveRules).toHaveBeenLastCalledWith(expect.objectContaining({ sets: [expect.objectContaining({ name: 'Streaming' })] }), '2026-08-26T08:00:00Z'));
  });

  it('finds the sets holding a domain, from their own lines and their lists, and marks the entry picked', async () => {
    const user = userEvent.setup();
    const client = mount();
    await screen.findByRole('button', { name: /^Streaming/ });
    await waitFor(() => expect(client.getRuleListEntries).toHaveBeenCalledWith('geosite:netflix', expect.any(AbortSignal)));
    await user.type(screen.getByRole('searchbox', { name: 'Enter a domain, IP or keyword to find the rule sets that hold it' }), 'www.nflxvideo.net');
    expect(await screen.findByText('Streaming · 1 match')).toBeVisible();
    await user.click(screen.getByRole('option', { name: /^nflxvideo\.net/ }));
    const pane = screen.getByRole('region', { name: 'Streaming' });
    await waitFor(() => expect(within(pane).getByText('nflxvideo.net').closest('li')).toHaveAttribute('aria-current', 'true'));
  });
});

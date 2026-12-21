import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor, within } from '@testing-library/react';

import '@/i18n';
import type { ApiClient } from '@/api/api-client';

import { TestRouter } from '@/tests/test-router';
import { ApiRequestError } from '@/api/api-client';
import { RulesPage } from '@/pages/rules-page/rules-page';
import { ApiClientProvider } from '@/api/api-client-context';
import { createMockApiClient, testRules } from '@/tests/api/mock-api-client';

function mount(client = createMockApiClient()) {
  render(<TestRouter initialEntries={['/rules']}><ApiClientProvider client={client}><RulesPage /></ApiClientProvider></TestRouter>);
  return client;
}

describe('rules page', () => {
  it('adds library sets and typed entries, then saves every set at once at the version it was read', async () => {
    const user = userEvent.setup();
    const client = mount();
    await screen.findByRole('button', { name: /^Streaming/ });
    await user.click(screen.getByRole('button', { name: 'New' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Add from the library' }));
    const library = await screen.findByRole('dialog', { name: 'Add from the library' });
    await user.click(within(library).getByRole('checkbox', { name: 'Telegram' }));
    await user.click(within(library).getByRole('checkbox', { name: 'GitHub' }));
    await user.click(within(library).getByRole('button', { name: 'Add 2' }));
    // The last set added opens; entries typed into it join its own lines.
    const pane = await screen.findByRole('region', { name: 'GitHub' });
    await user.click(within(pane).getByRole('button', { name: 'Add entries' }));
    await user.type(await screen.findByRole('textbox', { name: 'Add entries' }), 'gist.example.com');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByText('2 changes')).toBeVisible();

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
    expect(screen.getByText('1 change')).toBeVisible();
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

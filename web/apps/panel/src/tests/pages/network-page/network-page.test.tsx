import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import '@/i18n';
import type { NetworkPlaces, NetworkTrace, SubscriptionTokenList } from '@/api/api-client';

import { ThemeProvider } from '@/theme';
import { deferred } from '@/tests/deferred';
import { TestRouter } from '@/tests/test-router';
import { ApiClientProvider } from '@/api/api-client-context';
import { NetworkPage } from '@/pages/network-page/network-page';
import { createMockApiClient, testNode } from '@/tests/api/mock-api-client';

const key = {
  active: true, body_response_count: 0, bytes_served: 0, created_at: '2026-12-01T00:00:00Z',
  enabled: true, id: 'k', label: 'Phone', successful_request_count: 0,
};

describe('network page', () => {
  it('shows the map once its places and keys are read, and Escape closes its panel wherever the keyboard is', async () => {
    const user = userEvent.setup();
    const places = deferred<NetworkPlaces>();
    const tokens = deferred<SubscriptionTokenList>();
    const client = createMockApiClient({
      getNetworkPlaces: () => places.promise, listSubscriptionTokens: () => tokens.promise,
    });
    render(
      <TestRouter initialEntries={['/network']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    await screen.findByRole('toolbar', { name: 'View tools' });
    expect(screen.queryByRole('group', { name: 'Users and nodes on the map' })).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();

    const place = { city: { en: 'Tokyo' }, latitude: 35.7, longitude: 139.7 };
    places.resolve({ geo: {}, nodes: [{ address: '203.0.113.1', node_id: testNode.id, place }], users: [] });
    await screen.findAllByText('Downloading the geolocation databases');
    expect(screen.queryByRole('group', { name: 'Users and nodes on the map' })).not.toBeInTheDocument();

    tokens.resolve({ items: [] });
    const mark = await screen.findByRole('button', { name: new RegExp(`^${testNode.name}, Tokyo`) });
    await user.click(mark);
    expect(mark).toHaveAttribute('aria-pressed', 'true');

    // A link opened with the mouse leaves the keyboard on the page, outside the network window.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(mark).toHaveAttribute('aria-pressed', 'false'));
  });

  it('lists what shares a mark, opens the panel of what is picked there, and Escape closes it', async () => {
    const user = userEvent.setup();
    const place = { city: { en: 'Tokyo' }, latitude: 35.7, longitude: 139.7 };
    const client = createMockApiClient({
      getNetworkPlaces: async () => ({
        geo: {}, nodes: [{ address: '203.0.113.1', node_id: testNode.id, place }], users: [{ address: '203.0.113.2', key_id: 'k', place }],
      }),
      listSubscriptionTokens: async () => ({ items: [key] }),
    });
    render(
      <TestRouter initialEntries={['/network']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    const mark = await screen.findByRole('button', { name: /^Tokyo, 2 items/ });
    await user.click(mark);
    expect(mark).toHaveAttribute('aria-expanded', 'true');
    await user.click(within(screen.getByRole('group', { name: 'Tokyo' })).getByRole('button', { name: /^Phone/ }));
    expect(screen.getByRole('complementary')).toHaveTextContent('Phone');
    expect(screen.queryByRole('group', { name: 'Tokyo' })).not.toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument());
  });

  it('shows a trace that was under way when a panel closed, but not over a list opened since', async () => {
    const user = userEvent.setup();
    const place = { city: { en: 'Tokyo' }, latitude: 35.7, longitude: 139.7 };
    const answers = new Map(['example.com', 'example.net', 'example.org'].map(target => [target, deferred<NetworkTrace>()]));
    const client = createMockApiClient({
      getNetworkPlaces: async () => ({
        geo: {}, nodes: [{ address: '203.0.113.1', node_id: testNode.id, place }], users: [{ address: '203.0.113.2', key_id: 'k', place }],
      }),
      listSubscriptionTokens: async () => ({ items: [key] }),
      traceNetwork: target => answers.get(target)!.promise,
    });
    render(
      <TestRouter initialEntries={['/network']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    const mark = await screen.findByRole('button', { name: /^Tokyo, 2 items/ });
    const search = screen.getByRole<HTMLInputElement>('searchbox');
    const ask = (text: string) => user.type(search, `${text}{Enter}`, { initialSelectionEnd: search.value.length, initialSelectionStart: 0 });
    const answer = (target: string) => act(async () => {
      answers.get(target)!.resolve({ matches: [], steps: [{ target: testNode.id, unit: 'client' }], target });
    });
    await ask('Phone');
    // Over a user's panel, then over an earlier trace's.
    for (const target of ['example.com', 'example.net']) {
      expect(screen.getByRole('complementary')).toBeInTheDocument();
      await ask(target);
      fireEvent.keyDown(document.body, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument());
      await answer(target);
      expect(screen.getByRole('complementary')).toHaveTextContent(target);
    }
    await ask('example.org');
    await user.click(mark);
    await answer('example.org');
    expect(screen.getByRole('group', { name: 'Tokyo' })).toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('filters unconnected nodes and brings a selection onto the sheet', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({
      getRouting: async () => ({
        groups: [], tables: [{ lines: [], rest: 'direct', unit: 'client' }],
        updated_at: '2026-12-01T00:00:00Z',
      }),
    });
    render(
      <TestRouter initialEntries={['/network#network-topology']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    await user.click(await screen.findByRole('button', { name: /^Not connected/ }));
    const tray = within(await screen.findByRole('dialog', { name: 'Not connected' }));
    const search = tray.getByRole('searchbox');
    await user.type(search, 'no-such-node');
    expect(tray.getByText('No matching nodes')).toBeVisible();
    await user.clear(search);
    await user.type(search, testNode.name);
    await user.click(tray.getByText(testNode.name));
    expect(await screen.findByRole('complementary')).toHaveTextContent(testNode.name);
    expect(screen.queryByRole('dialog', { name: 'Not connected' })).not.toBeInTheDocument();
  });

  it('folds group members independently of opening the routing panel', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({
      getRouting: async () => ({
        groups: [{ id: 'group_far', kind: 'fleet', members: [testNode.id], mode: 'urltest', name: 'Far' }],
        tables: [{ lines: [], rest: 'group_far', unit: 'client' }],
        updated_at: '2026-12-01T00:00:00Z',
      }),
    });
    render(
      <TestRouter initialEntries={['/network#network-topology']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    const fold = await screen.findByRole('button', { name: 'Collapse Far members' });
    expect(screen.getByText(testNode.name)).toBeVisible();
    await user.click(fold);
    expect(screen.queryByText(testNode.name)).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(screen.getByText(testNode.name)).toBeVisible();
    await user.click(screen.getByRole('button', { name: /^Far,/ }));
    expect(await screen.findByRole('complementary')).toBeVisible();
  });

  function renderSharedDestination(entry = '/network#network-topology') {
    const client = createMockApiClient({
      getRouting: async () => ({
        groups: [], tables: [{ lines: [{ sets: ['ads'], target: testNode.id }], rest: testNode.id, unit: 'client' }],
        updated_at: '2026-12-01T00:00:00Z',
      }),
      getRules: async () => ({
        lists: [], sets: [{ icon: 'layers', id: 'ads', lines: [], name: 'Ads' }], updated_at: '2026-12-01T00:00:00Z',
      }),
    });
    render(
      <TestRouter initialEntries={[entry]}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
  }

  it('opens a rule set directly from Rules and clears its path on Escape', async () => {
    renderSharedDestination('/network?set=ads#network-topology');
    expect(await screen.findByRole('complementary', { name: 'Ads' })).toHaveTextContent(testNode.name);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('changes just the default destination from the client panel when a rule shares it', async () => {
    const user = userEvent.setup();
    renderSharedDestination();
    await user.click(await screen.findByRole('button', { name: /^Client, \d+ user/ }));
    const panel = within(await screen.findByRole('complementary', { name: 'Client' }));
    await user.click(panel.getByRole('button', { name: `Where other traffic goes: ${testNode.name}` }));
    await user.type(panel.getByRole('searchbox'), 'reject{ArrowDown}{Enter}');
    expect(panel.getByRole('button', { name: 'Where other traffic goes: Reject' })).toBeVisible();
    expect(panel.getByRole('button', { name: `Goes to: ${testNode.name}` })).toBeVisible();
  });

  it('keeps the panel of a line as it is sent elsewhere, and closes it once that is undone', async () => {
    const user = userEvent.setup();
    renderSharedDestination();
    await user.click(await screen.findByRole('button', { name: /Ads/ }));
    const panel = await screen.findByRole('complementary', { name: `Client → ${testNode.name}` });
    await user.click(within(panel).getByRole('button', { name: `Goes to: ${testNode.name}` }));
    const search = within(panel).getByRole('searchbox');
    expect(search).toHaveFocus();
    await user.type(search, 'reject');
    expect(within(panel).queryByRole('button', { name: /^Direct/ })).not.toBeInTheDocument();
    await user.keyboard('{Escape}{Escape}');
    expect(within(panel).getByRole('button', { name: `Goes to: ${testNode.name}` })).toHaveFocus();
    await user.keyboard('{Enter}');
    await user.click(within(panel).getByRole('button', { name: /^Reject/ }));
    expect(await screen.findByRole('complementary', { name: 'Client → Reject' })).toHaveTextContent('Ads');

    fireEvent.keyDown(document.body, { ctrlKey: true, key: 'z' });
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Ads/ })).toBeInTheDocument();
  });

  it('opens the map without a part that could not be read, and reads that part again', async () => {
    vi.useFakeTimers();
    const place = { city: { en: 'Tokyo' }, latitude: 35.7, longitude: 139.7 };
    const listSubscriptionTokens = vi.fn<() => Promise<SubscriptionTokenList>>()
      .mockRejectedValueOnce(new Error('away'))
      .mockResolvedValue({ items: [key] });
    const client = createMockApiClient({
      getNetworkPlaces: async () => ({ geo: {}, nodes: [], users: [{ address: '203.0.113.1', key_id: 'k', place }] }),
      listSubscriptionTokens,
    });
    render(
      <TestRouter initialEntries={['/network']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByRole('group', { name: 'Users and nodes on the map' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Phone, Tokyo/ })).not.toBeInTheDocument();

    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByRole('button', { name: /^Phone, Tokyo/ })).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(25_000));
    expect(listSubscriptionTokens).toHaveBeenCalledTimes(2);
  });
});

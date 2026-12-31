import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import '@/i18n';
import type { NetworkPlaces, NetworkTrace, SubscriptionTokenList } from '@/api/api-client';

import { ThemeProvider } from '@/theme';
import { deferred } from '@/tests/deferred';
import { TestRouter } from '@/tests/test-router';
import { ApiRequestError } from '@/api/api-client';
import { ApiClientProvider } from '@/api/api-client-context';
import { NetworkPage } from '@/pages/network-page/network-page';
import { createMockApiClient, testMetrics, testNetwork, testNode } from '@/tests/api/mock-api-client';

const key = {
  active: true, body_response_count: 0, bytes_served: 0, created_at: '2026-12-01T00:00:00Z',
  enabled: true, id: 'k', label: 'Phone', successful_request_count: 0,
};

const remoteExit = {
  id: 'sn_exit', display_name: 'Remote exit', origin_name: 'Exit', protocol: 'vless',
  origin: { kind: 'source', source_id: 'sub_1' }, updated_at: '2026-12-01T00:00:00Z',
} as const;

const inbound = {
  ...remoteExit, display_name: `${testNode.name} · East`, origin_name: 'East',
  origin: { kind: 'inbound' as const, node_id: testNode.id, node_name: testNode.name, inbound_tag: 'East' },
};

const withoutFleet = {
  getFleetStatus: async () => ({ items: [] }),
  getNetwork: async () => ({ ...testNetwork, eligible_nodes: [], client_entries: [] }),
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

    const place = { asn: 13335, city: { en: 'Tokyo' }, latitude: 35.7, longitude: 139.7, organization: 'Cloudflare' };
    places.resolve({ geo: { pending: true }, nodes: [{ address: '203.0.113.1', node_id: testNode.id, place }], users: [] });
    await screen.findAllByText('Locating IPs via IP.SB');
    expect(screen.queryByRole('group', { name: 'Users and nodes on the map' })).not.toBeInTheDocument();

    tokens.resolve({ items: [] });
    const mark = await screen.findByRole('button', { name: new RegExp(`^${testNode.name}, Tokyo`) });
    vi.useFakeTimers();
    fireEvent.pointerMove(mark, { pointerType: 'mouse' });
    await act(() => vi.advanceTimersByTimeAsync(200));
    vi.useRealTimers();
    expect(screen.queryByRole('group', { name: 'Tokyo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    await user.click(mark);
    expect(mark).toHaveAttribute('aria-pressed', 'true');
    const asn = within(screen.getByRole('complementary')).getByRole('link', { name: 'AS13335' });
    expect(asn).toHaveAttribute('href', 'https://peer.as/AS13335');
    expect(asn).toHaveAttribute('target', '_blank');
    expect(within(screen.getByRole('complementary')).getByRole('link', { name: /Tokyo/ })).toHaveAttribute('href', 'https://ip.sb/geoip/203.0.113.1');

    // A link opened with the mouse leaves the keyboard on the page, outside the network window.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(mark).toHaveAttribute('aria-pressed', 'false'));
  });

  it('starts reading probes only when the saved network has a link', async () => {
    const client = createMockApiClient();
    client.getNetwork.mockResolvedValueOnce(testNetwork).mockResolvedValue({
      ...testNetwork, links: [{ from: testNode.id, to: remoteExit.id }],
    });
    vi.useFakeTimers();
    try {
      render(
        <TestRouter initialEntries={['/network']}>
          <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
        </TestRouter>,
      );
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(client.getNetworkProbes).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(client.getNetworkProbes).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists what shares a mark, opens the panel of what is picked there, and Escape closes it', async () => {
    const user = userEvent.setup();
    const place = { city: { en: 'Tokyo' }, latitude: 35.7, longitude: 139.7 };
    const client = createMockApiClient({
      getNetworkPlaces: async () => ({
        geo: {}, nodes: [{ address: '203.0.113.1', node_id: testNode.id, place }], users: [{ address: '2001:db8::2', key_id: 'k', place }],
      }),
      listSubscriptionTokens: async () => ({ items: [key] }),
    });
    render(
      <TestRouter initialEntries={['/network']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    const mark = await screen.findByRole('button', { name: /^Tokyo, 2 items/ });
    await user.hover(mark);
    await screen.findByRole('group', { name: 'Tokyo' });
    await user.click(mark);
    expect(mark).toHaveAttribute('aria-expanded', 'true');
    await user.click(within(screen.getByRole('group', { name: 'Tokyo' })).getByRole('button', { name: /^Phone/ }));
    const phone = screen.getByRole('complementary', { name: 'Phone' });
    expect(phone).toHaveTextContent('2001:db8::2');
    expect(within(phone).getByRole('link', { name: 'Tokyo' })).toHaveAttribute('href', 'https://ip.sb/geoip/2001:db8::2');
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

  it('shows why a stopped core is pending only when the library sync details open', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({
      getNetwork: async () => ({ ...testNetwork, pending: { [testNode.id]: 'stopped' }, restart_required: [testNode.id] }),
    });
    render(
      <TestRouter initialEntries={['/network#network-topology']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    const library = within(await screen.findByRole('region', { name: 'Node library' }));
    const reason = 'Stopped. Changes apply on startup.';
    expect(screen.queryByText(reason)).not.toBeInTheDocument();
    await user.click(library.getByRole('button', { name: 'Sync details' }));
    const details = within(await screen.findByRole('dialog', { name: 'Sync details' }));
    expect(details.getByText(testNode.name)).toBeVisible();
    expect(details.getByText(reason)).toBeVisible();
    expect(details.queryByRole('button', { name: new RegExp(testNode.name) })).not.toBeInTheDocument();
  });

  it('keeps the map, full legend and route tracing available without nodes', async () => {
    const user = userEvent.setup();
    const target = 'example.org';
    const client = createMockApiClient({
      ...withoutFleet,
      traceNetwork: async () => ({ target, matches: [], steps: [{ unit: 'client', target: 'direct' }] }),
    });
    render(
      <TestRouter initialEntries={['/network']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    expect(await screen.findByText('No nodes yet')).toBeVisible();
    for (const label of ['Users', 'Healthy', 'Attention', 'Failed', 'Offline', 'Imported']) {
      expect(screen.getByText(label)).toBeVisible();
    }
    expect(screen.getByRole('group', { name: 'Users and nodes on the map' })).toBeVisible();
    expect(screen.getByRole('toolbar', { name: 'View tools' })).toBeVisible();
    await user.type(screen.getByRole('searchbox'), `${target}{Enter}`);
    expect(await screen.findByRole('complementary', { name: target })).toHaveTextContent('Direct');
  });

  it('keeps the map available and explains missing inbounds in the library', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({
      getNetwork: async () => ({ ...testNetwork, eligible_nodes: [] }),
    });
    render(
      <TestRouter initialEntries={['/network#network-topology']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    expect(await screen.findByText(/Apply a configuration on a node/)).toBeVisible();
    expect(screen.queryByText(testNode.name)).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Map' }));
    expect(await screen.findByText('Nodes need configuration')).toBeVisible();
    expect(screen.getByRole('group', { name: 'Users and nodes on the map' })).toBeVisible();
  });

  it('places one manual inbound independently of the relay and keeps one location for the host', async () => {
    const user = userEvent.setup();
    const version = '2026-12-01T00:00:00Z';
    const items = ['East', 'West'].map(name => ({
      id: `sn_${name}`, display_name: name, origin_name: name, protocol: 'vless', updated_at: version,
      origin: { kind: 'inbound' as const, node_id: testNode.id, node_name: testNode.name, inbound_tag: name },
    }));
    const client = createMockApiClient({
      getRouting: async () => ({ groups: [], tables: [], nodes: [testNode.id], updated_at: version }),
      listSubscriptionNodes: async () => ({ items, node_publications: [], diagnostics: [] }),
      getNetworkPlaces: async () => ({
        geo: {}, nodes: [{ node_id: testNode.id, place: { city: { en: 'Tokyo' }, latitude: 35, longitude: 139 } }], users: [],
      }),
    });
    render(
      <TestRouter initialEntries={['/network#network-topology']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    const library = within(await screen.findByRole('region', { name: 'Node library' }));
    expect(library.getByRole('button', { name: `Locate ${testNode.name}` })).toBeVisible();
    expect(library.queryByRole('button', { name: `Add ${testNode.name} to canvas` })).not.toBeInTheDocument();
    const search = library.getByRole('searchbox');
    const available = within(library.getByRole('heading', { name: 'Available' }).closest('section')!);
    await user.click(await available.findByRole('button', { name: `Collapse ${testNode.name} inbounds` }));
    expect(library.queryByRole('button', { name: 'Add East to canvas' })).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    await user.type(search, 'east');
    expect(library.getByText(testNode.name)).toBeVisible();
    expect(library.queryByRole('button', { name: 'Add West to canvas' })).not.toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(library.getByRole('button', { name: 'Add East to canvas' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(library.getByRole('button', { name: 'Locate East' })).toBeVisible();
    const details = within(screen.getByRole('complementary', { name: 'East' }));
    expect(details.getByText('Standalone node')).toBeVisible();
    expect(details.getByText('Not configured')).toBeVisible();
    await user.clear(search);
    await user.click(library.getByRole('button', { name: `Expand ${testNode.name} inbounds` }));
    expect(library.getByRole('button', { name: 'Add West to canvas' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.queryByRole('button', { name: 'Apply changes' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Redo' }));
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    await waitFor(() => expect(client.saveRouting).toHaveBeenCalledWith({
      nodes: [testNode.id, 'sn_East'], groups: [], tables: [],
    }, version));
    await user.click(library.getByRole('button', { name: 'Locate East' }));
    const entry = await screen.findByRole('complementary', { name: 'East' });
    expect(within(entry).getByRole('link')).toHaveAttribute('href', `/nodes/${testNode.id}/configuration?inbound=East`);
    await user.click(screen.getByRole('tab', { name: 'Map' }));
    const panel = await screen.findByRole('complementary', { name: testNode.name });
    expect(panel).toHaveTextContent('East');
    expect(panel).toHaveTextContent('West');
    expect(screen.queryByRole('button', { name: /^East, Tokyo/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Topology' }));
    await user.click(screen.getByRole('button', { name: 'Remove East from canvas' }));
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    await waitFor(() => expect(client.saveRouting).toHaveBeenLastCalledWith({
      nodes: [testNode.id], groups: [], tables: [],
    }, expect.any(String)));
  });

  it('routes a rule set from a manually placed client to an imported exit without a managed node', async () => {
    const user = userEvent.setup();
    const version = '2026-12-01T00:00:00Z';
    const place = { city: { en: 'Tokyo' }, latitude: 35.7, longitude: 139.7 };
    const target = 'video.example';
    const matches = [{ set_id: 'rule_set_streaming', line: { kind: 'domain_suffix' as const, value: target } }];
    const traceNetwork = vi.fn<() => Promise<NetworkTrace>>()
      .mockResolvedValueOnce({ target, matches, steps: [{ unit: 'client', target: 'direct' }] })
      .mockResolvedValue({ target, matches, steps: [{ unit: 'client', set_id: 'rule_set_streaming', target: remoteExit.id }] });
    const client = createMockApiClient({
      ...withoutFleet,
      traceNetwork,
      getRouting: async () => ({
        groups: [], tables: [{ lines: [], rest: 'direct', unit: 'client' }], updated_at: version,
      }),
      listSubscriptionNodes: async () => ({ items: [remoteExit], node_publications: [], diagnostics: [] }),
    });
    client.getNetworkPlaces.mockImplementation(async (_signal, exits) => ({
      geo: {}, nodes: (exits ?? []).map(node_id => ({ address: '203.0.113.1', node_id, place })), users: [],
    }));
    render(
      <TestRouter initialEntries={['/network#network-topology']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    const library = within(await screen.findByRole('region', { name: 'Node library' }));
    await user.click(library.getByRole('button', { name: 'Add Client to canvas' }));
    await user.click(await library.findByRole('button', { name: 'Add Remote exit to canvas' }));
    const canvas = within(screen.getByRole('group', { name: 'Nodes in the network' }));
    expect(canvas.queryByRole('button', { name: 'Connect from Remote exit' })).not.toBeInTheDocument();
    await user.click(canvas.getByRole('button', { name: 'Connect from Client' }));
    fireEvent.click(canvas.getByRole('button', { name: /^Remote exit/ }));
    const rule = await screen.findByRole('menuitem', { name: /^Streaming/ });
    await user.click(rule);
    expect(screen.getByRole('button', { name: 'Apply changes' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Discard' })).not.toBeInTheDocument();
    client.getNetworkPlaces.mockResolvedValueOnce({ geo: { last_error: 'timeout' }, nodes: [], users: [] });
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('tab', { name: 'Map' }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByText('IP.SB lookup failed')).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    vi.useRealTimers();
    expect(screen.queryByRole('button', { name: 'Traffic paths' })).not.toBeInTheDocument();
    expect(screen.getByText('Draft preview')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Streaming.*Remote exit/ })).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /^Remote exit, Tokyo/ })).toBeVisible();
    await user.type(screen.getByRole('searchbox'), `${target}{Enter}`);
    expect(await screen.findByRole('complementary', { name: target })).toHaveTextContent('Remote exit');
    await user.click(screen.getByRole('tab', { name: 'Topology' }));
    expect(client.saveRouting).not.toHaveBeenCalled();
    const pending = deferred<void>();
    client.saveRouting.mockImplementationOnce(async (input) => {
      await pending.promise;
      return { ...input, updated_at: '2026-12-01T00:01:00Z' };
    });
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    expect(await screen.findByRole('button', { name: 'Saving' })).toBeDisabled();
    expect(client.saveRouting).toHaveBeenCalledWith({
      groups: [],
      nodes: ['sn_exit'],
      tables: [{ unit: 'client', lines: [{ sets: ['rule_set_streaming'], target: 'sn_exit' }], rest: 'direct' }],
    }, version);
    pending.resolve();
    await waitFor(() => expect(traceNetwork).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: 'Apply changes' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Map' }));
    expect(screen.queryByText('Draft preview')).not.toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: target })).toHaveTextContent('Remote exit');
  });

  it('keeps a loose terminal across views and binds it to a source only after choosing traffic', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({
      ...withoutFleet,
      getRouting: async () => ({ groups: [], tables: [], updated_at: '2026-12-01T00:00:00Z' }),
    });
    render(
      <TestRouter initialEntries={['/network#network-topology']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    const add = await screen.findByRole('button', { name: 'Add Client to canvas' });
    expect(screen.queryByText('No nodes yet')).not.toBeInTheDocument();
    await user.click(add);
    await user.click(screen.getByRole('button', { name: 'Add Reject to canvas' }));
    await user.click(screen.getByRole('tab', { name: 'Map' }));
    await user.click(screen.getByRole('tab', { name: 'Topology' }));
    const canvas = within(await screen.findByRole('group', { name: 'Nodes in the network' }));
    fireEvent.click(canvas.getByRole('button', { name: 'Reject' }));
    await user.keyboard('{Escape}');
    expect(canvas.getByRole('button', { name: 'Remove Reject from canvas' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Apply changes' })).not.toBeInTheDocument();
    await user.click(canvas.getByRole('button', { name: 'Connect from Client' }));
    fireEvent.click(canvas.getByRole('button', { name: 'Reject' }));
    await user.click(await screen.findByRole('menuitem', { name: /^All traffic/ }));
    expect(canvas.queryByRole('button', { name: 'Remove Reject from canvas' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply changes' })).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Map' }));
    expect(screen.getByText('Draft preview')).toBeVisible();
    expect(client.saveRouting).not.toHaveBeenCalled();
  });

  it('warns before a retry would overwrite a TUN route added by another editor', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({
      getFleetStatus: async () => ({ items: [{ node: { ...testNode, host_tun: true }, metrics: testMetrics }] }),
    });
    client.getRouting
      .mockResolvedValueOnce({ groups: [], tables: [], updated_at: '2026-12-01T00:00:00Z' })
      .mockResolvedValue({
        groups: [], tables: [{ unit: testNode.id, lines: [], rest: 'reject' }], updated_at: '2026-12-01T00:01:00Z',
      });
    client.saveRouting.mockRejectedValue(new ApiRequestError('stale', { status: 412, code: 'precondition_failed' }));
    render(
      <TestRouter initialEntries={['/network#network-topology']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    await user.click(await screen.findByRole('button', { name: 'Add Client to canvas' }));
    await user.click(screen.getByRole('button', { name: 'Add Reject to canvas' }));
    const canvas = within(screen.getByRole('group', { name: 'Nodes in the network' }));
    await user.click(canvas.getByRole('button', { name: 'Connect from Client' }));
    fireEvent.click(canvas.getByRole('button', { name: 'Reject' }));
    await user.click(await screen.findByRole('menuitem', { name: /^All traffic/ }));
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    await waitFor(() => expect(client.getRouting).toHaveBeenCalledTimes(2));
    await user.click(await screen.findByRole('button', { name: 'Apply changes' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(testNode.name);
    expect(client.saveRouting).toHaveBeenCalledOnce();
  });

  it('selects same-name cards separately and removes a selection in one reversible layout change', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({
      getRouting: async () => ({ groups: [], tables: [], updated_at: '2026-12-01T00:00:00Z' }),
    });
    render(
      <TestRouter initialEntries={['/network#network-topology']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    const library = within(await screen.findByRole('region', { name: 'Node library' }));
    const add = library.getByRole('button', { name: 'Add Reject to canvas' });
    const undo = screen.getByRole('button', { name: 'Undo' });
    expect(undo).toBeDisabled();
    await user.click(add);
    expect(undo).toBeEnabled();
    await user.click(add);
    await user.click(library.getByRole('button', { name: 'Add Client to canvas' }));
    const canvas = within(screen.getByRole('group', { name: 'Nodes in the network' }));
    fireEvent.click(canvas.getByRole('button', { name: /^Client,/ }));
    expect(screen.getByRole('complementary', { name: 'Client' })).toBeVisible();
    fireEvent.keyDown(document.body, { ctrlKey: true, key: 'z' });
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { ctrlKey: true, shiftKey: true, key: 'z' });
    const rejects = () => canvas.queryAllByRole('button', { name: 'Reject' });
    fireEvent.click(rejects()[0]!, { ctrlKey: true });
    expect(rejects()[0]).toHaveAttribute('aria-pressed', 'true');
    expect(rejects()[1]).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(rejects()[1]!, { shiftKey: true });
    expect(rejects()[1]).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(library.getByRole('searchbox'), { key: 'Backspace' });
    expect(rejects()).toHaveLength(2);
    fireEvent.keyDown(document.body, { key: 'Delete' });
    expect(rejects()).toHaveLength(0);
    expect(canvas.getByRole('button', { name: /^Client,/ })).toBeVisible();
    fireEvent.keyDown(document.body, { key: 'z', metaKey: true });
    expect(rejects()).toHaveLength(2);
    fireEvent.keyDown(document.body, { key: 'a', ctrlKey: true });
    expect(canvas.getByRole('button', { name: /^Client,/ })).toHaveAttribute('aria-pressed', 'true');
    const tools = within(screen.getByRole('toolbar', { name: 'Canvas actions' }));
    const more = tools.getByRole('button', { name: 'More' });
    await user.click(more);
    expect(await screen.findByRole('menuitem', { name: 'Remove selection' })).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(more).toHaveFocus());
    expect(tools.getByRole('button', { name: 'Clear selection' })).toBeVisible();
    // Escape on the canvas clears the selection. The menu trigger can still have its own tooltip.
    act(() => canvas.getByRole('button', { name: /^Client,/ }).focus());
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Clean up canvas' }));
    expect(rejects()).toHaveLength(0);
    expect(canvas.queryByRole('button', { name: /^Client,/ })).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(rejects()).toHaveLength(2);
    expect(client.saveRouting).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Apply changes' })).not.toBeInTheDocument();
  });

  it('keeps unavailable entries read-only and confirms broken route cleanup before applying it', async () => {
    const user = userEvent.setup();
    const version = '2026-12-01T00:00:00Z';
    const lines = [{ target: 'reject', sets: ['rule_set_direct'] }];
    const client = createMockApiClient({
      getNetwork: async () => ({ ...testNetwork, eligible_nodes: [] }),
      getRouting: async () => ({
        groups: [], tables: [{ unit: 'client', lines, rest: 'reject' }], updated_at: version,
        unresolved: {
          groups: [], missing_sets: [], missing_nodes: ['sn_gone'], unavailable: [testNode.id],
          tables: [
            { unit: 'client', lines, rest: 'sn_gone' },
            { unit: testNode.id, lines: [], rest: 'reject' },
          ],
        },
      }),
    });
    render(
      <TestRouter initialEntries={['/network#network-topology']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    const canvas = within(await screen.findByRole('group', { name: 'Nodes in the network' }));
    const pending = await canvas.findByRole('button', { name: `${testNode.name}, Inbound temporarily unavailable` });
    const library = within(screen.getByRole('region', { name: 'Node library' }));
    expect(library.getByRole('button', { name: 'Locate sn_gone' })).toBeVisible();
    expect(library.queryByRole('button', { name: 'Add sn_gone to canvas' })).not.toBeInTheDocument();
    await user.click(library.getByRole('button', { name: `Locate ${testNode.name}` }));
    const details = await screen.findByRole('complementary', { name: testNode.name });
    expect(details).toHaveTextContent('Inbound temporarily unavailable');
    expect(within(details).queryByRole('button', { name: 'Add line' })).not.toBeInTheDocument();
    expect(within(details).queryByRole('button', { name: 'Add to a group' })).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Escape' });

    const missing = () => canvas.queryByRole('button', { name: 'sn_gone, Invalid node' });
    const clean = () => user.click(screen.getByRole('button', { name: 'Clean up canvas' }));
    await clean();
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(missing()).toBeVisible();
    await clean();
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Clean up' }));
    expect(missing()).not.toBeInTheDocument();
    expect(library.queryByText('sn_gone')).not.toBeInTheDocument();
    expect(library.getByRole('button', { name: `Locate ${testNode.name}` })).toBeVisible();
    expect(library.queryByRole('button', { name: `Add ${testNode.name} to canvas` })).not.toBeInTheDocument();
    expect(pending).toBeVisible();
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(missing()).toBeVisible();
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(missing()).not.toBeInTheDocument();
    expect(client.saveRouting).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    await waitFor(() => expect(client.saveRouting).toHaveBeenCalledWith({
      cleanup: ['sn_gone'], groups: [],
      tables: [{ unit: 'client', lines, rest: 'reject' }, { unit: testNode.id, lines: [], rest: 'reject' }],
    }, version));
  });

  it('lists matching hosts before imports and moves keyboard focus with an exit to On canvas', async () => {
    const user = userEvent.setup();
    const imported = {
      ...remoteExit, display_name: `A-${testNode.name}`, origin: { ...remoteExit.origin, source_name: 'Provider A' },
    };
    const other = {
      ...remoteExit, id: 'sn_other', origin: { ...remoteExit.origin, source_id: 'sub_2', source_name: 'Provider B' },
    };
    const client = createMockApiClient({
      listSubscriptionNodes: async () => ({ items: [imported, other], node_publications: [], diagnostics: [] }),
    });
    render(
      <TestRouter initialEntries={['/network#network-topology']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    const library = within(await screen.findByRole('region', { name: 'Node library' }));
    const section = (name: string) => within(library.getByRole('heading', { name }).closest('section')!);
    const addExit = `Add ${imported.display_name} to canvas`;
    await user.click(await library.findByText('Provider A'));
    expect(library.queryByRole('button', { name: addExit })).not.toBeInTheDocument();
    await user.click(library.getByText(other.display_name));
    expect(library.getByRole('button', { name: `Add ${other.display_name} to canvas` })).toBeVisible();
    await user.type(library.getByRole('searchbox'), testNode.name);
    const exit = section('Available').getByRole('button', { name: addExit });
    expect(library.getByText('Provider A')).toBeVisible();
    expect(library.queryByText('Provider B')).not.toBeInTheDocument();
    await user.keyboard('{ArrowDown}');
    const addHost = `Add ${testNode.name} to canvas`;
    expect(library.getByRole('button', { name: addHost })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(exit).toHaveFocus();
    await user.keyboard('{Enter}');
    const locate = `Locate ${imported.display_name}`;
    expect(section('On canvas').getByRole('button', { name: locate })).toHaveFocus();
    expect(section('Available').queryByRole('button', { name: addExit })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove from canvas' }));
    expect(library.queryByRole('button', { name: locate })).not.toBeInTheDocument();
    expect(section('Available').getByRole('button', { name: addExit })).toBeVisible();
    await user.clear(library.getByRole('searchbox'));
    expect(library.getByRole('button', { name: 'Expand Provider A nodes' })).toBeVisible();
  });

  it('folds a host without placing it and keeps the filter when reopening the library', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({
      listSubscriptionNodes: async () => ({ items: [inbound], node_publications: [], diagnostics: [] }),
    });
    render(
      <TestRouter initialEntries={['/network#network-topology']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    const library = within(await screen.findByRole('region', { name: 'Node library' }));
    await library.findByText('East');
    await user.click(library.getByText(testNode.name));
    expect(library.queryByText('East')).not.toBeInTheDocument();
    expect(library.getByRole('button', { name: `Add ${testNode.name} to canvas` })).toBeVisible();
    const search = library.getByRole('searchbox');
    await user.type(search, 'no-such-node');
    expect(library.getByText('No matching nodes')).toBeVisible();
    await user.clear(search);
    await user.type(search, testNode.name);
    await user.click(library.getByRole('button', { name: `Add ${testNode.name} to canvas` }));
    await user.click(library.getByRole('button', { name: 'Hide node library' }));
    await user.click(screen.getByRole('button', { name: 'Show node library' }));
    expect(library.getByRole('searchbox')).toHaveValue(testNode.name);
    await user.click(library.getByRole('button', { name: `Locate ${testNode.name}` }));
    expect(await screen.findByRole('complementary')).toHaveTextContent(testNode.name);
  });

  it('requires members before saving a new group and lets it mix built-ins with a node', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient();
    render(
      <TestRouter initialEntries={['/network#network-topology']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    await user.click(await screen.findByRole('button', { name: 'New group' }));
    const group = await screen.findByRole('complementary', { name: 'Group 1' });
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    expect(client.saveRouting).not.toHaveBeenCalled();
    for (const name of ['Direct', 'Reject', new RegExp(`^${testNode.name}`)]) {
      await user.click(within(group).getByRole('button', { name: 'Add member' }));
      await user.click(await screen.findByRole('menuitem', { name }));
    }
    // Start on the member name, away from the leading icon or the remove action.
    const row = within(group).getByRole('button', { name: 'Reorder Reject' });
    Object.defineProperty(row.parentElement!, 'offsetHeight', { value: 32 });
    fireEvent.pointerDown(within(row).getByText('Reject'), { clientY: 48, button: 0 });
    fireEvent.pointerMove(window, { clientY: 80 });
    fireEvent.pointerUp(window, { clientY: 80 });
    await user.click(within(group).getByRole('button', { name: 'Remove Direct from the group' }));
    expect(screen.getByRole('button', { name: 'Remove Direct from canvas' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    await waitFor(() => expect(client.saveRouting).toHaveBeenCalledWith(expect.objectContaining({
      groups: [expect.objectContaining({ kind: 'fleet', mode: 'select', members: [testNode.id, 'reject'] })],
    }), expect.any(String)));
  });

  it('folds group members independently of opening the routing panel', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({
      listSubscriptionNodes: async () => ({ items: [inbound], node_publications: [], diagnostics: [] }),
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
    const canvas = within(await screen.findByRole('group', { name: 'Nodes in the network' }));
    const fold = await canvas.findByRole('button', { name: 'Collapse Far members' });
    const library = within(screen.getByRole('region', { name: 'Node library' }));
    const search = library.getByRole('searchbox');
    await user.type(search, testNode.name);
    expect(library.getByRole('button', { name: 'Locate Far' })).toBeVisible();
    expect(library.getByText(/Fastest/)).toBeVisible();
    expect(library.queryByRole('button', { name: /Far members$/ })).not.toBeInTheDocument();
    await user.clear(search);
    expect(canvas.getByText(testNode.name)).toBeVisible();
    await user.click(fold);
    expect(canvas.queryByText(testNode.name)).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(canvas.getByText(testNode.name)).toBeVisible();
    fireEvent.click(canvas.getByRole('button', { name: /^Far,/ }));
    expect(await screen.findByRole('complementary')).toBeVisible();
    // Only the host belongs to Far. Its entry can still be placed independently.
    expect(library.queryByRole('button', { name: `Add ${testNode.name} to canvas` })).not.toBeInTheDocument();
    await user.click(library.getByText('East'));
    await user.click(library.getByRole('button', { name: `Add ${inbound.display_name} to canvas` }));
    expect(library.getByRole('button', { name: `Locate ${inbound.display_name}` })).toBeVisible();
  });

  it('reads lists only for sets on competing lines of the same unit', async () => {
    const version = '2026-12-01T00:00:00Z';
    const names = ['Ads', 'Media', 'Games', 'Unused'];
    const client = createMockApiClient({
      getRules: async () => ({
        updated_at: version,
        lists: names.map(source => ({ source, entry_count: 2, fetched_at: version })),
        sets: names.map(id => ({ id, name: id, icon: 'layers', lines: [{ kind: 'list', value: id }] })),
      }),
      getRouting: async () => ({
        groups: [], updated_at: version,
        tables: [
          { unit: 'client', lines: [{ sets: ['Ads'], target: 'reject' }, { sets: ['Media'], target: testNode.id }], rest: 'direct' },
          { unit: testNode.id, lines: [{ sets: ['Media', 'Games'], target: 'reject' }], rest: 'direct' },
        ],
      }),
    });
    render(
      <TestRouter initialEntries={['/network?set=Media#network-topology']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    expect(await screen.findByText('On Client, 2 entries are also in Ads and go to Reject')).toBeVisible();
    expect(client.getRuleListEntries.mock.calls.map(([source]) => source).sort()).toEqual(['Ads', 'Media']);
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

  it('pans with the middle button over a rule without moving the cards or changing the selection', async () => {
    renderSharedDestination();
    const line = await screen.findByRole('button', { name: /Ads/ });
    const viewport = line.closest<HTMLElement>('.react-flow__viewport')!;
    const before = viewport.style.transform;
    // jsdom rejects Vitest's Window proxy in MouseEventInit. The drag uses the event's view for capture.
    const mouse = (type: string, init: MouseEventInit) =>
      Object.defineProperty(new MouseEvent(type, { bubbles: true, ...init }), 'view', { value: window });
    fireEvent(line, mouse('mousedown', { button: 1, buttons: 4, clientX: 50, clientY: 60 }));
    fireEvent(window, mouse('mousemove', { buttons: 4, clientX: 100, clientY: 120 }));
    fireEvent(window, mouse('mouseup', { button: 1, clientX: 100, clientY: 120 }));
    expect(viewport.style.transform).not.toBe(before);
    expect(line).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();
  });

  it('keeps tool shortcuts out of search and highlights a path only after picking it', async () => {
    const user = userEvent.setup();
    renderSharedDestination();
    const client = await screen.findByRole('button', { name: /^Client, \d+ user/ });
    const line = screen.getByRole('button', { name: /Ads/ });
    const tools = within(screen.getByRole('toolbar', { name: 'Canvas actions' }));
    const pointer = tools.getByRole('button', { name: 'Select · V' });
    const hand = tools.getByRole('button', { name: 'Pan · H' });
    expect(pointer).toHaveAttribute('aria-pressed', 'true');
    await user.keyboard('h');
    const library = within(screen.getByRole('region', { name: 'Node library' }));
    await user.type(library.getByRole('searchbox'), 'v');
    expect(hand).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(document.body, { key: 'v' });
    expect(pointer).toHaveAttribute('aria-pressed', 'true');
    await user.hover(client);
    expect(line).not.toHaveAttribute('data-highlight');
    await user.hover(line);
    expect(line).not.toHaveAttribute('data-highlight');
    await user.click(line);
    expect(line).toHaveAttribute('data-highlight');
    await user.keyboard('{Escape}');
    expect(line).not.toHaveAttribute('data-highlight');
  });

  it('opens a rule set directly from Rules and clears its path on Escape', async () => {
    renderSharedDestination('/network?set=ads#network-topology');
    expect(await screen.findByRole('complementary', { name: 'Ads' })).toHaveTextContent(testNode.name);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('changes just the default destination from the client panel when a rule shares it', async () => {
    const user = userEvent.setup();
    renderSharedDestination();
    fireEvent.click(await screen.findByRole('button', { name: /^Client, \d+ user/ }));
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

    await user.click(screen.getByRole('tab', { name: 'Map' }));
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ads.*Reject/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Topology' }));
    fireEvent.keyDown(document.body, { ctrlKey: true, key: 'z' });
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Ads/ })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Map' }));
    expect(screen.queryByText('Draft preview')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ads.*Reject/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Topology' }));
    await user.click(await screen.findByRole('button', { name: /Ads/ }));
    expect(await screen.findByRole('complementary', { name: `Client → ${testNode.name}` })).toHaveTextContent('Ads');
  });

  it('polls for pending IP.SB locations until the missing marker arrives', async () => {
    vi.useFakeTimers();
    const node = { node_id: testNode.id, address: '203.0.113.1' };
    const place = { city: { en: 'Kwai Chung' }, latitude: 22.374, longitude: 114.1369 };
    const client = createMockApiClient();
    client.getNetworkPlaces
      .mockResolvedValueOnce({ geo: { pending: true }, nodes: [node], users: [] })
      .mockResolvedValue({ geo: {}, nodes: [{ ...node, place }], users: [] });
    render(
      <TestRouter initialEntries={['/network']}>
        <ThemeProvider><ApiClientProvider client={client}><NetworkPage /></ApiClientProvider></ThemeProvider>
      </TestRouter>,
    );
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByText('Locating IPs via IP.SB')).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(screen.getByRole('button', { name: /Kwai Chung/ })).toBeVisible();
    expect(screen.queryByText('Locating IPs via IP.SB')).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(client.getNetworkPlaces).toHaveBeenCalledTimes(2);
  });

  it('opens the map without a part that could not be read, and reads that part again', async () => {
    vi.useFakeTimers();
    const place = { city: { en: 'Tokyo' }, latitude: 35.7, longitude: 139.7 };
    const listSubscriptionTokens = vi.fn<() => Promise<SubscriptionTokenList>>()
      .mockRejectedValueOnce(new Error('away'))
      .mockResolvedValue({ items: [key] });
    const client = createMockApiClient({
      ...withoutFleet,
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

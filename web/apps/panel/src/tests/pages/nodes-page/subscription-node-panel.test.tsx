import userEvent from '@testing-library/user-event';
import { toast } from '@shared/components/ui/toast-manager';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import '@/i18n';
import type { SubscriptionNode, SubscriptionNodeList } from '@/api/api-client';

import { deferred } from '@/tests/deferred';
import { TestRouter } from '@/tests/test-router';
import { ApiRequestError } from '@/api/api-client';
import { NodesPage } from '@/pages/nodes-page/nodes-page';
import { ApiClientProvider } from '@/api/api-client-context';
import { createMockApiClient, testSubscriptionSources } from '@/tests/api/mock-api-client';

function inbound(id: string): SubscriptionNode {
  return {
    id, display_name: id, origin_name: `${id}-in`, protocol: 'vless', server: 'edge.example', port: 443, tls: true,
    origin: { kind: 'inbound', node_id: 'node_edge', node_name: 'edge', inbound_tag: `${id}-in` },
    updated_at: '2026-11-19T08:00:00.000000001Z',
  };
}
function sourced(id: string): SubscriptionNode {
  return {
    id, display_name: id, origin_name: id, protocol: 'trojan', server: 'provider.example', port: 443,
    origin: { kind: 'source', source_id: 'source_file', source_name: 'Provider' },
    updated_at: '2026-11-19T08:00:00.000000001Z',
  };
}
const pool = (items: SubscriptionNode[]): SubscriptionNodeList => ({ items, node_publications: [], diagnostics: [] });
const cards = () => within(screen.getByRole('list', { name: 'Imported nodes' })).getAllByRole('button').map(card => card.getAttribute('aria-label'));

function mount(overrides: Parameters<typeof createMockApiClient>[0] = {}) {
  const client = createMockApiClient(overrides);
  render(<TestRouter initialEntries={['/nodes#nodes-imported']}><ApiClientProvider client={client}><NodesPage /></ApiClientProvider></TestRouter>);
  return client;
}

/** Moves a card one place right with the keyboard sensor, among count visible cards. */
async function moveRight(name: string, count: number) {
  const user = userEvent.setup();
  const card = screen.getByRole('button', { name });
  card.focus();
  fireEvent.keyDown(card, { key: 'F2', code: 'F2' });
  await waitFor(() => expect(card).toHaveAttribute('data-dragging', 'true'));
  await user.keyboard('[ArrowRight]');
  await waitFor(() => expect(screen.getByText(`Position 2 of ${count}.`)).toBeInTheDocument());
  fireEvent.keyDown(card, { key: 'F2', code: 'F2' });
  await waitFor(() => expect(card).not.toHaveAttribute('data-dragging'));
}

beforeEach(() => {
  window.history.replaceState(null, '', '/nodes#nodes-imported');
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('[data-slot="pool-node-grid"] > li')) {
      const index = Array.from(this.parentElement!.children).indexOf(this);
      return DOMRect.fromRect({ x: (index % 2) * 330, y: Math.floor(index / 2) * 128, width: 320, height: 116 });
    }
    return originalRect.call(this);
  });
});
afterEach(() => vi.restoreAllMocks());

describe('subscription node pool', () => {
  it('shares the pool count and panel version across tabs and reads sources only on opening imported nodes', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({
      listSubscriptionNodes: vi.fn().mockResolvedValue(pool([inbound('tokyo'), sourced('hk-01')])),
    });
    render(<TestRouter initialEntries={['/nodes']}><ApiClientProvider client={client}><NodesPage /></ApiClientProvider></TestRouter>);
    const imported = await screen.findByRole('tab', { name: /Imported nodes\s*1/ });
    expect(client.listSubscriptionSources).not.toHaveBeenCalled();
    await user.click(imported);
    expect(client.listSubscriptionSources).toHaveBeenCalledOnce();
    expect(await screen.findByRole('button', { name: 'hk-01' })).toBeVisible();
    await user.click(screen.getByRole('tab', { name: /My nodes/ }));
    expect(client.listSubscriptionNodes).toHaveBeenCalledOnce();
    expect(client.getSystemUpdate).toHaveBeenCalledOnce();
  });

  it('shows the first imported node as soon as its source is saved alongside managed inbounds', async () => {
    const user = userEvent.setup();
    const managed = inbound('tokyo');
    const source = { ...testSubscriptionSources[0], name: 'Provider', node_count: 1 };
    mount({
      listSubscriptionNodes: vi.fn()
        .mockResolvedValueOnce(pool([managed]))
        .mockResolvedValue(pool([managed, sourced('hk-01')])),
      listSubscriptionSources: vi.fn().mockResolvedValueOnce({ items: [] }).mockResolvedValue({ items: [source] }),
      createSubscriptionSource: vi.fn().mockResolvedValue(source),
      previewSubscriptionSource: vi.fn().mockResolvedValue({
        format: 'share-links', items: [{ location: 'line 1', name: 'hk-01', protocol: 'trojan', kept: true }],
      }),
    });
    await screen.findByText('No sources yet');
    const rail = screen.getByRole('navigation', { name: 'Origin' });
    expect(rail).toHaveTextContent(/All nodes\s*0\s*Sources\s*0/);
    expect(screen.getByRole('combobox', { name: 'Protocol' })).toBeVisible();
    expect(screen.getByRole('searchbox', { name: 'Search nodes' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Add source' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add source' }));
    await user.click(dialog.getByLabelText('Source'));
    await user.paste('trojan://secret@provider.example:443#hk-01');
    const save = dialog.getByRole('button', { name: 'Save source' });
    await waitFor(() => expect(save).toBeEnabled(), { timeout: 2_000 });
    await user.click(save);
    expect(await screen.findByRole('button', { name: 'hk-01' })).toBeVisible();
    expect(await within(rail).findByText('Provider')).toBeVisible();
  });

  it('does not treat a failed read of the source list as a first import', async () => {
    mount({ listSubscriptionSources: vi.fn().mockRejectedValue(new Error('unreachable')) });
    expect(await screen.findByText('Could not load sources')).toBeVisible();
    expect(screen.getByRole('navigation', { name: 'Origin' })).toHaveTextContent(/Sources\s*—/);
    expect(screen.queryByText('No sources yet')).not.toBeInTheDocument();
  });

  it('shows the imported nodes in the pool\'s order and saves every pool ID after a drop among filtered cards', async () => {
    const items = [inbound('tokyo'), sourced('hk-01'), sourced('hk-02'), inbound('osaka'), sourced('us-01')];
    const byID = new Map(items.map(item => [item.id, item]));
    const client = mount({
      listSubscriptionNodes: vi.fn().mockResolvedValue(pool(items)),
      setSubscriptionNodeOrder: vi.fn(async (ids: string[]) => pool(ids.map(id => byID.get(id)!))),
    });
    await screen.findByRole('button', { name: 'hk-01' });
    // The fleet's own nodes are in the other tab.
    expect(cards()).toEqual(['hk-01', 'hk-02', 'us-01']);
    expect(within(screen.getByRole('button', { name: 'hk-01' })).getByText('provider.example:443')).toBeInTheDocument();
    await userEvent.setup().type(screen.getByRole('searchbox', { name: 'Search nodes' }), 'hk');
    await waitFor(() => expect(cards()).toEqual(['hk-01', 'hk-02']));
    await moveRight('hk-01', 2);
    // The other nodes keep their slots; the request carries the whole pool.
    expect(client.setSubscriptionNodeOrder).toHaveBeenCalledExactlyOnceWith(['tokyo', 'hk-02', 'hk-01', 'osaka', 'us-01']);
    await userEvent.setup().clear(screen.getByRole('searchbox', { name: 'Search nodes' }));
    await waitFor(() => expect(cards()).toEqual(['hk-02', 'hk-01', 'us-01']));
  });

  it('reads the pool again when it changed while the order saved', async () => {
    const notice = vi.spyOn(toast, 'add');
    const items = [sourced('tokyo'), sourced('osaka')];
    const client = mount({
      listSubscriptionNodes: vi.fn()
        .mockResolvedValueOnce(pool(items))
        .mockResolvedValue(pool([...items, sourced('new')])),
      setSubscriptionNodeOrder: vi.fn().mockRejectedValue(new ApiRequestError('changed', { status: 409, code: 'conflict' })),
    });
    await screen.findByRole('button', { name: 'tokyo' });
    await moveRight('tokyo', 2);
    await waitFor(() => expect(cards()).toEqual(['tokyo', 'osaka', 'new']));
    expect(client.listSubscriptionNodes).toHaveBeenCalledTimes(2);
    expect(notice).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning', title: expect.stringContaining('read again') }));
  });

  it('draws a large pool near its view, following the scroll, and still sorts it from the keyboard', async () => {
    const items = Array.from({ length: 400 }, (_, index) => sourced(`n${index}`));
    const byID = new Map(items.map(item => [item.id, item]));
    const client = mount({
      listSubscriptionNodes: vi.fn().mockResolvedValue(pool(items)),
      setSubscriptionNodeOrder: vi.fn(async (ids: string[]) => pool(ids.map(id => byID.get(id)!))),
    });
    await screen.findByRole('button', { name: 'n0' });
    expect(cards().length).toBeLessThan(40);
    await moveRight('n0', 400);
    expect(client.setSubscriptionNodeOrder).toHaveBeenCalledExactlyOnceWith(['n1', 'n0', ...items.slice(2).map(item => item.id)]);
    // Scrolled 150 rows down, the grid draws the cards there instead of the first ones.
    const grid = screen.getByRole('list', { name: 'Imported nodes' });
    Object.defineProperty(grid, 'getBoundingClientRect', { value: () => DOMRect.fromRect({ y: -150 * 116, width: 640 }) });
    fireEvent.scroll(grid.closest('[data-slot="scroll-area-viewport"]')!);
    await waitFor(() => expect(cards()).toContain('n150'));
    expect(cards()).not.toContain('n0');
  });

  it('starts no drag while a new order saves', async () => {
    const saved = deferred<SubscriptionNodeList>();
    const items = [sourced('tokyo'), sourced('osaka'), sourced('seoul')];
    mount({
      listSubscriptionNodes: vi.fn().mockResolvedValue(pool(items)),
      setSubscriptionNodeOrder: vi.fn(() => saved.promise),
    });
    await screen.findByRole('button', { name: 'tokyo' });
    await moveRight('tokyo', 3);
    const grid = screen.getByRole('list', { name: 'Imported nodes' });
    expect(grid).toHaveAttribute('aria-busy', 'true');
    const seoul = screen.getByRole('button', { name: 'seoul' });
    seoul.focus();
    fireEvent.keyDown(seoul, { key: 'F2', code: 'F2' });
    expect(seoul).not.toHaveAttribute('data-dragging');
    saved.resolve(pool([items[1]!, items[0]!, items[2]!]));
    await waitFor(() => expect(grid).not.toHaveAttribute('aria-busy'));
    fireEvent.keyDown(seoul, { key: 'F2', code: 'F2' });
    await waitFor(() => expect(seoul).toHaveAttribute('data-dragging', 'true'));
    fireEvent.keyDown(seoul, { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(seoul).not.toHaveAttribute('data-dragging'));
  });

  it('renames a node at the version it was read and says when the name is taken', async () => {
    const user = userEvent.setup();
    const notice = vi.spyOn(toast, 'add');
    const tokyo = sourced('tokyo');
    const client = mount({
      listSubscriptionNodes: vi.fn().mockResolvedValue(pool([tokyo])),
      getSubscriptionNode: vi.fn().mockResolvedValue({ ...tokyo, outbound: { type: 'trojan', server: 'provider.example' } }),
      updateSubscriptionNode: vi.fn()
        .mockRejectedValueOnce(new ApiRequestError('taken', { status: 409, code: 'display_name_taken' }))
        .mockImplementation(async (_id, input) => ({ ...tokyo, ...input, updated_at: '2026-11-19T09:00:00Z', outbound: {} })),
    });
    await user.click(await screen.findByRole('button', { name: 'tokyo' }));
    const dialog = await screen.findByRole('dialog', { name: 'tokyo' });
    expect(await within(dialog).findByRole('region', { name: 'Outbound' })).toHaveTextContent('"server": "provider.example"');
    await user.click(within(dialog).getByRole('button', { name: 'Edit display name' }));
    const name = within(dialog).getByLabelText('Display name');
    await user.clear(name);
    await user.type(name, 'Tokyo 1');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(notice).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Another node already uses this name', type: 'error' })));
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(client.updateSubscriptionNode).toHaveBeenCalledWith('tokyo', { display_name: 'Tokyo 1' }, tokyo.updated_at);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Tokyo 1' })).toBeVisible();
  });
});

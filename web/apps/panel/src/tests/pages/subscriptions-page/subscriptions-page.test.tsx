import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor, within } from '@testing-library/react';

import '@/i18n';
import { TestRouter } from '@/tests/test-router';
import { ApiClientProvider } from '@/api/api-client-context';
import { SubscriptionsPage } from '@/pages/subscriptions-page/subscriptions-page';
import { createMockApiClient, testSubscriptionProfile } from '@/tests/api/mock-api-client';
import { buildPublicSubscriptionURL } from '@/pages/subscriptions-page/public-subscription-url';

function mount(client = createMockApiClient()) {
  render(<TestRouter initialEntries={['/subscriptions#subscription-profile']}><ApiClientProvider client={client}><SubscriptionsPage /></ApiClientProvider></TestRouter>);
  return client;
}

describe('subscriptionsPage', () => {
  it('opens on keys, with the configuration beside them', () => {
    const client = createMockApiClient();
    render(<TestRouter><ApiClientProvider client={client}><SubscriptionsPage /></ApiClientProvider></TestRouter>);
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Keys', 'Configuration']);
    expect(screen.getByRole('tab', { name: 'Keys' })).toHaveAttribute('aria-selected', 'true');
    expect(client.getSubscriptionProfile).not.toHaveBeenCalled();
  });

  it('saves the changed configuration at the version it was read, and counts the changes until then', async () => {
    const user = userEvent.setup();
    const client = mount();
    const name = await screen.findByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Travel');
    await user.click(screen.getByRole('switch', { name: 'Block STUN' }));
    expect(screen.getByRole('status')).toHaveTextContent('2 unsaved changes');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const { updated_at: version, ...saved } = testSubscriptionProfile;
    await waitFor(() => expect(client.saveSubscriptionProfile).toHaveBeenCalledWith({ ...saved, name: 'Travel', block_stun: false }, version));
    await waitFor(() => expect(screen.getByRole('status')).toBeEmptyDOMElement());
  });

  it('previews what each client downloads and names the nodes it cannot use', async () => {
    const user = userEvent.setup();
    const client = mount(createMockApiClient({
      previewSubscription: vi.fn(async (target: 'sing-box' | 'mihomo' | 'loon') => ({
        client: target,
        media_type: 'text/plain',
        content: `# ${target}`,
        node_count: 1,
        diagnostics: target === 'loon'
          ? [{ collection: 'outbounds' as const, item_index: 0, code: 'node_unsupported', format: target, node_name: 'hk-01', reason: 'unsupported_protocol' }]
          : [],
      })),
    }));
    const preview = await screen.findByRole('region', { name: 'Preview' });
    expect(await within(preview).findByText('# sing-box')).toBeVisible();
    await user.click(within(preview).getByRole('tab', { name: 'loon' }));
    expect(await within(preview).findByText('# loon')).toBeVisible();
    expect(client.previewSubscription).toHaveBeenLastCalledWith('loon', expect.any(AbortSignal));
    await user.click(within(preview).getByRole('button', { name: '1 node this client cannot use' }));
    expect(await screen.findByText('hk-01')).toBeVisible();
  });

  it('builds the public subscription link under the document base, for a client when one is named', () => {
    expect(buildPublicSubscriptionURL('a/b', undefined, 'https://panel.example/base/')).toBe('https://panel.example/base/sub/a%2Fb');
    expect(buildPublicSubscriptionURL('key', 'mihomo', 'https://panel.example/base/')).toBe('https://panel.example/base/sub/key?client=mihomo');
  });

  it('groups unpublished fleet nodes by cause, each opening its configuration', async () => {
    const user = userEvent.setup();
    const nodes = { items: [], node_publications: [] };
    mount(createMockApiClient({ listSubscriptionNodes: vi.fn().mockResolvedValue({ ...nodes, diagnostics: [
      { node_id: 'node_edge', collection: 'inbounds', item_index: -1, code: 'applied_revision_unavailable' },
      { node_id: 'node_edge', collection: 'inbounds', item_index: 2, code: 'unpublishable_inbound' },
      { node_id: 'node_other', collection: 'inbounds', item_index: 2, code: 'unpublishable_inbound' },
    ] }) }));
    await user.click(await screen.findByRole('button', { name: 'Fleet nodes not fully published: 3' }));
    const issues = await screen.findByRole('dialog', { name: 'Not published from the fleet' });
    // The bigger group opens first, the place its rows share said once in its heading.
    const unpublishable = within(issues).getByRole('button', { name: /^Inbound not publishable/ });
    expect(unpublishable).toHaveAttribute('aria-expanded', 'true');
    expect(unpublishable).toHaveTextContent('inbounds[2]');
    expect(await within(issues).findByRole('link', { name: 'edge' })).toHaveAttribute('href', '/nodes/node_edge/configuration');
    expect(within(issues).getByRole('link', { name: 'node_other' })).toBeVisible();
    await user.click(within(issues).getByRole('button', { name: /^Running configuration unavailable/ }));
    expect(unpublishable).toHaveAttribute('aria-expanded', 'false');
    expect(within(issues).queryByRole('link', { name: 'node_other' })).not.toBeInTheDocument();
    expect(within(issues).getByRole('link', { name: 'edge' })).toBeVisible();
  });
});

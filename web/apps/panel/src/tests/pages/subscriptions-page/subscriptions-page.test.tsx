import { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { foldAll, foldedRanges } from '@codemirror/language';
import { act, render, screen, waitFor, within } from '@testing-library/react';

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

  it('keeps settings captions separate from their controls', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'Subscription settings' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.click(await dialog.findByText('Name'));
    expect(dialog.getByRole('textbox', { name: 'Name' })).not.toHaveFocus();
    await user.click(dialog.getByText('Direct DNS'));
    expect(dialog.getByRole('combobox', { name: 'Direct DNS' })).toHaveAttribute('aria-expanded', 'false');
    await user.click(dialog.getByText('Block STUN'));
    expect(dialog.getByRole('switch', { name: 'Block STUN' })).toBeChecked();
  });

  it('saves the changed configuration at the version it was read, and counts the changes until then', async () => {
    const user = userEvent.setup();
    const client = mount();
    await user.click(await screen.findByRole('button', { name: 'Subscription settings' }));
    const name = await screen.findByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Travel');
    await user.click(screen.getByRole('combobox', { name: 'Update interval' }));
    await user.click(await screen.findByRole('option', { name: '3 hours' }));
    await user.click(screen.getByRole('combobox', { name: 'Direct DNS' }));
    await user.click(await screen.findByRole('option', { name: 'Cloudflare' }));
    await user.click(screen.getByRole('switch', { name: 'Block STUN' }));
    expect(screen.getByRole('status')).toHaveTextContent('4 unsaved changes');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const { updated_at: version, ...saved } = testSubscriptionProfile;
    await waitFor(() => expect(client.saveSubscriptionProfile).toHaveBeenCalledWith({
      ...saved, name: 'Travel', update_hours: 3, direct_dns: 'cloudflare', block_stun: false,
    }, version));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(client.previewSubscription).toHaveBeenCalledTimes(2);
  });

  it('reveals client routing rules inside folded read-only files and lists incompatible nodes', async () => {
    const user = userEvent.setup();
    const files = {
      'sing-box': JSON.stringify({ dns: { rules: [] }, route: { rules: [{ action: 'reject' }] } }, null, 2),
      'mihomo': 'dns:\n  enable: true\nrules:\n  - MATCH,DIRECT\n',
      'loon': '[General]\ndisable-stun = true\n[Remote Rule]\nhttps://example.com,policy=DIRECT\n[Rule]\nFINAL,DIRECT\n',
    };
    const client = mount(createMockApiClient({
      previewSubscription: vi.fn(async (target: 'sing-box' | 'mihomo' | 'loon') => ({
        client: target,
        media_type: 'text/plain',
        content: files[target],
        node_count: 1,
        diagnostics: target === 'loon'
          ? [{ collection: 'outbounds' as const, item_index: 0, code: 'unsupported_tls', format: target, node_name: 'hk-01', node_type: 'vless', reason: 'unsupported_tls_option' }]
          : [{ collection: 'inbounds' as const, item_index: -1, code: 'applied_revision_unavailable', format: target }],
      })),
    }));
    const preview = await screen.findByRole('region', { name: 'Preview' });
    for (const [target, key] of [['sing-box', '"rules":'], ['mihomo', 'rules:'], ['loon', '[Rule]']] as const) {
      await user.click(screen.getByRole('tab', { name: target }));
      const reader = await within(preview).findByRole('textbox', { name: target });
      if (target !== 'loon') expect(screen.queryByRole('button', { name: /omitted/ })).not.toBeInTheDocument();
      expect(reader).toHaveAttribute('aria-readonly', 'true');
      const view = EditorView.findFromDOM(reader)!;
      expect(view.state.doc.toString()).toBe(files[target]);
      const outline = screen.getByRole('navigation', { name: 'Outline' });
      if (target === 'sing-box') {
        await user.click(within(outline).getByRole('button', { name: 'dns.rules' }));
        expect(view.state.selection.main.from).toBe(files[target].indexOf(key));
        const toggle = screen.getByRole('button', { name: 'Outline' });
        await user.click(toggle);
        expect(outline).not.toBeInTheDocument();
        await user.click(toggle);
        expect(screen.getByRole('button', { name: 'dns.rules' })).toHaveAttribute('aria-current', 'location');
      }
      act(() => {
        foldAll(view);
      });
      expect(foldedRanges(view.state).size).toBeGreaterThan(0);
      await user.click(screen.getByRole('button', { name: 'Routing rules' }));
      expect(view.state.selection.main.from).toBe(files[target].lastIndexOf(key));
      const heading = { 'sing-box': 'route.rules', 'mihomo': 'rules', 'loon': 'Rule' }[target];
      expect(screen.getByRole('button', { name: heading })).toHaveAttribute('aria-current', 'location');
      expect(view.dom.textContent).toContain(target === 'sing-box' ? 'reject' : 'DIRECT');
    }
    expect(client.listSubscriptionNodes).not.toHaveBeenCalled();
    expect(client.getSubscriptionProfile).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Find' }));
    expect(screen.getByRole('textbox', { name: 'Find' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Toggle replace' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(client.previewSubscription).toHaveBeenLastCalledWith('loon', expect.any(AbortSignal));
    await user.click(screen.getByRole('button', { name: '1 node omitted' }));
    expect(await screen.findByText('hk-01')).toBeVisible();
    expect(within(screen.getByRole('region', { name: 'TLS option not supported' })).getByText('vless')).toBeVisible();
  });

  it('builds the public subscription link under the document base, for a client when one is named', () => {
    expect(buildPublicSubscriptionURL('a/b', undefined, 'https://panel.example/base/')).toBe('https://panel.example/base/sub/a%2Fb');
    expect(buildPublicSubscriptionURL('key', 'mihomo', 'https://panel.example/base/')).toBe('https://panel.example/base/sub/key?client=mihomo');
  });
});

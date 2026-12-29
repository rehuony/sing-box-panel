import { describe, expect, it } from 'vitest';
import userEvent from '@testing-library/user-event';
import { TooltipProvider } from '@shared/components/ui/tooltip';
import { render, screen, within } from '@testing-library/react';

import '@/i18n';
import { TestRouter } from '@/tests/test-router';
import { ApiClientProvider } from '@/api/api-client-context';
import { CurrentNodeContext } from '@/stores/current-node.store';
import { NodeSettingsPage } from '@/pages/node-settings-page/node-settings-page';
import { createMockApiClient, testNetwork, testNode } from '@/tests/api/mock-api-client';

function renderSettings(client = createMockApiClient()) {
  render(
    <TestRouter>
      <ApiClientProvider client={client}>
        <TooltipProvider>
          <CurrentNodeContext value={{ ...testNode, update_available: true }}>
            <NodeSettingsPage />
          </CurrentNodeContext>
        </TooltipProvider>
      </ApiClientProvider>
    </TestRouter>,
  );
}

describe('node settings', () => {
  it('validates port mappings and submits bare IPv6 addresses', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient();
    renderSettings(client);
    const ports = await screen.findByRole('textbox', { name: 'Published ports' });
    await user.type(ports, '8443=443, 8443=2');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(client.saveNodeSettings).not.toHaveBeenCalled();
    await user.clear(ports);
    await user.type(ports, '8443=443, 9443=9443');
    await user.type(screen.getByRole('textbox', { name: 'Published host' }), '2001:db8::2');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(client.saveNodeSettings).toHaveBeenCalledWith(expect.objectContaining({
      public_host: '2001:db8::2', public_ports: { 8443: 443, 9443: 9443 },
    }));
  });

  it('requires confirmation before replacing credentials and hides the handshake site for Shadowsocks', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({ getNetwork: async () => ({
      ...testNetwork,
      links: [{ from: 'sender', to: testNode.id }],
      inbounds: [{
        node_id: testNode.id, host: 'exit.example', port: 23456, in_use: true, protocol: 'vless',
        advertised_host: '', advertised_port: 0, server_name: 'handshake.example',
      }],
    }) });
    renderSettings(client);
    await user.click(await screen.findByRole('button', { name: 'Node network' }));
    expect(screen.getByDisplayValue('handshake.example')).toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: 'Link protocol' }));
    await user.click(await screen.findByRole('option', { name: /Shadowsocks 2022/ }));
    expect(screen.queryByDisplayValue('handshake.example')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(client.updateNetworkInbound).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(client.updateNetworkInbound).toHaveBeenCalledWith(testNode.id, {
      protocol: 'shadowsocks', port: 23456, advertised_host: '', advertised_port: 0,
    });
  });

  it('confirms a rollback resume even when this node has no network listener', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({ getNetwork: async () => ({ ...testNetwork, paused_nodes: [testNode.id] }) });
    renderSettings(client);
    await user.click(await screen.findByRole('button', { name: 'Resume sync' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(client.resumeNetwork).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Resume sync' }));
    expect(client.resumeNetwork).toHaveBeenCalledWith(testNode.id);
  });

  it('counts unsaved rows and keeps the update and re-enrollment beside what they change', async () => {
    const user = userEvent.setup();
    renderSettings();
    const host = await screen.findByRole('textbox', { name: 'Published host' });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.type(host, 'edge.example.com');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(screen.getByText('1 unsaved change')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Node profile' }));
    await user.click(screen.getByRole('button', { name: 'Node settings' }));
    expect(screen.getByRole('textbox', { name: 'Published host' })).toHaveValue('edge.example.com');
    await user.click(screen.getByRole('button', { name: 'Revert changes' }));
    expect(screen.getByRole('textbox', { name: 'Published host' })).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Node profile' }));
    const profile = screen.getByRole('region', { name: 'Node profile' });
    expect(profile).toHaveTextContent('linux/arm64');
    expect(within(profile).getByRole('button', { name: 'Update' })).toBeVisible();
    await user.click(within(profile).getByRole('button', { name: 'Re-enroll' }));
    expect(await screen.findByRole('alertdialog', { name: `Re-enroll ${testNode.name}?` })).toBeVisible();
  });
});

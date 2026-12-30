import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import userEvent from '@testing-library/user-event';
import { TooltipProvider } from '@shared/components/ui/tooltip';
import { act, render, screen, waitFor, within } from '@testing-library/react';

import type { HostNetwork } from '@/api/api-client';

import '@/i18n';
import { TestRouter } from '@/tests/test-router';
import { ApiClientProvider } from '@/api/api-client-context';
import { CurrentNodeContext } from '@/stores/current-node.store';
import { createMockApiClient, testNode } from '@/tests/api/mock-api-client';
import { NodeSettingsPage } from '@/pages/node-settings-page/node-settings-page';

const reading: HostNetwork = {
  online: true,
  reported_at: '2026-10-11T20:08:09Z',
  tun_active: false,
  tun_enabled: false,
  legacy_sysctl: false,
  parameters: [
    { key: 'net.ipv4.tcp_congestion_control', current: 'cubic', choices: ['cubic', 'bbr'], recommended: 'bbr' },
    { key: 'net.ipv4.tcp_rmem', current: '4096 131072 6291456', recommended: '33554432' },
    { key: 'net.core.rmem_max', unavailable: 'read_only', current: '212992', recommended: '16777216' },
    { key: 'net.core.somaxconn', current: '4096', minimum: 1, maximum: 1048576 },
  ],
};

async function setup(status = reading) {
  const user = userEvent.setup();
  const api = createMockApiClient();
  api.getHostNetwork.mockResolvedValue(status);
  render(
    <TestRouter>
      <ApiClientProvider client={api}>
        <TooltipProvider>
          <CurrentNodeContext value={testNode}><NodeSettingsPage /></CurrentNodeContext>
        </TooltipProvider>
      </ApiClientProvider>
    </TestRouter>,
  );
  expect(api.getHostNetwork).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Host network' }));
  await screen.findByRole('switch', { name: 'Route host traffic' });
  const editor = EditorView.findFromDOM(screen.getByRole('textbox', { name: 'Kernel settings' }))!;
  const edit = (text: string) => act(() => {
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text } });
  });
  return { api, user, edit, editor };
}

describe('host network settings', () => {
  it('keeps kernel controls available if the running core is too old for TUN', async () => {
    await setup({ ...reading, tun_unavailable: 'core_unsupported' });
    expect(screen.getByText('Requires sing-box 1.13.19 or later')).toBeVisible();
    expect(screen.getByRole('switch')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Use recommended' })).toBeEnabled();
  });

  it('toggles only the selected kernel lines and returns to system values without submitting', async () => {
    const { api, editor, user } = await setup();
    const original = editor.state.doc.toString();
    act(() => {
      editor.focus();
      editor.dispatch({ selection: { anchor: 0, head: editor.state.doc.line(2).to } });
    });
    await user.keyboard('{Control>}/{/Control}');
    expect(editor.state.doc.line(1).text).toBe('net.ipv4.tcp_congestion_control = cubic');
    expect(editor.state.doc.line(2).text).toBe('net.ipv4.tcp_rmem = 4096 131072 6291456');
    expect(editor.state.doc.line(3).text).toMatch(/^# net\.core\.rmem_max/);
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    await user.keyboard('{Control>}/{/Control}');
    expect(editor.state.doc.toString()).toBe(original);
    act(() => editor.dispatch({ selection: { anchor: 0 } }));
    await user.keyboard('{Delete}');
    expect(editor.state.doc.line(1).text).toBe('net.ipv4.tcp_congestion_control = cubic');
    await user.keyboard('{Control>}z{/Control}');
    expect(editor.state.doc.toString()).toBe(original);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(api.previewHostNetwork).not.toHaveBeenCalled();
  });

  it('uses one space on each side of the equals sign on request and undoes formatting in one step', async () => {
    const { api, edit, editor, user } = await setup();
    const draft = '# Local policy\nnet.core.somaxconn=8192 # queue\n\n# net.ipv4.tcp_rmem    =  4096 131072 6291456';
    edit(draft);
    expect(editor.state.doc.toString()).toBe(draft);
    await user.click(screen.getByRole('button', { name: 'Format kernel settings' }));
    expect(editor.state.doc.toString()).toBe('# Local policy\nnet.core.somaxconn = 8192 # queue\n\n# net.ipv4.tcp_rmem = 4096 131072 6291456');
    await user.keyboard('{Control>}z{/Control}');
    expect(editor.state.doc.toString()).toBe(draft);
    expect(api.previewHostNetwork).not.toHaveBeenCalled();
  });

  it('copies the current kernel draft with comments without saving or applying it', async () => {
    const { api, edit, user } = await setup();
    const draft = '# Custom queue\nnet.core.somaxconn = 8192\n';
    edit(draft);
    await user.click(screen.getByRole('button', { name: 'Copy kernel settings' }));
    expect(await navigator.clipboard.readText()).toBe(draft);
    expect(api.previewHostNetwork).not.toHaveBeenCalled();
    expect(api.changeHostNetwork).not.toHaveBeenCalled();
  });

  it('distinguishes taking over a setting from releasing one when the values stay the same', async () => {
    const { api, edit, user } = await setup({
      ...reading,
      parameters: [reading.parameters[0], { ...reading.parameters[3], managed: '4096', baseline: '4096' }],
    });
    edit('net.ipv4.tcp_congestion_control = cubic');
    api.previewHostNetwork.mockResolvedValue({
      ...reading, preview: {
        id: 'ownership', expires_at: new Date(Date.now() + 120000).toISOString(),
        changes: [
          { key: 'net.ipv4.tcp_congestion_control', before: 'cubic', after: 'cubic' },
          { key: 'net.core.somaxconn', before: '4096', after: '4096', release: true },
        ],
      },
    });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText('Managed by node').closest('dd')).toHaveTextContent('cubic');
    expect(dialog.getByText('Use system').closest('dd')).toHaveTextContent('4096');
    expect(dialog.queryByText('→')).not.toBeInTheDocument();
  });

  it('replaces invalid values with recommendations, keeps custom lines and can release the applied policy', async () => {
    const { api, user, edit, editor } = await setup();
    expect(editor.state.doc.toString()).toContain('# net.core.somaxconn = 4096');
    edit('# Local policy\nnet.ipv4.tcp_congestion_control = unknown\nnet.core.somaxconn = 8192 # queue');
    expect(editor.contentDOM).toHaveAttribute('aria-invalid', 'true');
    const plan = {
      id: 'parameters', expires_at: new Date(Date.now() + 120000).toISOString(),
      changes: [
        { key: 'net.ipv4.tcp_congestion_control', before: 'cubic', after: 'bbr' },
        { key: 'net.ipv4.tcp_rmem', before: '4096 131072 6291456', after: '4096 131072 33554432' },
        { key: 'net.core.somaxconn', before: '4096', after: '8192' },
      ],
    };
    api.previewHostNetwork.mockResolvedValue({ ...reading, preview: plan });
    api.changeHostNetwork.mockResolvedValue({
      ...reading,
      last_result: 'applied',
      parameters: [
        { ...reading.parameters[0], current: 'bbr', baseline: 'cubic', managed: 'bbr' },
        { ...reading.parameters[1], current: '4096 131072 33554432', baseline: '4096 131072 6291456', managed: '33554432' },
        { ...reading.parameters[3], current: '8192', baseline: '4096', managed: '8192' },
      ],
    });
    await user.click(screen.getByRole('button', { name: 'Use recommended' }));
    expect(editor.contentDOM).not.toHaveAttribute('aria-invalid');
    expect(editor.state.doc.toString()).toContain('net.ipv4.tcp_rmem = 4096 131072 33554432');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(api.previewHostNetwork).toHaveBeenCalledWith({
      kernel: { congestion_control: 'bbr', tcp_rmem_max: 33554432, additional: { 'net.core.somaxconn': '8192' } },
    });
    expect(dialog.getByText('4096 131072 33554432')).toBeVisible();
    expect(api.changeHostNetwork).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Apply' }));
    expect(api.changeHostNetwork).toHaveBeenCalledWith('apply', 'parameters');
    await waitFor(() => expect(editor.state.doc.toString()).toMatch(/net.core.somaxconn = 8192$/));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Revert changes' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Reset all to system values' }));
    expect(editor.state.doc.toString()).toContain('# net.core.somaxconn = 4096');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(api.previewHostNetwork).toHaveBeenLastCalledWith({ kernel: {} });
  });

  it('points out the first invalid line without submitting a partial kernel policy', async () => {
    const { api, user, edit, editor } = await setup();
    const original = editor.state.doc.toString();
    for (const [line, error] of [
      ['net.core.somaxconn', 'Use name = value'],
      ['net.core.somaxconn = 2048', 'Keep only one line for this setting'],
      ['net.ipv4.tcp_rmem = 4096 1024 4194304', 'Keep the first two values and change only the third'],
      ['net.ipv4.tcp_congestion_control = unknown', 'Choose from cubic, bbr'],
      ['net.core.rmem_max = 8192', 'System prevents changes'],
      ['kernel.hostname = other', 'This node does not support this setting'],
    ]) {
      edit(`net.core.somaxconn = 8192\n# comment\n${line}`);
      expect(screen.getByText(error)).toBeVisible();
      expect(editor.contentDOM).toHaveAccessibleDescription(`Line 3 ${error}`);
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    }
    edit('net.core.somaxconn = 0');
    expect(editor.contentDOM).toHaveAccessibleDescription('Line 1 Enter an integer from 1 to 1048576');
    expect(api.previewHostNetwork).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Revert changes' }));
    expect(editor.state.doc.toString()).toBe(original);
    expect(editor.contentDOM).not.toHaveAttribute('aria-invalid');
    expect(screen.getByRole('button', { name: 'Revert changes' })).toBeDisabled();
  });

  it('keeps a custom draft through polling and an apply failure, then shows the latest reading on revert', async () => {
    const { api, user, edit, editor } = await setup();
    const text = 'net.core.somaxconn = 8192';
    edit(text);
    api.getHostNetwork.mockResolvedValue({
      ...reading, parameters: [{ ...reading.parameters[3], current: '2048' }],
    });
    await user.click(screen.getByRole('button', { name: 'Refresh host network' }));
    expect(editor.state.doc.toString()).toBe(text);
    api.previewHostNetwork.mockResolvedValue({
      ...reading, preview: {
        id: 'parameters', expires_at: new Date(Date.now() + 120000).toISOString(),
        changes: [{ key: 'net.core.somaxconn', before: '2048', after: '8192' }],
      },
    });
    api.changeHostNetwork.mockRejectedValue(new Error('Kernel write failed'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.click(await screen.findByRole('button', { name: 'Apply' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Kernel write failed');
    expect(editor.state.doc.toString()).toBe(text);
    await user.click(screen.getByRole('button', { name: 'Revert changes' }));
    expect(editor.state.doc.toString()).toBe('# net.core.somaxconn = 2048');
  });

  it('uses the returned trial ID to confirm TUN without submitting the kernel draft', async () => {
    const { api, user, edit, editor } = await setup();
    const plan = { id: 'tun', tun: true, expires_at: new Date(Date.now() + 60000).toISOString() };
    const enabled = { ...reading, tun_enabled: true, tun_active: true };
    api.previewHostNetwork.mockResolvedValue({ ...reading, preview: plan });
    api.changeHostNetwork.mockResolvedValueOnce({ ...enabled, pending: plan }).mockResolvedValueOnce({
      ...enabled, last_result: 'confirmed',
    });
    edit('net.ipv4.tcp_rmem = 4096 131072 25165824');
    await user.click(screen.getByRole('switch', { name: 'Route host traffic' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(api.previewHostNetwork).toHaveBeenCalledWith({ tun: true });
    expect(api.changeHostNetwork).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Apply and test' }));
    await user.click(await screen.findByRole('button', { name: 'Keep settings' }));
    expect(api.changeHostNetwork.mock.calls).toEqual([['apply', 'tun'], ['confirm', 'tun']]);
    expect(screen.getByRole('switch')).toBeChecked();
    expect(editor.state.doc.toString()).toBe('net.ipv4.tcp_rmem = 4096 131072 25165824');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('explains how to recover locally when a kernel rollback blocks changes', async () => {
    const { user } = await setup({ ...reading, last_result: 'conflict', online: false });
    expect(screen.getByRole('switch')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Use recommended' })).toBeDisabled();
    await user.click(within(screen.getByRole('alert')).getByRole('button'));
    const notices = await screen.findByRole('dialog');
    expect(notices).toHaveTextContent('sing-box-node system reset-network');
    expect(notices).toHaveTextContent('Offline. Last reported');
  });

  it('shows an offline trial but never queues a decision, and can revert after reconnect', async () => {
    const pending = { id: 'pending', tun: false, expires_at: new Date(Date.now() + 50000).toISOString() };
    const { api, user } = await setup({ ...reading, online: false, pending });
    expect(screen.getByText(/Offline. Last reported/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Keep settings' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Revert now' })).toBeDisabled();
    expect(screen.getByRole('switch')).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('switch'));
    expect(api.previewHostNetwork).not.toHaveBeenCalled();
    api.getHostNetwork.mockResolvedValue({ ...reading, pending });
    api.changeHostNetwork.mockResolvedValue({ ...reading, last_result: 'rolled_back', tun_enabled: true });
    await user.click(screen.getByRole('button', { name: 'Refresh host network' }));
    await user.click(screen.getByRole('button', { name: 'Revert now' }));
    expect(api.changeHostNetwork).toHaveBeenCalledWith('cancel', 'pending');
    expect(screen.getByRole('switch')).toBeChecked();
  });
});

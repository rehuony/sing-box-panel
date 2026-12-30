import { describe, expect, it } from 'vitest';
import userEvent from '@testing-library/user-event';
import { Toaster } from '@shared/components/ui/toast';
import { act, render, screen, waitFor, within } from '@testing-library/react';

import '@/i18n';
import type { SubscriptionSource } from '@/api/api-client';

import { deferred } from '@/tests/deferred';
import { TestRouter } from '@/tests/test-router';
import { ApiRequestError } from '@/api/api-client';
import { NodesPage } from '@/pages/nodes-page/nodes-page';
import { ApiClientProvider } from '@/api/api-client-context';
import { createMockApiClient, testSubscriptionSources } from '@/tests/api/mock-api-client';

async function editSource(source: SubscriptionSource) {
  const user = userEvent.setup();
  const client = createMockApiClient();
  client.listSubscriptionSources.mockResolvedValue({ items: [source] });
  render(<TestRouter initialEntries={['/nodes#nodes-imported']}><ApiClientProvider client={client}><NodesPage /></ApiClientProvider></TestRouter>);
  await user.click(await screen.findByRole('button', { name: 'Edit' }));
  const dialog = within(await screen.findByRole('dialog', { name: source.name }));
  return { user, client, dialog };
}

describe('saving a subscription source', () => {
  it('preserves a typed name and focuses it on UTF-8 overflow or a server conflict', async () => {
    const { user, client, dialog } = await editSource(testSubscriptionSources[0]);
    const name = dialog.getByLabelText('Name');
    const save = dialog.getByRole('button', { name: 'Save source' });
    const tooLong = '节'.repeat(43);
    await user.clear(name);
    await user.paste(tooLong);
    await user.click(save);
    expect(name).toHaveValue(tooLong);
    expect(name).toHaveFocus();
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(client.updateSubscriptionSource).not.toHaveBeenCalled();
    client.updateSubscriptionSource.mockRejectedValueOnce(new ApiRequestError('Name taken', { status: 409, code: 'subscription_resource_exists' }));
    await user.clear(name);
    await user.paste('a'.repeat(128));
    await user.click(save);
    await waitFor(() => expect(client.updateSubscriptionSource).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(name).toHaveFocus());
    expect(name).toHaveAttribute('aria-invalid', 'true');
  });

  it('locks the editor during a save and keeps the draft for a retry after failure', async () => {
    const source = testSubscriptionSources[0];
    const { user, client, dialog } = await editSource(source);
    const pending = deferred<SubscriptionSource>();
    client.updateSubscriptionSource.mockReturnValueOnce(pending.promise);
    const name = dialog.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Draft');
    await user.click(dialog.getByRole('button', { name: 'Save source' }));
    expect(await dialog.findByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(name).toBeDisabled();
    expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(dialog.getByRole('button', { name: 'Delete source' })).toBeDisabled();
    await user.keyboard('{Enter}{Escape}');
    expect(screen.getByRole('dialog', { name: source.name })).toBeVisible();
    expect(client.updateSubscriptionSource).toHaveBeenCalledTimes(1);

    await act(async () => pending.reject(new Error('Save failed')));
    const retry = await dialog.findByRole('button', { name: 'Save source' });
    expect(name).toHaveValue('Draft');
    await user.type(name, ' revised');
    await user.click(retry);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(client.updateSubscriptionSource).toHaveBeenLastCalledWith(
      source.id, expect.objectContaining({ name: 'Draft revised' }), source.updated_at,
    );
  });

  it('previews stored content in its saved format until a replacement is supplied', async () => {
    const source = testSubscriptionSources[0];
    const { user, client, dialog } = await editSource(source);
    await user.click(dialog.getByLabelText('Format'));
    await user.click(await screen.findByRole('option', { name: 'sing-box' }));
    const notice = dialog.getByText('The new format applies the next time you replace the content');
    expect(notice).toBeVisible();
    await waitFor(() => expect(client.previewSubscriptionSource).toHaveBeenLastCalledWith(
      { source_id: source.id, filter: source.filter }, expect.any(AbortSignal),
    ), { timeout: 2_000 });
    await user.click(dialog.getByLabelText('Content'));
    await user.paste('{"outbounds":[]}');
    expect(notice).not.toBeInTheDocument();
    await waitFor(() => expect(client.previewSubscriptionSource).toHaveBeenLastCalledWith(
      { content: '{"outbounds":[]}', format: 'sing-box', filter: source.filter }, expect.any(AbortSignal),
    ), { timeout: 2_000 });
  });

  it('offers to refresh a changed manual URL in the save toast and waits for the action', async () => {
    render(<Toaster />);
    const source: SubscriptionSource = {
      ...testSubscriptionSources[0], id: 'source_url', kind: 'url', url: 'https://provider.example/feed', refresh_minutes: 0,
    };
    const { user, client, dialog } = await editSource(source);
    const saved = { ...source, url: `${source.url}-new` };
    client.previewSubscriptionSource.mockResolvedValue({
      format: 'share-links', items: [{ location: 'line 1', name: 'A', protocol: 'socks', kept: true }],
    });
    client.updateSubscriptionSource.mockResolvedValue(saved);
    client.refreshSubscriptionSource.mockResolvedValue(saved);
    await user.type(dialog.getByLabelText('URL'), '-new');
    expect(dialog.getByText('URL and format changes apply on the next refresh')).toBeVisible();
    await dialog.findByText('1 of 1 nodes kept', {}, { timeout: 2_000 });
    expect(client.previewSubscriptionSource).toHaveBeenLastCalledWith(
      { url: saved.url, filter: source.filter, format: source.format }, expect.any(AbortSignal),
    );
    await user.click(dialog.getByRole('button', { name: 'Save source' }));
    const notice = await screen.findByRole('dialog', { name: 'Source saved' });
    expect(notice).toHaveAttribute('data-slot', 'toast');
    expect(client.updateSubscriptionSource).toHaveBeenCalledExactlyOnceWith(
      source.id, expect.objectContaining({ url: saved.url, refresh_minutes: 0 }), source.updated_at,
    );
    expect(client.refreshSubscriptionSource).not.toHaveBeenCalled();
    await user.click(within(notice).getByRole('button', { name: 'Refresh now' }));
    expect(client.refreshSubscriptionSource).toHaveBeenCalledExactlyOnceWith(source.id);
  });
});

import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { toast } from '@shared/components/ui/toast-manager';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import '@/i18n';
import { TestRouter } from '@/tests/test-router';
import { ApiClientProvider } from '@/api/api-client-context';
import { SubscriptionsPage } from '@/pages/subscriptions-page/subscriptions-page';
import { createMockApiClient, testSubscriptionTokens } from '@/tests/api/mock-api-client';
import { useSubscriptionTokens } from '@/pages/subscriptions-page/use-subscription-tokens';
import { buildPublicSubscriptionURL as link } from '@/pages/subscriptions-page/public-subscription-url';
import { SubscriptionTokenPanel as TokenPanel } from '@/pages/subscriptions-page/subscription-token-panel';

function SubscriptionTokenPanel() {
  return <TokenPanel list={useSubscriptionTokens(true)} />;
}

const feedback = vi.spyOn(toast, 'add');

it('lists every key unpaged, and moves one with the keyboard to save the keys\' order', async () => {
  const keys = Array.from({ length: 12 }, (_, index) => ({ ...testSubscriptionTokens[0], id: `key-${index}`, label: `Key ${index + 1}` }));
  const client = createMockApiClient({ listSubscriptionTokens: vi.fn(async () => ({ items: keys })) });
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  // Rows stack 44px apart; the copy that follows the pointer starts over the first.
  const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('tbody > tr')) {
      const index = Array.from(this.parentElement!.children).indexOf(this);
      return DOMRect.fromRect({ x: 0, y: index * 44, width: 640, height: 44 });
    }
    if (this.classList.contains('cursor-grabbing')) return DOMRect.fromRect({ x: 0, y: 0, width: 640, height: 44 });
    return originalRect.call(this);
  });
  render(<TestRouter><ApiClientProvider client={client}><SubscriptionTokenPanel /></ApiClientProvider></TestRouter>);
  await screen.findByText('Key 12');
  expect(screen.queryByRole('spinbutton', { name: 'Current page' })).not.toBeInTheDocument();

  const grip = screen.getByRole('button', { name: 'Reorder Key 1' });
  grip.focus();
  fireEvent.keyDown(grip, { key: 'F2', code: 'F2' });
  await userEvent.setup().keyboard('[ArrowDown]');
  await waitFor(() => expect(screen.getByText('Position 2 of 12.')).toBeInTheDocument());
  fireEvent.keyDown(grip, { key: 'F2', code: 'F2' });

  await waitFor(() => expect(client.setSubscriptionTokenOrder).toHaveBeenCalledWith(
    ['key-1', 'key-0', ...keys.slice(2).map(key => key.id)],
  ));
  const names = screen.getAllByRole('button', { name: /^Key \d+$/ }).map(button => button.textContent);
  expect(names.slice(0, 3)).toEqual(['Key 2', 'Key 1', 'Key 3']);
  rects.mockRestore();
});

beforeEach(() => {
  feedback.mockClear();
  window.history.replaceState(null, '', '/subscriptions');
});

it('filters keys by name or last address, keeping sorting for the full list', async () => {
  const user = userEvent.setup();
  const keys = [
    { ...testSubscriptionTokens[0], id: 'a', label: 'Phone', last_address: '198.51.100.23' },
    { ...testSubscriptionTokens[0], id: 'b', label: 'Laptop' },
  ];
  const client = createMockApiClient({ listSubscriptionTokens: async () => ({ items: keys }) });
  render(<TestRouter><ApiClientProvider client={client}><SubscriptionTokenPanel /></ApiClientProvider></TestRouter>);
  const search = screen.getByRole('searchbox');
  await screen.findByText('Laptop');
  await user.type(search, '100.23');
  expect(screen.queryByText('Laptop')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Reorder Phone' })).toBeDisabled();
  await user.clear(search);
  await user.type(search, 'LAP');
  expect(screen.getByText('Laptop')).toBeVisible();
  expect(screen.queryByText('Phone')).not.toBeInTheDocument();
  await user.keyboard('{Escape}');
  expect(screen.getByRole('button', { name: 'Reorder Phone' })).toBeEnabled();
});

it('reuses pending and completed list requests across tab switches', async () => {
  const user = userEvent.setup();
  let resolve!: (value: { items: typeof testSubscriptionTokens }) => void;
  const pending = new Promise<{ items: typeof testSubscriptionTokens }>(accept => {
    resolve = accept;
  });
  const client = createMockApiClient({ listSubscriptionTokens: vi.fn(() => pending) });
  const view = render(
    <TestRouter initialEntries={['/subscriptions#subscription-profile']}><ApiClientProvider client={client}><SubscriptionsPage /></ApiClientProvider></TestRouter>,
  );
  await user.click(screen.getByRole('tab', { name: 'Keys' }));
  const signal = vi.mocked(client.listSubscriptionTokens).mock.calls[0][0]!;
  expect(screen.getByRole('status', { name: 'Loading' })).toBeVisible();
  await user.click(screen.getByRole('tab', { name: 'Configuration' }));
  expect(signal.aborted).toBe(false);
  await user.click(screen.getByRole('tab', { name: 'Keys' }));
  expect(client.listSubscriptionTokens).toHaveBeenCalledTimes(1);
  await act(async () => resolve({ items: testSubscriptionTokens }));
  await screen.findByText(testSubscriptionTokens[0].label);
  for (let i = 0; i < 3; i++) {
    await user.click(screen.getByRole('tab', { name: 'Configuration' }));
    await user.click(screen.getByRole('tab', { name: 'Keys' }));
    expect(screen.getByText(testSubscriptionTokens[0].label)).toBeVisible();
    expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
  }
  expect(client.listSubscriptionTokens).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(client.listSubscriptionTokens).toHaveBeenCalledTimes(1);
});

it('retries a failed list when returning and refreshes after a mutation', async () => {
  const user = userEvent.setup();
  const client = createMockApiClient();
  vi.mocked(client.listSubscriptionTokens).mockRejectedValueOnce(new Error('list failed'));
  render(<TestRouter initialEntries={['/subscriptions#subscription-profile']}><ApiClientProvider client={client}><SubscriptionsPage /></ApiClientProvider></TestRouter>);
  await user.click(screen.getByRole('tab', { name: 'Keys' }));
  await waitFor(() => expect(feedback).toHaveBeenCalledWith(expect.objectContaining({ description: 'list failed' })));
  await user.click(screen.getByRole('tab', { name: 'Configuration' }));
  await user.click(screen.getByRole('tab', { name: 'Keys' }));
  await screen.findByText(testSubscriptionTokens[0].label);
  expect(client.listSubscriptionTokens).toHaveBeenCalledTimes(2);
  await user.click(screen.getByRole('button', { name: `More for ${testSubscriptionTokens[0].label}` }));
  await user.click(await screen.findByRole('menuitem', { name: 'Disable' }));
  await waitFor(() => expect(client.listSubscriptionTokens).toHaveBeenCalledTimes(3));
  await user.click(screen.getByRole('tab', { name: 'Configuration' }));
  await user.click(screen.getByRole('tab', { name: 'Keys' }));
  expect(client.listSubscriptionTokens).toHaveBeenCalledTimes(3);
});

it('creates a key without a user, with an independent shared quota, then clears its secret', async () => {
  const user = userEvent.setup();
  const client = createMockApiClient();
  render(<TestRouter><ApiClientProvider client={client}><SubscriptionTokenPanel /></ApiClientProvider></TestRouter>);
  await user.click(screen.getByRole('button', { name: 'Create key' }));
  const form = screen.getByRole('dialog', { name: 'Create key' });
  expect(within(form).queryByLabelText('User')).not.toBeInTheDocument();
  await user.type(within(form).getByLabelText('Name'), 'Travel');
  await user.type(within(form).getByLabelText('Download limit'), '50');
  await user.click(within(form).getByRole('button', { name: 'Create key' }));
  await waitFor(() => expect(client.createSubscriptionToken).toHaveBeenCalledWith({
    label: 'Travel', expiresAt: undefined, downloadLimit: 50,
  }));
  const issued = await screen.findByRole('dialog', { name: 'Key created' });
  expect(within(issued).getByText(link('one-time-public-token'))).toBeVisible();
  // The new key's name and secret, with nothing else to read.
  expect(within(issued).queryByText('Download limit')).not.toBeInTheDocument();
  await user.click(within(issued).getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByText(link('one-time-public-token'))).not.toBeInTheDocument());
});

it('retains entered values after rejection without a false creation result', async () => {
  const user = userEvent.setup();
  const client = createMockApiClient({ createSubscriptionToken: vi.fn().mockRejectedValue(new Error('write failed')) });
  render(<TestRouter><ApiClientProvider client={client}><SubscriptionTokenPanel /></ApiClientProvider></TestRouter>);
  await user.click(screen.getByRole('button', { name: 'Create key' }));
  const form = screen.getByRole('dialog', { name: 'Create key' });
  await user.type(within(form).getByLabelText('Name'), 'Retained');
  await user.click(within(form).getByRole('button', { name: 'Create key' }));
  await waitFor(() => expect(feedback).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'The key was not created', description: 'write failed', type: 'error' })));
  expect(within(form).getByLabelText('Name')).toHaveValue('Retained');
  expect(screen.queryByRole('dialog', { name: 'Key created' })).not.toBeInTheDocument();
});

it('expires a key after a preset or at a time chosen on its calendar', async () => {
  const user = userEvent.setup();
  const client = createMockApiClient();
  render(<TestRouter><ApiClientProvider client={client}><SubscriptionTokenPanel /></ApiClientProvider></TestRouter>);
  await user.click(screen.getByRole('button', { name: 'Create key' }));
  let form = screen.getByRole('dialog', { name: 'Create key' });
  await user.type(within(form).getByLabelText('Name'), 'Month');
  await user.click(within(form).getByRole('combobox', { name: 'Expires' }));
  await user.click(await screen.findByRole('option', { name: '30 days' }));
  const before = Date.now();
  await user.click(within(form).getByRole('button', { name: 'Create key' }));
  await waitFor(() => expect(client.createSubscriptionToken).toHaveBeenCalledTimes(1));
  const preset = new Date(vi.mocked(client.createSubscriptionToken).mock.calls[0][0].expiresAt!).getTime();
  expect(preset - before).toBeGreaterThanOrEqual(30 * 86_400_000 - 1_000);
  expect(preset - before).toBeLessThan(30 * 86_400_000 + 5_000);
  await user.click(within(await screen.findByRole('dialog', { name: 'Key created' })).getByRole('button', { name: 'Done' }));

  await user.click(screen.getByRole('button', { name: 'Create key' }));
  form = screen.getByRole('dialog', { name: 'Create key' });
  await user.type(within(form).getByLabelText('Name'), 'Chosen');
  await user.click(within(form).getByRole('combobox', { name: 'Expires' }));
  await user.click(await screen.findByRole('option', { name: 'Choose a time…' }));
  const calendar = await screen.findByRole('dialog', { name: 'Choose a date and time' });
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (tomorrow.getDate() === 1) await user.click(within(calendar).getByRole('button', { name: 'Next month' }));
  await user.click(within(calendar).getByRole('button', { name: tomorrow.toLocaleDateString('en', { dateStyle: 'full' }) }));
  await user.click(within(calendar).getByRole('button', { name: 'Done' }));
  await user.click(within(form).getByRole('button', { name: 'Create key' }));
  const chosen = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 23, 59);
  await waitFor(() => expect(client.createSubscriptionToken).toHaveBeenLastCalledWith({
    label: 'Chosen', expiresAt: chosen.toISOString(), downloadLimit: undefined,
  }));
});

it('shows the key name and quota without a legacy description, inspect or revoke actions', async () => {
  const key = { ...testSubscriptionTokens[0], active: false, download_limit: 2, body_response_count: 2 };
  const client = createMockApiClient({
    listSubscriptionTokens: vi.fn().mockResolvedValue({ items: [key] }),
    getSubscriptionToken: vi.fn().mockResolvedValue(key),
  });
  render(<TestRouter><ApiClientProvider client={client}><SubscriptionTokenPanel /></ApiClientProvider></TestRouter>);
  expect(await screen.findByText('Quota reached')).toBeVisible();
  expect(screen.getByText('2 / 2')).toBeVisible();
  expect(screen.getByRole('cell', { name: key.label })).toHaveTextContent(key.label);
  expect(screen.queryByText('Original user grants retained')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Inspect' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /revoke/i })).not.toBeInTheDocument();
  // Rotating and deleting wait in the row's menu.
  expect(screen.queryByRole('button', { name: 'Rotate' })).not.toBeInTheDocument();
  await userEvent.setup().click(screen.getByRole('button', { name: `More for ${key.label}` }));
  expect(await screen.findByRole('menuitem', { name: 'Rotate key' })).toBeVisible();
  expect(screen.getByRole('menuitem', { name: 'Delete key' })).toBeVisible();
  expect(client.getSubscriptionToken).not.toHaveBeenCalled();
});

it('disables and enables the selected key from its row menu', async () => {
  const user = userEvent.setup();
  let key = testSubscriptionTokens[0];
  const client = createMockApiClient({
    listSubscriptionTokens: vi.fn().mockImplementation(async () => ({ items: [key], total: 1 })),
    setSubscriptionTokenEnabled: vi.fn().mockImplementation(async (_id, enabled) => {
      key = { ...key, enabled, active: enabled };
      return key;
    }),
  });
  render(<TestRouter><ApiClientProvider client={client}><SubscriptionTokenPanel /></ApiClientProvider></TestRouter>);
  const label = key.label;
  const more = await screen.findByRole('button', { name: `More for ${label}` });
  await user.click(more);
  await user.click(await screen.findByRole('menuitem', { name: 'Disable' }));
  expect(client.setSubscriptionTokenEnabled).toHaveBeenCalledWith(key.id, false);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  // Each toast names what happened to which key.
  await waitFor(() => expect(feedback).toHaveBeenLastCalledWith({ title: `Key “${label}” disabled`, type: 'success' }));
  await user.click(more);
  const enable = await screen.findByRole('menuitem', { name: 'Enable' });
  await waitFor(() => expect(enable).toBeEnabled());
  await user.click(enable);
  expect(client.setSubscriptionTokenEnabled).toHaveBeenLastCalledWith(key.id, true);
  await waitFor(() => expect(feedback).toHaveBeenLastCalledWith({ title: `Key “${label}” enabled`, type: 'success' }));
});

it.each([true, false])('rotates an enabled=%s key after confirmation and shows the new secret once', async (enabled) => {
  const user = userEvent.setup();
  const key = { ...testSubscriptionTokens[0], enabled, active: enabled };
  const client = createMockApiClient({
    listSubscriptionTokens: vi.fn().mockResolvedValue({ items: [key] }),
  });
  render(<TestRouter><ApiClientProvider client={client}><SubscriptionTokenPanel /></ApiClientProvider></TestRouter>);
  await user.click(await screen.findByRole('button', { name: `More for ${key.label}` }));
  await user.click(await screen.findByRole('menuitem', { name: 'Rotate key' }));
  const confirmation = screen.getByRole('dialog', { name: 'Rotate key' });
  expect(confirmation).toHaveTextContent(testSubscriptionTokens[0].label);
  expect(client.rotateSubscriptionToken).not.toHaveBeenCalled();
  await user.click(within(confirmation).getByRole('button', { name: 'Rotate' }));
  expect(client.rotateSubscriptionToken).toHaveBeenCalledWith(testSubscriptionTokens[0].id);
  const issued = await screen.findByRole('dialog', { name: 'Key rotated' });
  const { token } = await vi.mocked(client.rotateSubscriptionToken).mock.results[0].value;
  expect(within(issued).getByText(link(token))).toBeVisible();
  await user.click(within(issued).getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByText(link(token))).not.toBeInTheDocument());
});

it('deletes the selected revoked key, with cancellation and retry after failure', async () => {
  const user = userEvent.setup();
  const key = { ...testSubscriptionTokens[0], id: 'unused', label: 'Unused', revoked_at: '2026-09-01T00:00:00Z', active: false };
  const client = createMockApiClient({
    listSubscriptionTokens: vi.fn().mockResolvedValue({
      items: [...testSubscriptionTokens, key], total: testSubscriptionTokens.length + 1,
    }),
    deleteSubscriptionToken: vi.fn().mockRejectedValueOnce(new Error('delete failed')).mockResolvedValueOnce(undefined),
  });
  render(<TestRouter><ApiClientProvider client={client}><SubscriptionTokenPanel /></ApiClientProvider></TestRouter>);
  const row = (await screen.findByRole('button', { name: 'Unused' })).closest('tr')!;
  // A revoked key can only be deleted.
  expect(within(row).queryByRole('button', { name: 'Disable' })).not.toBeInTheDocument();
  const more = within(row).getByRole('button', { name: 'More for Unused' });
  await user.click(more);
  expect(screen.queryByRole('menuitem', { name: /Enable|Disable/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Rotate key' })).not.toBeInTheDocument();
  await user.click(await screen.findByRole('menuitem', { name: 'Delete key' }));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(client.deleteSubscriptionToken).not.toHaveBeenCalled();
  await user.click(more);
  await user.click(await screen.findByRole('menuitem', { name: 'Delete key' }));
  const confirmation = screen.getByRole('dialog', { name: 'Delete key' });
  expect(confirmation).toHaveTextContent('Unused');
  await user.click(within(confirmation).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(feedback).toHaveBeenCalledWith({ title: 'The key was not deleted', description: 'delete failed', type: 'error' }));
  expect(confirmation).toBeVisible();
  await user.click(within(confirmation).getByRole('button', { name: 'Delete' }));
  expect(client.deleteSubscriptionToken).toHaveBeenNthCalledWith(1, key.id);
  expect(client.deleteSubscriptionToken).toHaveBeenNthCalledWith(2, key.id);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(feedback).toHaveBeenLastCalledWith({ title: 'Key “Unused” deleted', type: 'success' });
});

it('does not report a stale copy after the one-time secret is closed', async () => {
  const user = userEvent.setup();
  let resolve!: () => void;
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(() => new Promise<void>(accept => {
    resolve = accept;
  }));
  const client = createMockApiClient();
  render(<TestRouter><ApiClientProvider client={client}><SubscriptionTokenPanel /></ApiClientProvider></TestRouter>);
  await user.click(screen.getByRole('button', { name: 'Create key' }));
  const form = screen.getByRole('dialog', { name: 'Create key' });
  await user.type(within(form).getByLabelText('Name'), 'Copy');
  await user.click(within(form).getByRole('button', { name: 'Create key' }));
  const issued = await screen.findByRole('dialog', { name: 'Key created' });
  await user.click(within(issued).getByRole('button', { name: 'Copy' }));
  await user.click(within(issued).getByRole('button', { name: 'Done' }));
  await act(async () => resolve());
  expect(feedback).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
});

it('reveals stored key contents only on request and clears them when closed', async () => {
  const user = userEvent.setup();
  const client = createMockApiClient();
  render(<TestRouter><ApiClientProvider client={client}><SubscriptionTokenPanel /></ApiClientProvider></TestRouter>);
  // The row's title opens the key's details.
  const view = await screen.findByRole('button', { name: testSubscriptionTokens[0].label });
  await waitFor(() => expect(view).toBeEnabled());
  expect(client.getSubscriptionTokenSecret).not.toHaveBeenCalled();
  await user.click(view);
  // Titled by the key's name and state, with no Done to acknowledge.
  const dialog = await screen.findByRole('dialog', { name: new RegExp(`^${testSubscriptionTokens[0].label}`) });
  expect(client.getSubscriptionTokenSecret).toHaveBeenCalledWith(testSubscriptionTokens[0].id);
  expect(within(dialog).getByText(link('sample-subscription-token'))).toBeVisible();
  // A link for one client names it; the QR code carries the link shown.
  await user.click(within(dialog).getByRole('tab', { name: 'mihomo' }));
  expect(within(dialog).getByText(link('sample-subscription-token', 'mihomo'))).toBeVisible();
  expect(within(dialog).getByRole('img', { name: 'Subscription link as a QR code' })).toBeVisible();
  expect(within(dialog).getByText('Created')).toBeVisible();
  expect(within(dialog).queryByRole('button', { name: 'Done' })).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByText(/sample-subscription-token/)).not.toBeInTheDocument());
});

it('copies a key\'s link from its row', async () => {
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  const client = createMockApiClient();
  render(<TestRouter><ApiClientProvider client={client}><SubscriptionTokenPanel /></ApiClientProvider></TestRouter>);
  await user.click(await screen.findByRole('button', { name: `Copy the auto-detect link for ${testSubscriptionTokens[0].label}` }));
  await waitFor(() => expect(write).toHaveBeenCalledWith(link('sample-subscription-token')));
  expect(feedback).toHaveBeenCalledWith(expect.objectContaining({ title: 'Link copied', type: 'success' }));
});

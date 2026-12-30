import userEvent from '@testing-library/user-event';
import { toast } from '@shared/components/ui/toast-manager';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import '@/i18n';
import { deferred } from '@/tests/deferred';
import { TestRouter } from '@/tests/test-router';
import { ApiRequestError } from '@/api/api-client';
import { NodesPage } from '@/pages/nodes-page/nodes-page';
import { ApiClientProvider } from '@/api/api-client-context';
import { createMockApiClient, testSubscriptionSources } from '@/tests/api/mock-api-client';

const content = 'vless://id@hk.example:443#HK%2001\ntrojan://secret@us.example:443#US%2001';
const emptyPreview = 'No nodes to import. Check the content or format';

beforeEach(() => window.history.replaceState(null, '', '/nodes#nodes-imported'));
afterEach(() => vi.restoreAllMocks());

describe('subscription sources', () => {
  it('previews pasted content through the filter and shows the server\'s refusal in the dialog', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({
      previewSubscriptionSource: vi.fn().mockResolvedValue({
        format: 'share-links',
        items: [
          { location: 'line 1', name: 'HK 01', protocol: 'vless', kept: true },
          { location: 'line 2', name: 'US 01', protocol: 'trojan', kept: false },
        ],
      }),
      createSubscriptionSource: vi.fn()
        .mockRejectedValueOnce(new ApiRequestError('line 1 does not convert', { status: 422, code: 'node_not_convertible' }))
        .mockResolvedValue(testSubscriptionSources[0]),
    });
    render(<TestRouter initialEntries={['/nodes#nodes-imported']}><ApiClientProvider client={client}><NodesPage /></ApiClientProvider></TestRouter>);
    expect(await screen.findByText(testSubscriptionSources[0].name)).toBeVisible();
    await user.click(screen.getAllByRole('button', { name: 'Add source' })[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Add source' });
    // The source field takes the focus, and content pasted into it makes a file source.
    await waitFor(() => expect(within(dialog).getByRole('textbox', { name: 'Source' })).toHaveFocus());
    await user.paste(content);
    await user.type(within(dialog).getByLabelText('Name'), 'Provider');
    await user.type(within(dialog).getByRole('textbox', { name: 'Include' }), 'HK{Enter}');
    const filter = { include: ['HK'], exclude: [] };
    await waitFor(() => expect(client.previewSubscriptionSource).toHaveBeenLastCalledWith(
      { content, filter, format: 'auto' }, expect.any(AbortSignal),
    ), { timeout: 2_000 });
    expect(await within(dialog).findByText('1 of 2 nodes kept')).toBeVisible();
    // Share links are named by the protocols they hold.
    expect(within(dialog).getByText('vless, trojan')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'View' }));
    const nodes = await screen.findByRole('list', { name: 'Nodes' });
    expect(within(nodes).getByText('US 01').closest('li')).toHaveAttribute('data-kept', 'false');
    // Escape closes the node list and leaves the dialog open.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Nodes' })).not.toBeInTheDocument());
    expect(dialog).toBeInTheDocument();
    const feedback = vi.spyOn(toast, 'add');
    await user.click(within(dialog).getByRole('button', { name: 'Save source' }));
    // A refused save is reported in a toast, the dialog kept open with what was given.
    await waitFor(() => expect(feedback).toHaveBeenLastCalledWith(expect.objectContaining({
      title: 'The source was not saved', description: 'line 1 does not convert', type: 'error',
    })));
    expect(dialog).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save source' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(client.createSubscriptionSource).toHaveBeenLastCalledWith({ content, filter, format: 'auto', kind: 'file', name: 'Provider' });
  });

  it('keeps the inputs separate and previews and saves only the selected import method', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient();
    render(<TestRouter initialEntries={['/nodes#nodes-imported']}><ApiClientProvider client={client}><NodesPage /></ApiClientProvider></TestRouter>);
    await user.click(await screen.findByRole('button', { name: 'Add source' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add source' }));
    const select = (name: string) => user.click(dialog.getByRole('radio', { name }));
    const url = 'https://sub.example/feed';
    const proxy = 'http://proxy.example:8080';
    await user.type(dialog.getByLabelText('Source'), url);
    await select('Paste');
    await user.click(dialog.getByLabelText('Content'));
    await user.paste(proxy);
    // A single HTTP proxy in the text editor is content, never a URL to fetch.
    await waitFor(() => expect(client.previewSubscriptionSource).toHaveBeenLastCalledWith(
      { content: proxy, format: 'auto', filter: { include: [], exclude: [] } }, expect.any(AbortSignal),
    ), { timeout: 2_000 });
    await select('File');
    await user.click(dialog.getByRole('button', { name: 'Save source' }));
    expect(client.createSubscriptionSource).not.toHaveBeenCalled();
    const upload = new File([content], 'provider.txt', { type: 'text/plain' });
    await user.upload(dialog.getByLabelText('Choose file', { selector: 'input' }), upload);
    expect(await dialog.findByText(upload.name)).toBeVisible();
    await user.type(dialog.getByLabelText('Exclude'), 'US{Enter}');
    await select('URL');
    expect(dialog.getByLabelText('Source')).toHaveValue(url);
    await select('Paste');
    expect(dialog.getByLabelText('Content')).toHaveValue(proxy);
    await select('File');
    const filter = { include: [], exclude: ['US'] };
    expect(await dialog.findByText(emptyPreview, {}, { timeout: 2_000 })).toBeVisible();
    expect(client.previewSubscriptionSource).toHaveBeenLastCalledWith({ content, format: 'auto', filter }, expect.any(AbortSignal));
    await user.click(dialog.getByRole('button', { name: 'Save source' }));
    await waitFor(() => expect(client.createSubscriptionSource).toHaveBeenCalledWith({ content, filter, format: 'auto', kind: 'file', name: 'provider' }));
  });

  it('ignores a clipboard read that finishes after selecting another method', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient();
    const clipboard = deferred<string>();
    vi.spyOn(navigator.clipboard, 'readText').mockReturnValue(clipboard.promise);
    render(<TestRouter initialEntries={['/nodes#nodes-imported']}><ApiClientProvider client={client}><NodesPage /></ApiClientProvider></TestRouter>);
    await user.click(await screen.findByRole('button', { name: 'Add source' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add source' }));
    await user.click(dialog.getByRole('button', { name: 'Paste' }));
    await user.click(dialog.getByRole('radio', { name: 'File' }));
    await act(async () => clipboard.resolve(content));
    expect(dialog.getByRole('radio', { name: 'File' })).toBeChecked();
    await user.click(dialog.getByRole('radio', { name: 'Paste' }));
    expect(dialog.getByLabelText('Content')).toHaveValue('');
  });

  it('blocks saving the previous file during a read and ignores the result after changing methods', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient();
    render(<TestRouter initialEntries={['/nodes#nodes-imported']}><ApiClientProvider client={client}><NodesPage /></ApiClientProvider></TestRouter>);
    await user.click(await screen.findByRole('button', { name: 'Add source' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add source' }));
    await user.click(dialog.getByRole('radio', { name: 'File' }));
    const input = dialog.getByLabelText('Choose file', { selector: 'input' });
    await user.upload(input, new File([content], 'first.txt'));
    await dialog.findByText(emptyPreview, {}, { timeout: 2_000 });

    const pending = deferred<string>();
    const file = new File(['replacement'], 'second.txt');
    vi.spyOn(file, 'text').mockReturnValue(pending.promise);
    await user.upload(input, file);
    await user.click(dialog.getByRole('button', { name: 'Save source' }));
    expect(client.createSubscriptionSource).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('radio', { name: 'Paste' }));
    await act(async () => pending.resolve('replacement'));
    expect(dialog.getByRole('radio', { name: 'Paste' })).toBeChecked();
    await user.click(dialog.getByRole('radio', { name: 'File' }));
    expect(dialog.getByText('first.txt')).toBeVisible();
  });

  it('keeps a failed replacement separate until the previous file is explicitly restored', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient();
    render(<TestRouter initialEntries={['/nodes#nodes-imported']}><ApiClientProvider client={client}><NodesPage /></ApiClientProvider></TestRouter>);
    await user.click(await screen.findByRole('button', { name: 'Add source' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add source' }));
    await user.click(dialog.getByRole('radio', { name: 'File' }));
    const input = dialog.getByLabelText('Choose file', { selector: 'input' });
    await user.upload(input, new File([content], 'first.txt'));
    await dialog.findByText(emptyPreview, {}, { timeout: 2_000 });
    const broken = new File([], 'broken.txt');
    vi.spyOn(broken, 'text').mockRejectedValue(new Error('Read failed'));
    await user.upload(input, broken);
    expect(await dialog.findByText(/broken\.txt.*first\.txt/)).toBeVisible();
    expect(dialog.queryByText(emptyPreview)).not.toBeInTheDocument();
    await user.click(dialog.getByRole('radio', { name: 'Paste' }));
    expect(dialog.queryByText(/broken\.txt/)).not.toBeInTheDocument();
    await user.click(dialog.getByRole('radio', { name: 'File' }));
    const save = dialog.getByRole('button', { name: 'Save source' });
    expect(save).toBeDisabled();
    await user.type(dialog.getByLabelText('Name'), 'Files{Enter}');
    expect(client.createSubscriptionSource).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Keep previous content' }));
    await dialog.findByText(emptyPreview, {}, { timeout: 2_000 });
    await user.click(save);
    await waitFor(() => expect(client.createSubscriptionSource).toHaveBeenCalledWith(expect.objectContaining({ name: 'Files', content })));
  });

  it('saves a file source\'s settings and new content together at the version it was read', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient();
    render(<TestRouter initialEntries={['/nodes#nodes-imported']}><ApiClientProvider client={client}><NodesPage /></ApiClientProvider></TestRouter>);
    const source = testSubscriptionSources[0];
    await screen.findByText(source.name);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: source.name });
    await user.clear(within(dialog).getByLabelText('Name'));
    await user.type(within(dialog).getByLabelText('Name'), 'Renamed');
    const large = new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'large.txt');
    fireEvent.drop(within(dialog).getByLabelText('Content'), { dataTransfer: { files: [large] } });
    expect(await within(dialog).findByText(/large\.txt.*4 MiB.*Current content/)).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Save source' })).toBeDisabled();
    await user.click(within(dialog).getByLabelText('Content'));
    await user.paste(content);
    // The pasted text can be read back before it is saved.
    await user.click(within(dialog).getByRole('button', { name: 'View the content' }));
    expect(await screen.findByText('trojan://secret@us.example:443#US%2001')).toBeVisible();
    await user.keyboard('{Escape}');
    // New content is read before it is saved.
    expect(await within(dialog).findByText(emptyPreview, {}, { timeout: 2_000 })).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Save source' }));
    await waitFor(() => expect(client.updateSubscriptionSource).toHaveBeenCalledWith(
      source.id, { content, filter: source.filter, format: 'auto', name: 'Renamed' }, source.updated_at,
    ));
  });

  it('names a new source after its link, says why the link cannot be fetched and saves once a retry reads it', async () => {
    const user = userEvent.setup();
    const url = 'https://sub.example.com/api?token=demo';
    const client = createMockApiClient({
      previewSubscriptionSource: vi.fn()
        .mockRejectedValueOnce(new ApiRequestError('The source could not be fetched (http_status_404).', {
          code: 'subscription_source_fetch_failed', fields: { reason: 'http_status_404' }, status: 503,
        }))
        .mockResolvedValue({ format: 'share-links', items: [{ location: 'line 1', name: 'HK 01', protocol: 'vless', kept: true }] }),
    });
    render(<TestRouter initialEntries={['/nodes#nodes-imported']}><ApiClientProvider client={client}><NodesPage /></ApiClientProvider></TestRouter>);
    await screen.findByText(testSubscriptionSources[0].name);
    await user.click(screen.getAllByRole('button', { name: 'Add source' })[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Add source' });
    await waitFor(() => expect(within(dialog).getByRole('textbox', { name: 'Source' })).toHaveFocus());
    await user.paste(url);
    expect(within(dialog).getByLabelText('Name')).toHaveAttribute('placeholder', 'example.com');
    expect(await within(dialog).findByText('The link answered HTTP 404', {}, { timeout: 2_000 })).toBeVisible();
    // The preview already gives the reason. A failed read needs no second message.
    const feedback = vi.spyOn(toast, 'add');
    expect(within(dialog).getByRole('button', { name: 'Save source' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Save source' }));
    expect(feedback).not.toHaveBeenCalled();
    expect(client.createSubscriptionSource).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    expect(await within(dialog).findByText('1 of 1 nodes kept', {}, { timeout: 2_000 })).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Save source' }));
    await waitFor(() => expect(client.createSubscriptionSource).toHaveBeenCalledWith({
      filter: { exclude: [], include: [] }, format: 'auto', kind: 'url', name: 'example.com', refresh_minutes: 360, url,
    }));
  });

  it('moves a failed HTTP link to Paste only on request and protects a different draft', async () => {
    const user = userEvent.setup();
    const proxy = 'http://127.0.0.1:1080#A';
    const client = createMockApiClient({
      listSubscriptionSources: vi.fn().mockResolvedValue({ items: [{ ...testSubscriptionSources[0], name: 'Pasted source' }] }),
      previewSubscriptionSource: vi.fn().mockImplementation(async input => {
        if (input.url) throw new ApiRequestError('Rejected', { code: 'subscription_source_url_rejected', fields: { reason: 'invalid_url' }, status: 422 });
        return { items: [{ location: 'line 1', name: 'A', protocol: 'http', kept: false }] };
      }),
    });
    render(<TestRouter initialEntries={['/nodes#nodes-imported']}><ApiClientProvider client={client}><NodesPage /></ApiClientProvider></TestRouter>);
    await user.click(await screen.findByRole('button', { name: 'Add source' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add source' }));
    await user.click(dialog.getByRole('radio', { name: 'Paste' }));
    await user.type(dialog.getByLabelText('Content'), 'draft');
    await user.click(dialog.getByRole('radio', { name: 'URL' }));
    await user.click(dialog.getByLabelText('Source'));
    await user.paste(proxy);
    const convert = await dialog.findByRole('button', { name: 'Parse as node content' }, { timeout: 2_000 });
    await user.click(convert);
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(dialog.getByLabelText('Source')).toHaveValue(proxy);
    await user.click(convert);
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Replace content' }));
    expect(dialog.getByLabelText('Content')).toHaveValue(proxy);
    expect(await dialog.findByText('All nodes excluded (1). Check the filters', {}, { timeout: 2_000 })).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'View' }));
    expect(await screen.findByText('excluded')).toBeVisible();
    await user.keyboard('{Escape}');
    await user.click(dialog.getByRole('button', { name: 'Save source' }));
    await waitFor(() => expect(client.createSubscriptionSource).toHaveBeenCalledWith(expect.objectContaining({ content: proxy, kind: 'file', name: 'Pasted source 2' })));
  });

  it('offers the format list when the content\'s format is not recognized', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({
      previewSubscriptionSource: vi.fn().mockResolvedValue({ items: [], error: { code: 'unrecognized_format' } }),
    });
    render(<TestRouter initialEntries={['/nodes#nodes-imported']}><ApiClientProvider client={client}><NodesPage /></ApiClientProvider></TestRouter>);
    await screen.findByText(testSubscriptionSources[0].name);
    await user.click(screen.getAllByRole('button', { name: 'Add source' })[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Add source' });
    await waitFor(() => expect(within(dialog).getByRole('textbox', { name: 'Source' })).toHaveFocus());
    await user.paste('not a subscription');
    expect(await within(dialog).findByText('The content’s format is not recognized', {}, { timeout: 2_000 })).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Choose a format' }));
    expect(await screen.findByRole('option', { name: 'sing-box' })).toBeVisible();
  });

  it('splits typed rules into pills and marks the rule the server refuses', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({
      previewSubscriptionSource: vi.fn().mockRejectedValue(new ApiRequestError('filter.include[1]: invalid_regular_expression', {
        code: 'subscription_source_invalid', fields: { 'filter.include[1]': 'invalid_regular_expression' }, status: 422,
      })),
    });
    render(<TestRouter initialEntries={['/nodes#nodes-imported']}><ApiClientProvider client={client}><NodesPage /></ApiClientProvider></TestRouter>);
    await screen.findByText(testSubscriptionSources[0].name);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: testSubscriptionSources[0].name });
    const include = within(dialog).getByRole('textbox', { name: 'Include' });
    // A pattern keeps its spaces; a space elsewhere ends a rule.
    await user.type(include, 'HK /HK 0[[/ ');
    await waitFor(() => expect(client.previewSubscriptionSource).toHaveBeenLastCalledWith(
      { filter: { include: ['HK', '/HK 0[/'], exclude: [] }, source_id: testSubscriptionSources[0].id }, expect.any(AbortSignal),
    ), { timeout: 2_000 });
    expect(await within(dialog).findByText('/HK 0[/ in Include is not a valid regular expression')).toBeVisible();
    expect(include).toHaveAttribute('aria-invalid', 'true');
    await user.click(within(dialog).getByRole('button', { name: 'Remove rule /HK 0[/' }));
    expect(include).not.toHaveAttribute('aria-invalid');
  });

  it('deletes a source from its dialog after a confirmation that says its nodes leave the pool and the rules', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient();
    render(<TestRouter initialEntries={['/nodes#nodes-imported']}><ApiClientProvider client={client}><NodesPage /></ApiClientProvider></TestRouter>);
    await screen.findByText(testSubscriptionSources[0].name);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(within(await screen.findByRole('dialog', { name: testSubscriptionSources[0].name })).getByRole('button', { name: 'Delete source' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete source' });
    expect(dialog).toHaveTextContent('Its 2 nodes leave the pool and the rules.');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(client.deleteSubscriptionSource).toHaveBeenCalledWith(
      testSubscriptionSources[0].id, testSubscriptionSources[0].updated_at,
    ));
  });
});

import { EditorView } from '@codemirror/view';
import userEvent from '@testing-library/user-event';
import { toast } from '@shared/components/ui/toast-manager';
import { TooltipProvider } from '@shared/components/ui/tooltip';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import '@/i18n';
import { act, render, screen, waitFor, within } from '@testing-library/react';

import type { ApiClient, ConfigurationCompile, ConfigurationFile, ConfigurationSchemaContract } from '@/api/api-client';

import { ApiRequestError } from '@/api/api-client';
import { ApiClientProvider } from '@/api/api-client-context';
import { CurrentNodeContext } from '@/stores/current-node.store';
import { TestRouter as MemoryRouter } from '@/tests/test-router';
import { ConfigurationPage } from '@/pages/configuration-page/configuration-page';
import { configurationSchemaContract } from '@/tests/fixtures/configuration-schemas';
import { ConfigurationSessionProvider } from '@/stores/configuration-session-provider';
import {
  createMockApiClient,
  testArtifacts,
  testNode,
  testRevision,
  testStartupArtifact,
} from '@/tests/api/mock-api-client';

const toastAdd = vi.spyOn(toast, 'add');
const savedFile: ConfigurationFile = {
  revision: 1, content: testRevision.document_json, syntax_valid: true, canonical_revision_id: testRevision.id,
};

function editorView(element: HTMLElement) {
  return EditorView.findFromDOM(element)!;
}
function changeEditor(element: HTMLElement, text: string) {
  const view = editorView(element);
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }));
}

function renderPage(client: ApiClient, initialEntry = '/configuration') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ApiClientProvider client={client}>
        <TooltipProvider delay={0}>
          <CurrentNodeContext value={testNode}>
            <ConfigurationSessionProvider><ConfigurationPage /></ConfigurationSessionProvider>
          </CurrentNodeContext>
        </TooltipProvider>
      </ApiClientProvider>
    </MemoryRouter>,
  );
}

async function renderReadyPage(client: ApiClient) {
  const page = renderPage(client);
  await act(() => vi.dynamicImportSettled());
  await screen.findByRole('region', { name: 'Configuration', busy: false });
  return page;
}

async function createStructuredClient(overrides: Partial<ApiClient> = {}, exactVersion = '1.14.4') {
  const artifact = {
    ...testArtifacts.items[0], id: 'core_114', exact_version: exactVersion, reported_version: exactVersion,
  };
  return createMockApiClient({
    getConfigurationSchema: vi.fn().mockResolvedValue(configurationSchemaContract(exactVersion)),
    listCoreArtifacts: vi.fn().mockResolvedValue({ items: [artifact] }),
    ...overrides,
  });
}

beforeAll(async () => {
  // Keep the lazy JSON editor's first import out of interaction test timeouts.
  await import('@/pages/configuration-page/advanced-configuration-editor');
});

beforeEach(() => {
  toastAdd.mockClear();
});

describe('configurationPage', () => {
  it('submits a visual edit through the configuration save action', async () => {
    const user = userEvent.setup();
    const client = await createStructuredClient({
      getConfigurationFile: vi.fn().mockResolvedValue({ ...savedFile, content: '{"log":{"level":"info"}}' }),
    });
    await renderReadyPage(client);
    await user.click(screen.getByRole('combobox', { name: 'Log level' }));
    await user.click(await screen.findByRole('option', { name: 'debug' }));
    await user.click(screen.getByRole('button', { name: 'Save configuration' }));
    await waitFor(() => expect(client.saveConfigurationFile).toHaveBeenCalledOnce());
    expect(JSON.parse(client.saveConfigurationFile.mock.calls[0][0].content)).toEqual({ log: { level: 'debug' } });
    expect(client.checkConfigurationDraft).not.toHaveBeenCalled();
    expect(client.compileConfiguration).not.toHaveBeenCalled();
  });

  it('keeps a visual draft that breaks a schema limit unsaved and opens the problem', async () => {
    const user = userEvent.setup();
    const client = await createStructuredClient({
      getConfigurationFile: vi.fn().mockResolvedValue({
        ...savedFile,
        content: '{"log":{"level":"info"},"inbounds":[{"type":"mixed","tag":"local","listen_port":70000}]}',
      }),
    });
    await renderReadyPage(client);
    await user.click(screen.getByRole('combobox', { name: 'Log level' }));
    await user.click(await screen.findByRole('option', { name: 'debug' }));
    expect(screen.getByText('1 unsaved change')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Validate configuration' }));
    expect(client.checkConfigurationDraft).not.toHaveBeenCalled();
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Configuration validation failed', description: 'Listen port must be between 0 and 65535', type: 'error',
    }));
    await user.click(screen.getByRole('button', { name: 'Save configuration' }));
    expect(client.saveConfigurationFile).not.toHaveBeenCalled();
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Configuration was not saved', description: 'Listen port must be between 0 and 65535', type: 'error',
    }));
    // The refusal opens the inbound that holds the problem, which the status keeps in reach.
    await waitFor(() => expect(screen.getByRole('button', { name: /^local/ })).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Listen port must be between 0 and 65535' })).toBeVisible();
    const revert = screen.getByRole('button', { name: 'Revert changes' });
    await user.click(revert);
    expect(screen.queryByText('1 unsaved change')).not.toBeInTheDocument();
    expect(revert).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save configuration' })).toBeDisabled();
    expect(client.saveConfigurationFile).not.toHaveBeenCalled();
  });

  it('copies another node\'s saved configuration into the draft after showing what changes', async () => {
    const user = userEvent.setup();
    const other = { ...testNode, id: 'node_tokyo', name: 'jp-tokyo', hostname: 'tyo.example.net' };
    const client = await createStructuredClient({
      getConfigurationFile: vi.fn().mockResolvedValue({ ...savedFile, content: '{"log":{"level":"info"}}' }),
      listFleetNodes: vi.fn().mockResolvedValue({ items: [testNode, other] }),
    });
    const source = vi.fn().mockResolvedValue({ ...savedFile, content: '{"log":{"level":"warn"}}' });
    client.forNode.mockImplementation(id => ({
      ...client, getConfigurationFile: id === other.id ? source : client.getConfigurationFile,
    }));
    await renderReadyPage(client);
    await user.click(screen.getByRole('button', { name: 'Copy from node' }));
    await user.click(await screen.findByRole('option', { name: /jp-tokyo/ }));
    expect(await screen.findByText('Lines added: 1, removed: 1', {}, { timeout: 5000 })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Replace draft' }));
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ title: 'Draft replaced with the configuration of jp-tokyo' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('1 unsaved change')).toBeVisible();
    expect(client.saveConfigurationFile).not.toHaveBeenCalled();
  });

  it('opens Advanced JSON when the version list fails and keeps the draft open after recovery', async () => {
    const client = await createStructuredClient();
    client.listCoreArtifacts.mockRejectedValueOnce(new ApiRequestError('Node command failed', {
      code: 'core_artifact_list_failed', status: 503,
    }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage(client, '/configuration#configuration-visual/route');
      const select = screen.getByRole('combobox', { name: 'Configuration version' });
      const editor = await screen.findByLabelText('sing-box configuration JSON');
      expect(screen.getByRole('tab', { name: 'Visual editor' })).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByRole('tab', { name: 'Advanced JSON' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('button', { name: 'Validate configuration' })).toBeDisabled();
      expect(select).toBeDisabled();
      expect(select).toHaveTextContent('Unavailable');
      expect(select).toHaveAttribute('title', 'The node did not return a version list. Try refreshing in a moment.');
      expect(screen.queryByRole('button', { name: 'Refresh installed versions' })).not.toBeInTheDocument();
      expect(screen.queryByText('Node command failed')).not.toBeInTheDocument();
      changeEditor(editor, '{"log":{"level":"debug"}}');
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      await waitFor(() => expect(screen.getByRole('tab', { name: 'Visual editor' })).not.toHaveAttribute('aria-disabled', 'true'));
      expect(screen.getByLabelText('sing-box configuration JSON')).toBe(editor);
      expect(editorView(editor).state.doc.toString()).toBe('{"log":{"level":"debug"}}');
      expect(screen.getByRole('combobox', { name: 'Configuration version' })).toBe(select);
      expect(select).toBeEnabled();
      expect(select).toHaveTextContent('1.14.4');
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens Advanced JSON and allows saving when no core is installed', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient({
      listCoreArtifacts: vi.fn().mockResolvedValue({ items: [] }),
      getConfigurationFile: vi.fn().mockResolvedValue({ revision: 0, content: '{}', syntax_valid: true }),
    });
    renderPage(client);
    const editor = await screen.findByLabelText('sing-box configuration JSON');
    expect(screen.getByRole('tab', { name: 'Visual editor' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('tab', { name: 'Advanced JSON' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('combobox', { name: 'Configuration version' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Configuration version' })).toHaveTextContent('None');
    expect(screen.getByRole('button', { name: 'Validate configuration' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save configuration' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Revert changes' })).toBeDisabled();
    expect(client.getConfigurationSchema).not.toHaveBeenCalled();
    const tools = within(screen.getByRole('group', { name: 'File tools' }));
    await user.click(tools.getByRole('button', { name: 'Find / replace' }));
    expect(screen.getByRole('textbox', { name: 'Find' })).toHaveFocus();
    await user.keyboard('{Escape}');
    changeEditor(editor, '{"log":{"level":"debug"}}');
    await user.click(screen.getByRole('button', { name: 'Save configuration' }));
    await waitFor(() => expect(client.saveConfigurationFile).toHaveBeenCalledWith({
      revision: 0, content: '{"log":{"level":"debug"}}',
    }));
  });

  it.each(['file', 'schema'])(
    'keeps the workspace mounted without a JSON flash when %s loads first',
    async first => {
      const client = await createStructuredClient();
      const contract = await client.getConfigurationSchema('core_114');
      let finishFile!: (file: ConfigurationFile) => void;
      let finishSchema!: (schema: ConfigurationSchemaContract) => void;
      client.getConfigurationFile = vi.fn().mockReturnValue(new Promise<ConfigurationFile>(resolve => {
        finishFile = resolve;
      }));
      client.getConfigurationSchema = vi.fn().mockReturnValue(new Promise<ConfigurationSchemaContract>(resolve => {
        finishSchema = resolve;
      }));
      renderPage(client);
      await waitFor(() => expect(client.getConfigurationSchema).toHaveBeenCalled());
      const workspace = screen.getByRole('region', { name: 'Configuration' });
      const tabs = screen.getByRole('tablist', { name: 'Configuration sections' });
      const save = screen.getByRole('button', { name: 'Save configuration' });
      expect(workspace).toHaveAttribute('aria-busy', 'true');
      expect(save).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Validate configuration' })).toBeDisabled();

      await act(async () => first === 'file' ? finishFile(savedFile) : finishSchema(contract));
      expect(screen.getByRole('region', { name: 'Configuration' })).toBe(workspace);
      expect(screen.getByRole('tab', { name: 'Visual editor' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.queryByLabelText('sing-box configuration JSON')).not.toBeInTheDocument();

      await act(async () => first === 'file' ? finishSchema(contract) : finishFile(savedFile));
      await screen.findByRole('combobox', { name: 'Log level' });
      expect(screen.getByRole('region', { name: 'Configuration' })).toBe(workspace);
      expect(screen.getByRole('tablist', { name: 'Configuration sections' })).toBe(tabs);
      expect(screen.getByRole('button', { name: 'Save configuration' })).toBe(save);
      expect(workspace).toHaveAttribute('aria-busy', 'false');
      expect(screen.getByRole('tab', { name: 'Visual editor' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.queryByLabelText('sing-box configuration JSON')).not.toBeInTheDocument();
    },
  );

  it('preserves an explicit JSON choice while the schema is loading', async () => {
    const user = userEvent.setup();
    const client = await createStructuredClient();
    const contract = await client.getConfigurationSchema('core_114');
    let finishSchema!: (schema: ConfigurationSchemaContract) => void;
    client.getConfigurationSchema = vi.fn().mockReturnValue(new Promise<ConfigurationSchemaContract>(resolve => {
      finishSchema = resolve;
    }));
    renderPage(client);
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Advanced JSON' })).toBeEnabled());
    await user.click(screen.getByRole('tab', { name: 'Advanced JSON' }));
    const editor = await screen.findByLabelText('sing-box configuration JSON');
    await act(async () => finishSchema(contract));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Visual editor' })).toBeEnabled());
    expect(screen.getByRole('tab', { name: 'Advanced JSON' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('sing-box configuration JSON')).toBe(editor);
  });

  it('keeps raw editing and binary checks available after Schema verification fails', async () => {
    const user = userEvent.setup();
    const base = await createStructuredClient();
    const contract = await base.getConfigurationSchema('core_114');
    const client = await createStructuredClient({
      getConfigurationSchema: vi.fn().mockResolvedValue({ ...contract, exact_version: '1.14.5' }),
    });
    renderPage(client);
    expect(await screen.findByLabelText('sing-box configuration JSON')).toHaveAttribute('contenteditable', 'true');
    await waitFor(() => expect(client.getConfigurationSchema).toHaveBeenCalled());
    const visual = screen.getByRole('tab', { name: 'Visual editor' });
    expect(visual).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Validate configuration' })).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.hover(visual.parentElement!);
    expect(await screen.findByText(/^Visual editor unavailable\./)).toBeInTheDocument();
  });

  it('checks the exact JSON draft without saving it, even after a failed check', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient();
    client.checkConfigurationDraft.mockRejectedValueOnce(new ApiRequestError('Update required', {
      code: 'node_upgrade_required', status: 409,
    }));
    renderPage(client, '/configuration#configuration-advanced');
    const editor = await screen.findByLabelText('sing-box configuration JSON');
    const content = '{"log":{"level":"debug"},"future":9007199254740993}';
    changeEditor(editor, content);
    const validate = screen.getByRole('button', { name: 'Validate configuration' });
    await user.click(validate);
    await waitFor(() => expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({
      type: 'error', description: 'Update the node from Node profile and try again.',
    })));
    expect(client.checkConfigurationDraft).toHaveBeenCalledWith({ coreArtifactID: 'core_1', content }, expect.any(AbortSignal));
    await user.click(validate);
    await waitFor(() => expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' })));
    expect(editorView(editor).state.doc.toString()).toBe(content);
    expect(screen.getByRole('button', { name: 'Save configuration' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Revert changes' }));
    expect(editorView(editor).state.doc.toString()).toBe(savedFile.content);
    expect(client.saveConfigurationFile).not.toHaveBeenCalled();
    expect(client.compileConfiguration).not.toHaveBeenCalled();
  });

  it.each(['ready', 'failed'] as const)('shows a %s validation result without launching the core', async state => {
    const user = userEvent.setup();
    let finish!: (value: ConfigurationCompile) => void;
    const client = createMockApiClient({
      compileConfiguration: vi.fn(() => new Promise<ConfigurationCompile>(resolve => {
        finish = resolve;
      })),
    });
    renderPage(client, '/configuration#configuration-advanced');
    await screen.findByLabelText('sing-box configuration JSON');
    await user.click(screen.getByRole('button', { name: 'Validate configuration' }));
    expect(screen.getByLabelText('sing-box configuration JSON')).toHaveAttribute('contenteditable', 'false');
    expect(toastAdd).not.toHaveBeenCalled();
    await act(async () => finish({ support: { structured: true, exact_version: '1.13.19' }, artifact: { ...testStartupArtifact, state } }));
    await waitFor(() => expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({
      type: state === 'ready' ? 'success' : 'error',
    })));
    expect(screen.getByLabelText('sing-box configuration JSON')).toHaveAttribute('contenteditable', 'true');
    expect(client.startRuntime).not.toHaveBeenCalled();
    expect(client.restartRuntime).not.toHaveBeenCalled();
  });
});

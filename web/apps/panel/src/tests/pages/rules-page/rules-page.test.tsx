import type { UserEvent } from '@testing-library/user-event';

import { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { act, render, screen, waitFor, within } from '@testing-library/react';

import '@/i18n';
import { TestRouter } from '@/tests/test-router';
import { ApiRequestError } from '@/api/api-client';
import { RulesPage } from '@/pages/rules-page/rules-page';
import { ApiClientProvider } from '@/api/api-client-context';
import { createMockApiClient, testMetrics, testNode, testRouting, testRules } from '@/tests/api/mock-api-client';

function mount(client = createMockApiClient()) {
  render(<TestRouter initialEntries={['/rules']}><ApiClientProvider client={client}><RulesPage /></ApiClientProvider></TestRouter>);
  return client;
}

async function addRules(user: UserEvent, insert: string, action: string) {
  const adding = within(await screen.findByRole('dialog', { name: 'Add rules' }));
  const field = EditorView.findFromDOM(await adding.findByRole('textbox', { name: 'What to add, one a line' }))!;
  expect(field.contentDOM).toHaveFocus();
  act(() => field.dispatch({ changes: { from: 0, insert } }));
  await user.click(adding.getByRole('button', { name: action }));
}

async function openDeleteDialog(user: UserEvent, name: string) {
  await user.click(await screen.findByRole('button', { name: 'Delete' }));
  return within(await screen.findByRole('alertdialog', { name: `Delete rule set “${name}”?` }));
}

async function deleteCurrentSet(user: UserEvent, name: string) {
  const dialog = await openDeleteDialog(user, name);
  await user.click(dialog.getByRole('button', { name: 'Delete' }));
}

describe('rules page', () => {
  it('previews a new set, selects the unreadable row and imports only distinct items into a draft', async () => {
    const user = userEvent.setup();
    const client = mount();
    await user.click(await screen.findByRole('button', { name: 'New rule set' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Import rule text' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Import rule text' }));
    const name = dialog.getByRole('textbox', { name: 'Rule set name' });
    expect(name).toHaveValue('');
    expect(name).toHaveAttribute('placeholder', 'Imported rules');
    const field = EditorView.findFromDOM(await dialog.findByRole('textbox', { name: 'Rule text' }))!;
    expect(field.contentDOM).toHaveFocus();
    act(() => field.dispatch({ changes: { from: 0, insert: 'example.com example.org\nUNKNOWN,value\ngeosite:netflix\nexample.com' } }));
    expect(dialog.getByText('1 unreadable')).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Import 3 items' }));
    expect(field.state.sliceDoc(field.state.selection.main.from, field.state.selection.main.to)).toBe('UNKNOWN,value');

    act(() => field.dispatch(field.state.replaceSelection('# a comment')));
    await user.click(dialog.getByRole('button', { name: 'Import 3 items' }));
    expect(await screen.findByRole('region', { name: 'Imported rules' })).toBeVisible();
    expect(client.saveRules).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(client.saveRules).toHaveBeenCalledOnce());
    expect(vi.mocked(client.saveRules).mock.calls[0][0].sets.at(-1)?.lines).toEqual([
      { kind: 'list', value: 'geosite:netflix' },
      { kind: 'domain_suffix', value: 'example.com' },
      { kind: 'domain_suffix', value: 'example.org' },
    ]);
  });

  it('saves the whole library selection, follows the downloads and keeps other edits local', async () => {
    const user = userEvent.setup();
    const client = mount();
    await user.click(await screen.findByRole('button', { name: 'Remove netflix.com' }));
    const sources = ['geosite:telegram', 'geoip:telegram', 'geosite:github'];
    client.saveRules.mockImplementationOnce(async ({ sets }) => {
      const saved = {
        sets: sets.map((set, index) => ({ ...set, id: set.id ?? `rule_set_${index}` })),
        updated_at: '2026-08-26T08:00:00Z',
      };
      client.getRules.mockResolvedValue({
        ...saved,
        lists: [
          ...testRules.lists,
          ...sources.map(source => ({ source, entry_count: 1, fetched_at: saved.updated_at })),
        ],
      });
      return { ...saved, lists: [...testRules.lists, ...sources.map(source => ({ source, entry_count: 0 }))] };
    });
    client.getRuleListEntries.mockImplementation(async source => ({
      source, lines: [{ kind: 'domain', value: `${source.split(':')[1]}.example` }],
    }));
    await user.click(screen.getByRole('button', { name: 'New rule set' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Add from the library' }));
    const library = await screen.findByRole('dialog', { name: 'Add from the library' });
    const search = within(library).getByRole('searchbox');
    await user.type(search, 'geoip:telegram');
    await user.click(within(library).getByRole('checkbox', { name: 'Telegram' }));
    await user.clear(search);
    await user.type(search, 'github');
    expect(within(library).queryByRole('checkbox', { name: 'Telegram' })).not.toBeInTheDocument();
    await user.click(within(library).getByRole('checkbox', { name: 'GitHub' }));
    await user.click(within(library).getByRole('button', { name: 'Add 2' }));
    const pane = within(await screen.findByRole('region', { name: 'GitHub' }));
    expect(client.saveRules).toHaveBeenCalledWith({ sets: [
      ...testRules.sets,
      { name: 'Telegram', icon: 'telegram', lines: [{ kind: 'list', value: 'geosite:telegram' }, { kind: 'list', value: 'geoip:telegram' }] },
      { name: 'GitHub', icon: 'github', lines: [{ kind: 'list', value: 'geosite:github' }] },
    ] }, testRules.updated_at);
    expect(pane.getByText('Reading the subscribed lists')).toBeVisible();
    expect(await pane.findByText('github.example', {}, { timeout: 3000 })).toBeVisible();
    expect(client.refreshRuleLists).not.toHaveBeenCalled();
    expect(client.saveRules).toHaveBeenCalledOnce();
    for (const source of sources) {
      expect(client.getRuleListEntries).toHaveBeenCalledWith(source, expect.any(AbortSignal));
    }
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    for (const heading of ['Type', 'Entry', 'Overlap', 'Source']) {
      expect(pane.getByText(heading)).toBeVisible();
    }
    await user.click(pane.getByRole('tab', { name: /^Sources\s*1$/ }));
    expect(pane.getByText('Add the first rule')).toBeVisible();
    await user.click(pane.getByRole('button', { name: 'Add custom rules' }));
    await addRules(user, 'gist.example.com\ngeosite:github\ngeoip:github', 'Add 2 items');
    expect(await screen.findByRole('tab', { name: /^Sources\s*3$/, selected: true })).toBeVisible();
    expect(screen.getByText('Saved with the rules')).toBeVisible();
    expect(screen.getByText('geoip:github')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
    expect(screen.getByRole('button', { name: /^GitHub/, current: true })).toBeVisible();
    const [input, version] = client.saveRules.mock.calls[1];
    expect(version).toBe('2026-08-26T08:00:00Z');
    expect(input.sets.map(set => set.name)).toEqual(['Streaming', 'Direct', 'Telegram', 'GitHub']);
    expect(input.sets[3].id).toBe('rule_set_3');
    expect(input.sets[3].lines).toEqual([
      { kind: 'list', value: 'geosite:github' },
      { kind: 'list', value: 'geoip:github' },
      { kind: 'domain_suffix', value: 'gist.example.com' },
    ]);

    await user.click(screen.getByRole('button', { name: /^Streaming/ }));
    expect(screen.getByRole('button', { name: 'Revert changes' })).toBeEnabled();
  });

  it('refreshes all lists from the rail even with a custom-only set open, including a failed first download', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient();
    const source = 'geosite:github';
    client.getRules.mockResolvedValue({
      ...testRules,
      sets: [...testRules.sets, { id: 'github', icon: 'github', name: 'GitHub', lines: [{ kind: 'list', value: source }] }],
      lists: [...testRules.lists, { source, entry_count: 0, last_error: 'http_status_502' }],
    });
    const fetched_at = '2026-08-26T09:00:00Z';
    client.refreshRuleLists.mockResolvedValue([source, 'geosite:netflix'].map(source => ({ source, entry_count: 1, fetched_at })));
    mount(client);
    await user.click(await screen.findByRole('button', { name: /^GitHub/ }));
    expect(await screen.findByText('Download failed · The server answered 502')).toBeVisible();
    await user.click(screen.getByRole('button', { name: /^Direct/ }));
    client.getRuleListEntries.mockClear().mockImplementation(async source => ({
      source, fetched_at, lines: [{ kind: 'domain', value: source === 'geosite:github' ? 'github.com' : 'updated.example' }],
    }));
    await user.click(screen.getByRole('button', { name: /Update 2 lists across all rule sets/ }));
    expect(client.refreshRuleLists).toHaveBeenCalledWith([]);
    await waitFor(() => expect(client.getRuleListEntries).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: /^Direct/, current: true })).toBeVisible();
    await user.click(screen.getByRole('button', { name: /^GitHub/ }));
    expect(await screen.findByText('github.com')).toBeVisible();
    await user.click(screen.getByRole('button', { name: /^Streaming/ }));
    expect(await screen.findByText('updated.example')).toBeVisible();
  });

  it('locates a source and clears filters after adding a rule or requesting all entries', async () => {
    const user = userEvent.setup();
    mount();
    const entry = (await screen.findByText('nflxvideo.net')).closest('li')!;
    await user.click(within(entry).getByRole('button', { name: 'Go to source geosite:netflix' }));
    const source = screen.getByRole('button', { name: 'Show the entries of geosite:netflix' });
    expect(source.closest('li')).toHaveAttribute('aria-current', 'true');
    await user.click(source);
    expect(await screen.findByText('nflxvideo.net')).toBeVisible();
    expect(screen.getByRole('tab', { name: /^Entries\s*3$/, selected: true })).toBeVisible();
    expect(screen.getByText('2 / 3')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Remove netflix.com' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add rules' }));
    await addRules(user, 'sample.example.com', 'Add 1 item');
    expect(await within(screen.getByRole('list', { name: 'Entries' })).findByText('sample.example.com')).toBeVisible();
    await user.click(screen.getByRole('tab', { name: /^Sources/ }));
    expect(screen.getByRole('button', { name: 'Show the entries of geosite:netflix' }).closest('li')).not.toHaveAttribute('aria-current');
    await user.click(screen.getByRole('button', { name: 'Show the entries of Custom rules' }));
    expect(screen.getByRole('tab', { name: /^Entries\s*4$/, selected: true })).toBeVisible();
    expect(screen.getByText('2 / 4')).toBeVisible();
    expect(screen.queryByText('nflxvideo.net')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('nflxvideo.net')).toBeVisible();
  });

  it.each([
    ['geosite:netflix', /^Remove netflix\.com$/, 2],
    ['Custom rules', /^Direct/, 1],
  ] as const)('opens all entries without filtering when %s is the only source', async (source, action, count) => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: action }));
    await user.click(screen.getByRole('tab', { name: /^Sources\s*1$/ }));
    await user.click(screen.getByRole('button', { name: `Show the entries of ${source}` }));
    expect(screen.getByRole('tab', { name: /^Entries/, selected: true })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Source\b/ })).not.toBeInTheDocument();
    expect(screen.queryByText(`${count} / ${count}`)).not.toBeInTheDocument();
  });

  it('toggles repeated entries and clears the selected source when its last rule is removed', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'Overlap', pressed: false }));
    expect(screen.getByText('2 / 3')).toBeVisible();
    expect(screen.queryByText('nflxvideo.net')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Overlap', pressed: true }));
    expect(screen.getByText('nflxvideo.net')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Source' }));
    await user.click(await screen.findByRole('menuitemradio', { name: /^Custom rules\s*1$/ }));
    expect(screen.getByText('1 / 3')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Remove netflix.com' }));
    expect(await screen.findByText('nflxvideo.net')).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Go to source geosite:netflix' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Overlap' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
  });

  it('combines the type filter with entry search', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: 'Add rules' }));
    await addRules(user, 'DOMAIN,stream.nflxvideo.net', 'Add 1 item');
    await user.click(await screen.findByRole('button', { name: 'Type' }));
    await user.click(await screen.findByRole('menuitemradio', { name: /^Suffix\s*3$/ }));
    const pane = within(screen.getByRole('region', { name: 'Streaming' }));
    await user.type(pane.getByRole('searchbox'), 'video');
    expect(pane.getByText('1 / 4')).toBeVisible();
    expect(pane.getByText('nflxvideo.net')).toBeVisible();
    await user.click(pane.getByRole('button', { name: 'Clear filters' }));
    expect(pane.getByText('stream.nflxvideo.net')).toBeVisible();
  });

  it('cancels or drafts an inline edit and opens the resulting overlap in its other set', async () => {
    const user = userEvent.setup();
    const client = mount();
    await user.click(await screen.findByRole('button', { name: /^Direct/ }));
    await user.dblClick(screen.getByText('cn'));
    await user.type(screen.getByRole('textbox', { name: 'Edit cn' }), 'test{Escape}');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Edit cn' }));
    const field = screen.getByRole('textbox', { name: 'Edit cn' });
    await user.clear(field);
    await user.type(field, 'nflxvideo.net{Enter}');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    await user.click(await screen.findByRole('button', { name: 'Overlap' }));
    expect(within(screen.getByRole('list', { name: 'Entries' })).getByText('Custom rules')).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Show overlap in Streaming' }));
    const pane = within(screen.getByRole('region', { name: 'Streaming' }));
    expect(pane.getByText('nflxvideo.net').closest('li')).toHaveAttribute('aria-current', 'true');
    expect(pane.queryByRole('button', { name: 'Edit nflxvideo.net' })).not.toBeInTheDocument();
    expect(client.saveRules).not.toHaveBeenCalled();
  });

  it('keeps definitions separate and protects an unreadable edit until reverted', async () => {
    const user = userEvent.setup();
    mount();
    const editor = () => EditorView.findFromDOM(screen.getByRole('textbox', { name: /^Rule text of/ }))!;
    await user.click(await screen.findByRole('tab', { name: 'Rule definition' }));
    expect(screen.getByText('1 subscription · 1 custom rule')).toBeVisible();
    await screen.findByRole('textbox', { name: /^Rule text of/ });
    const initial = editor().state.doc.toString();
    expect(initial).toBe('DOMAIN-SUFFIX,netflix.com\nRULE-SET,geosite:netflix');
    act(() => editor().dispatch({ changes: { from: 0, insert: 'DOMAIN,new.example.com\n' } }));
    await user.click(screen.getByRole('button', { name: /^Direct/ }));
    expect(editor().state.doc.toString()).toBe('DOMAIN-SUFFIX,cn');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    act(() => editor().dispatch({ changes: { from: 0, insert: 'DOMAIN,direct.example.com\n' } }));
    await user.click(screen.getByRole('button', { name: /^Streaming/ }));
    expect(editor().state.doc.toString()).toContain('DOMAIN,new.example.com');
    act(() => editor().dispatch({ changes: { from: 0, insert: 'DOMAIN,?\n' } }));
    await user.click(screen.getByRole('button', { name: /^Direct/ }));
    expect(editor().state.doc.toString()).toContain('DOMAIN,?');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Revert changes' }));
    expect(editor().state.doc.toString()).toBe(initial);
    await user.click(screen.getByRole('button', { name: /^Direct/ }));
    expect(editor().state.doc.toString()).toContain('DOMAIN,direct.example.com');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('keeps the current draft on cancel and deletes the last set on confirmation', async () => {
    const user = userEvent.setup();
    const client = mount(createMockApiClient({
      getRules: async () => ({ ...testRules, sets: testRules.sets.slice(1), lists: [] }),
    }));
    await user.click(await screen.findByRole('button', { name: 'Add rules' }));
    await addRules(user, 'draft.example.com', 'Add 1 item');
    const dialog = await openDeleteDialog(user, 'Direct');
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('button', { name: /^Direct/, current: true })).toBeVisible();
    expect(screen.getByText('draft.example.com')).toBeVisible();
    expect(client.saveRules).not.toHaveBeenCalled();

    await deleteCurrentSet(user, 'Direct');
    expect(await screen.findByText('No rule sets yet')).toBeVisible();
    expect(client.saveRules).toHaveBeenCalledWith({ sets: [] }, testRules.updated_at);

    expect(screen.getByRole('searchbox', { name: /across rule sets/ })).toBeVisible();
    const rail = within(screen.getByRole('navigation', { name: 'Rule sets' }));
    await user.click(rail.getByRole('button', { name: 'New rule set' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Blank rule set' }));
    expect(await screen.findByRole('textbox', { name: 'Rule set name' })).toHaveFocus();
    expect(rail.getByRole('button', { name: 'New rule set' })).toBeVisible();
    expect(screen.queryByText('No rule sets yet')).not.toBeInTheDocument();
  });

  it('discards an unsaved duplicate only after confirmation without writing the list', async () => {
    const user = userEvent.setup();
    const client = mount();
    await user.click(await screen.findByRole('button', { name: 'Duplicate' }));
    await deleteCurrentSet(user, 'Streaming copy');
    expect(await screen.findByRole('region', { name: 'Direct' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Streaming copy/ })).not.toBeInTheDocument();
    expect(client.saveRules).not.toHaveBeenCalled();
  });

  it('names a set only through its rename line: a taken name stays open, Escape restores and Enter keeps', async () => {
    const user = userEvent.setup();
    const client = mount();
    await screen.findByRole('button', { name: /^Streaming/ });
    await user.click(screen.getByRole('button', { name: 'New rule set' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Blank rule set' }));
    // A blank set opens with its name ready to type.
    const line = await screen.findByRole('textbox', { name: 'Rule set name' });
    expect(line).toHaveFocus();
    await user.clear(line);
    await user.type(line, 'direct{Enter}');
    expect(line).toHaveAttribute('aria-invalid', 'true');
    await user.clear(line);
    await user.type(line, 'Ads{Enter}');
    const pane = await screen.findByRole('region', { name: 'Ads' });
    expect(within(pane).queryByRole('textbox', { name: 'Rule set name' })).not.toBeInTheDocument();
    expect(within(pane).getByRole('tab', { name: /^Sources\s*0$/ })).toBeVisible();

    await user.click(within(pane).getByRole('button', { name: 'Rename' }));
    await user.type(within(pane).getByRole('textbox', { name: 'Rule set name' }), ' and trackers{Escape}');
    expect(within(pane).getByRole('button', { name: 'Rename' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(client.saveRules).toHaveBeenCalledOnce());
    expect(vi.mocked(client.saveRules).mock.calls[0][0].sets.map(set => set.name)).toEqual(['Streaming', 'Direct', 'Ads']);
  });

  it('names affected TUN hosts in the delete dialog and keeps other drafts separate', async () => {
    const user = userEvent.setup();
    const client = mount(createMockApiClient({
      getFleetStatus: async () => ({
        items: [
          { node: { ...testNode, host_tun: true }, metrics: testMetrics },
          { node: { ...testNode, id: 'other', name: 'unrelated', host_tun: true }, metrics: testMetrics },
        ],
      }),
      getRouting: async () => ({
        ...testRouting,
        groups: [{ id: 'group_a', name: 'A', kind: 'fleet', members: [testNode.id], mode: 'select' }],
        tables: [
          { unit: 'client', lines: [], rest: 'other' },
          { unit: 'group_a', lines: [], rest: 'exit' },
          { unit: 'exit', lines: [{ target: 'reject', sets: ['rule_set_direct'] }], rest: 'direct' },
        ],
      }),
    }));
    await user.click(await screen.findByRole('button', { name: 'Remove netflix.com' }));
    await user.click(screen.getByRole('button', { name: /^Direct/ }));

    // The clean set's footer stays idle, but navigating away still protects the other draft.
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Show route' }));
    const leaving = within(await screen.findByRole('alertdialog'));
    expect(leaving.getByRole('button', { name: 'Discard changes' })).toBeVisible();
    await user.click(leaving.getByRole('button', { name: 'Cancel' }));

    const dialog = await openDeleteDialog(user, 'Direct');
    expect(dialog.getByText(testNode.name)).toBeVisible();
    expect(dialog.queryByText('unrelated')).not.toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('region', { name: 'Streaming' })).toBeVisible();
    expect(client.saveRules).toHaveBeenNthCalledWith(1, { sets: [testRules.sets[0]] }, testRules.updated_at);

    await user.click(screen.getByRole('button', { name: 'Save' }));
    const saved = await client.saveRules.mock.results[0].value;
    const streaming = { ...testRules.sets[0], lines: [{ kind: 'list', value: 'geosite:netflix' }] };
    await waitFor(() => expect(client.saveRules).toHaveBeenNthCalledWith(2, { sets: [streaming] }, saved.updated_at));
  });

  it('retries the current deletion on the latest version without overwriting another set', async () => {
    const user = userEvent.setup();
    const external = { ...testRules.sets[0], name: 'Updated elsewhere' };
    const latest = { ...testRules, sets: [external, testRules.sets[1]], updated_at: '2026-08-26T08:00:00Z' };
    const client = createMockApiClient();
    client.saveRules.mockRejectedValueOnce(new ApiRequestError('stale', { status: 412, code: 'precondition_failed' }));
    client.getRules.mockResolvedValueOnce(testRules).mockResolvedValue(latest);
    mount(client);
    await user.click(await screen.findByRole('button', { name: /^Direct/ }));
    await deleteCurrentSet(user, 'Direct');
    expect(await screen.findByRole('button', { name: /^Updated elsewhere/ })).toBeVisible();
    expect(client.saveRules).toHaveBeenCalledOnce();
    await deleteCurrentSet(user, 'Direct');
    await waitFor(() => expect(client.saveRules).toHaveBeenNthCalledWith(2, { sets: [external] }, latest.updated_at));
  });

  it('counts all keyword matches while showing only the first three in source order', async () => {
    const user = userEvent.setup();
    const client = createMockApiClient();
    client.getRuleListEntries.mockImplementation(async source => ({
      source,
      lines: ['b.netflix.com', 'a.netflix.com', 'c.netflix.com'].map(value => ({ kind: 'domain', value })),
    }));
    mount(client);
    await screen.findByText('c.netflix.com');
    await user.type(screen.getByRole('searchbox', { name: 'Find a domain, IP or keyword across rule sets' }), 'netflix');
    expect(await screen.findByText('Streaming · 4 entries')).toBeVisible();
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    expect(options[0]).toHaveTextContent('netflix.com');
    expect(options[1]).toHaveTextContent('b.netflix.com');
    expect(options[2]).toHaveTextContent('a.netflix.com');
  });

  it('keeps the sources view across sets until a search opens and highlights a matching entry', async () => {
    const user = userEvent.setup();
    const client = mount();
    await user.click(await screen.findByRole('tab', { name: /^Sources/ }));
    await user.click(screen.getByRole('button', { name: /^Direct/ }));
    expect(screen.getByRole('tab', { name: /^Sources\s*1$/, selected: true })).toBeVisible();
    await waitFor(() => expect(client.getRuleListEntries).toHaveBeenCalledWith('geosite:netflix', expect.any(AbortSignal)));
    await user.type(screen.getByRole('searchbox', { name: 'Find a domain, IP or keyword across rule sets' }), 'www.nflxvideo.net');
    expect(await screen.findByText('Streaming · 1 match')).toBeVisible();
    await user.click(screen.getByRole('option', { name: /^nflxvideo\.net/ }));
    const pane = screen.getByRole('region', { name: 'Streaming' });
    await waitFor(() => expect(within(pane).getByText('nflxvideo.net').closest('li')).toHaveAttribute('aria-current', 'true'));
  });
});

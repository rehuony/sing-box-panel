import { createPortal } from 'react-dom';
import { EditorView } from '@codemirror/view';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { Button } from '@shared/components/ui/button';
import { toast } from '@shared/components/ui/toast-manager';
import { openSearchPanel, search } from '@codemirror/search';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { ChevronUp, Copy, PanelLeft, Route, Search, SlidersHorizontal } from 'lucide-react';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@shared/components/ui/popover';

import type { IssueItem } from '@/components/issue-list';
import type { SubscriptionClient, SubscriptionPreviewDiagnostic } from '@/api/api-client';

import { IssueList } from '@/components/issue-list';
import { subscriptionClients } from '@/api/api-client';
import { useApiClient } from '@/api/api-client-context';
import { RegionError } from '@/components/region-state';
import { usePageVisible } from '@/hooks/use-page-visible';
import { usePhoneLayout } from '@/hooks/use-phone-layout';
import { ToolbarActions } from '@/components/workspace-toolbar';
import { describeRequestError } from '@/components/error-notice';
import { CardToolbar, StripAction, StripDivider } from '@/components/title-strip';
import { SubscriptionContentState } from '@/components/subscription-content-state';
import { CodeEditor, EditorSearchPanel, SearchPanelHost } from '@/components/code-editor';

import type { DocumentSection } from './subscription-document';

import { SubscriptionOutline } from './subscription-outline';
import { SubscriptionSettingsDialog } from './subscription-settings-dialog';
import { documentSections, loon, revealSection, routingSection, trackSection } from './subscription-document';

const languages = { 'sing-box': 'json', 'mihomo': 'yaml', 'loon': 'plain' } as const;

/** Group omitted nodes by reason and show their protocol alongside the name. */
function PreviewIssues({ diagnostics }: { diagnostics: SubscriptionPreviewDiagnostic[] }) {
  const { i18n, t } = useTranslation();
  const byReason = new Map<string, IssueItem[]>();
  diagnostics.forEach((item, index) => {
    const reason = item.reason ?? item.code;
    const items = byReason.get(reason) ?? [];
    items.push({
      key: `${index}`,
      name: item.node_name ?? t('subscriptions.profile.unknownNode'),
      detail: item.node_type,
    });
    byReason.set(reason, items);
  });
  const groups = [...byReason].sort(([, a], [, b]) => b.length - a.length).map(([reason, items]) => ({
    key: reason,
    title: i18n.exists(`subscriptions.issues.${reason}`) ? t(`subscriptions.issues.${reason}`) : t('subscriptions.issues.unknown', { code: reason }),
    items,
  }));
  const label = t('subscriptions.profile.left', { count: diagnostics.length });
  return (
    <Popover>
      <PopoverTrigger render={<Button className='flex-none text-[var(--color-warning-text)]' size='sm' variant='flat' />}>
        {label}
        <ChevronUp aria-hidden='true' data-icon='inline-end' />
      </PopoverTrigger>
      <PopoverContent align='start' className='max-h-[min(22.5rem,var(--available-height))] w-[min(22.5rem,calc(100vw-2rem),var(--available-width))] gap-0 overflow-hidden p-0' side='top'>
        <PopoverTitle className='sr-only'>{label}</PopoverTitle>
        <ScrollArea><IssueList groups={groups} /></ScrollArea>
      </PopoverContent>
    </Popover>
  );
}

/** The saved Network client table rendered for the selected subscription client. */
export function SubscriptionProfilePanel({ active = true, toolbarTarget }: {
  active?: boolean;
  toolbarTarget?: HTMLElement | null;
}) {
  const { t } = useTranslation();
  const client = useApiClient();
  const [settings, setSettings] = useState(false);
  const phone = usePhoneLayout();
  const [outlineOpen, setOutlineOpen] = useState(true);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [current, setCurrent] = useState<DocumentSection>();
  const editorRef = useRef<EditorView | null>(null);
  const [panel, setPanel] = useState<SearchPanelHost | null>(null);
  const [previewClient, setPreviewClient] = useState<SubscriptionClient>('sing-box');
  const visible = usePageVisible();
  const preview = useQuery({
    queryKey: ['preview', previewClient],
    queryFn: ({ signal }) => client.previewSubscription(previewClient, signal),
    enabled: active && visible,
    staleTime: 5_000,
  });
  const content = preview.data?.content;
  const sections = useMemo(() => content ? documentSections(previewClient, content) : [], [content, previewClient]);
  const rules = routingSection(previewClient, sections);
  const extensions = useMemo(() => [
    EditorView.theme({
      '&.cm-editor': { backgroundColor: 'transparent' },
      // The sticky gutter must cover code scrolling underneath it.
      '&.cm-editor .cm-gutters, &.cm-editor .cm-activeLineGutter': { backgroundColor: 'var(--color-surface)' },
      '&:not(.cm-focused) .cm-activeLine': { backgroundColor: 'transparent' },
      '&.cm-editor .cm-panels.cm-panels-top': { top: '8px' },
    }),
    trackSection(sections, setCurrent),
    search({
      top: true,
      literal: true,
      createPanel: view => new SearchPanelHost(view, setPanel, () => setPanel(null)),
    }),
    previewClient === 'loon' ? loon : [],
  ], [previewClient, sections]);
  // Inbound diagnostics cover the whole fleet, including nodes outside this client’s routes.
  const omitted = preview.data?.diagnostics.filter(item => item.collection !== 'inbounds') ?? [];

  function jump(section: DocumentSection) {
    setPopoverOpen(false);
    if (editorRef.current) revealSection(editorRef.current, section);
  }

  const outline = sections.length > 0 && (
    <SubscriptionOutline
      client={previewClient}
      current={current && sections.includes(current) ? current : sections[0]}
      onJump={jump}
      sections={sections}
    />
  );

  async function copyPreview() {
    if (!preview.data) return;
    try {
      await navigator.clipboard.writeText(preview.data.content);
      toast.add({ title: t('subscriptions.profile.copied'), type: 'success' });
    } catch (reason) {
      toast.add({ title: t('subscriptions.profile.copyFailed'), description: describeRequestError(reason), type: 'error' });
    }
  }

  return (
    <section aria-label={t('subscriptions.profile.preview')} className='flex h-full min-w-0 flex-col'>
      <ToolbarActions active={active} target={toolbarTarget}>
        <StripAction
          icon={<SlidersHorizontal aria-hidden='true' data-icon='inline-start' />}
          label={t('subscriptions.profile.settings')}
          onClick={() => setSettings(true)}
        />
      </ToolbarActions>
      <CardToolbar className='min-h-11 flex-nowrap border-[var(--color-border-strong)] px-2 max-sm:gap-x-1 max-sm:px-1'>
        {phone
          ? (
              <Popover onOpenChange={setPopoverOpen} open={popoverOpen}>
                <PopoverTrigger
                  aria-label={t('subscriptions.profile.outline')}
                  disabled={!outline}
                  render={<Button size='icon-sm' variant='flat' />}
                >
                  <PanelLeft aria-hidden='true' />
                </PopoverTrigger>
                <PopoverContent align='start' className='max-h-[var(--available-height)] w-56 overflow-hidden p-0' finalFocus={() => !editorRef.current?.hasFocus}>
                  <PopoverTitle className='sr-only'>{t('subscriptions.profile.outline')}</PopoverTitle>
                  {outline}
                </PopoverContent>
              </Popover>
            )
          : (
              <StripAction
                aria-expanded={outlineOpen && !!outline}
                className='w-(--control-height-sm) px-0'
                disabled={!outline}
                icon={<PanelLeft aria-hidden='true' data-icon='inline-start' />}
                label={t('subscriptions.profile.outline')}
                labelClassName='sr-only'
                onClick={() => setOutlineOpen(open => !open)}
              />
            )}
        <StripDivider className='max-sm:hidden' />
        <Tabs className='min-w-0' onValueChange={next => setPreviewClient(next as SubscriptionClient)} value={previewClient}>
          <TabsList aria-label={t('subscriptions.profile.client')} className='max-w-full justify-start overflow-x-auto [scrollbar-width:none]' variant='pill'>
            {subscriptionClients.map(each => (
              <TabsTrigger className='flex-none max-[370px]:px-1! max-sm:pointer-coarse:px-1!' key={each} value={each}>{each}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className='ms-auto flex items-center gap-1 max-sm:gap-0'>
          <StripAction
            disabled={!preview.data}
            icon={<Search aria-hidden='true' data-icon='inline-start' />}
            label={t('configuration.advanced.find')}
            onClick={() => editorRef.current && openSearchPanel(editorRef.current)}
          />
          <StripAction
            className='max-sm:hidden'
            disabled={!rules}
            icon={<Route aria-hidden='true' data-icon='inline-start' />}
            label={t('subscriptions.profile.routing')}
            onClick={() => rules && jump(rules)}
          />
          <StripAction
            disabled={!preview.data}
            icon={<Copy aria-hidden='true' data-icon='inline-start' />}
            label={t('subscriptions.profile.copy')}
            onClick={() => void copyPreview()}
          />
        </div>
      </CardToolbar>
      {preview.data
        ? (
            <div className='flex min-h-0 flex-1'>
              {!phone && outlineOpen && outline}
              <div className='min-w-0 flex-1'>
                <CodeEditor
                  extensions={extensions}
                  key={previewClient}
                  label={previewClient}
                  language={languages[previewClient]}
                  ref={editorRef}
                  value={preview.data.content}
                />
              </div>
            </div>
          )
        : preview.isPending
          ? <SubscriptionContentState loading />
          : <RegionError className='flex-1' error={preview.error} reload={() => void preview.refetch()} title={t('subscriptions.profile.previewFailed')} />}
      {omitted.length > 0 && (
        <div className='flex items-center border-t border-[var(--color-border-strong)] px-2 py-1'>
          <PreviewIssues diagnostics={omitted} />
        </div>
      )}
      {panel && createPortal(<EditorSearchPanel findOnly host={panel} />, panel.dom)}
      <SubscriptionSettingsDialog open={settings} onClose={() => setSettings(false)} />
    </section>
  );
}

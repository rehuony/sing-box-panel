import { createPortal } from 'react-dom';
import { search } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@shared/components/ui/button';
import { toast } from '@shared/components/ui/toast-manager';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { Copy, PanelLeft, SlidersHorizontal, TriangleAlert } from 'lucide-react';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@shared/components/ui/popover';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@shared/components/ui/select';

import type { IssueItem } from '@/components/issue-list';
import type { SubscriptionClient, SubscriptionPreviewDiagnostic } from '@/api/api-client';

import { IssueList } from '@/components/issue-list';
import { IconAction } from '@/components/icon-action';
import { subscriptionClients } from '@/api/api-client';
import { useApiClient } from '@/api/api-client-context';
import { RegionError } from '@/components/region-state';
import { usePageVisible } from '@/hooks/use-page-visible';
import { usePhoneLayout } from '@/hooks/use-phone-layout';
import { ToolbarActions } from '@/components/workspace-toolbar';
import { describeRequestError } from '@/components/error-notice';
import { CardToolbar, StripDivider } from '@/components/title-strip';
import { SubscriptionContentState } from '@/components/subscription-content-state';
import { CodeEditor, EditorSearchPanel, SearchPanelHost } from '@/components/code-editor';

import type { DocumentSection } from './subscription-document';

import { SubscriptionOutline } from './subscription-outline';
import { SubscriptionFileTools } from './subscription-file-tools';
import { SubscriptionSettingsDialog } from './subscription-settings-dialog';
import { documentSections, documentTheme, loon, rememberDocument, rememberSearch, restoreDocument, revealSection, trackSection } from './subscription-document';

const languages = { 'sing-box': 'json', 'mihomo': 'yaml', 'loon': 'plain' } as const;
const clientNames = { 'sing-box': 'sing-box', 'mihomo': 'Mihomo', 'loon': 'Loon' };
const clientOptions = subscriptionClients.map(value => ({ value, label: clientNames[value] }));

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
      <PopoverTrigger aria-label={label} render={<Button className='gap-1.5 px-2 text-[var(--color-warning-text)] max-sm:gap-1 max-sm:px-1' size='sm' variant='flat' />}>
        <TriangleAlert aria-hidden='true' />
        <span className='max-md:hidden'>{label}</span>
        <span className='tabular-nums md:hidden' aria-hidden='true'>{diagnostics.length}</span>
      </PopoverTrigger>
      <PopoverContent align='start' className='max-h-[min(22.5rem,var(--available-height))] w-[min(22.5rem,calc(100vw-2rem),var(--available-width))] gap-0 overflow-hidden p-0'>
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
  const [wrap, setWrap] = useState<boolean>();
  const wrapping = wrap ?? phone;
  const readingsRef = useRef(new Map<SubscriptionClient, ReturnType<typeof rememberDocument>>());
  const findRef = useRef<ReturnType<typeof rememberSearch> | null>(null);
  const visible = usePageVisible();
  const preview = useQuery({
    queryKey: ['preview', previewClient],
    queryFn: ({ signal }) => client.previewSubscription(previewClient, signal),
    enabled: active && visible,
    staleTime: 5_000,
  });
  const content = preview.data?.content;
  const sections = useMemo(() => content ? documentSections(previewClient, content) : [], [content, previewClient]);
  const extensions = useMemo(() => [
    documentTheme,
    wrapping ? EditorView.lineWrapping : [],
    trackSection(sections, setCurrent),
    search({
      top: true,
      literal: true,
      createPanel: view => new SearchPanelHost(view, setPanel, () => setPanel(null)),
    }),
    previewClient === 'loon' ? loon : [],
  ], [previewClient, sections, wrapping]);
  // Inbound diagnostics cover the whole fleet, including nodes outside this client’s routes.
  const omitted = preview.data?.diagnostics.filter(item => item.collection !== 'inbounds') ?? [];

  function selectClient(next: SubscriptionClient) {
    const view = editorRef.current;
    if (view) {
      readingsRef.current.set(previewClient, rememberDocument(view));
      findRef.current = rememberSearch(view);
    }
    setPreviewClient(next);
  }

  useLayoutEffect(() => {
    const view = editorRef.current;
    if (!view || !findRef.current) return;
    restoreDocument(view, readingsRef.current.get(previewClient), findRef.current);
    findRef.current = null;
  }, [previewClient, content]);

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
        <Button
          aria-haspopup='dialog'
          aria-label={t('subscriptions.profile.settings')}
          className='@max-[12rem]/strip-actions:px-1.5'
          onClick={() => setSettings(true)}
          size='sm'
          type='button'
          variant='flat'
        >
          <SlidersHorizontal aria-hidden className='@max-[6rem]/strip-actions:hidden' />
          <span className='@max-[10.5rem]/strip-actions:hidden'>{t('subscriptions.profile.settings')}</span>
          <span className='@min-[10.5rem]/strip-actions:hidden'>{t('nav.settings')}</span>
        </Button>
      </ToolbarActions>
      <CardToolbar className='min-h-11 border-[var(--color-border-strong)] px-2 max-sm:gap-x-1 max-sm:px-1'>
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
              <IconAction
                aria-expanded={outlineOpen && !!outline}
                disabled={!outline}
                label={t('subscriptions.profile.outline')}
                onClick={() => setOutlineOpen(open => !open)}
                variant='flat'
              >
                <PanelLeft aria-hidden />
              </IconAction>
            )}
        <StripDivider className='max-sm:hidden' />
        {phone
          ? (
              <Select items={clientOptions} onValueChange={next => next && selectClient(next)} value={previewClient}>
                <SelectTrigger aria-label={t('subscriptions.profile.client')} className='px-1.5 font-medium text-foreground' variant='flat'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {clientOptions.map(({ value, label }) => (
                      <SelectItem key={value} value={value}>{label}</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            )
          : (
              <Tabs onValueChange={next => selectClient(next as SubscriptionClient)} value={previewClient}>
                <TabsList aria-label={t('subscriptions.profile.client')} variant='pill'>
                  {clientOptions.map(({ value, label }) => (
                    <TabsTrigger key={value} value={value}>{label}</TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            )}
        {omitted.length > 0 && <PreviewIssues diagnostics={omitted} />}
        <div className='ms-auto flex items-center justify-end gap-1 max-sm:gap-0 @max-[21rem]:basis-full @max-[27rem]:pointer-coarse:basis-full'>
          <SubscriptionFileTools
            active={active && !settings}
            disabled={!preview.data}
            editorRef={editorRef}
            wrapping={wrapping}
            onWrap={setWrap}
          />
          <StripDivider className='mx-1 max-sm:hidden' />
          <IconAction
            disabled={!preview.data}
            label={t('subscriptions.profile.copy')}
            onClick={() => void copyPreview()}
            variant='flat'
          >
            <Copy aria-hidden />
          </IconAction>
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
      {panel && createPortal(<EditorSearchPanel findOnly host={panel} />, panel.dom)}
      <SubscriptionSettingsDialog open={settings} onClose={() => setSettings(false)} />
    </section>
  );
}

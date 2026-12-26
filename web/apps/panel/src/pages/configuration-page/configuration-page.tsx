import { useTranslation } from 'react-i18next';
import { CircleAlert, Package } from 'lucide-react';
import { Button } from '@shared/components/ui/button';
import { toast } from '@shared/components/ui/toast-manager';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@shared/components/ui/select';

import type { ConfigurationFile } from '@/api/api-client';

import { useHashTab } from '@/hooks/use-hash-tab';
import { messageLine } from '@/utils/message-line';
import { useApiClient } from '@/api/api-client-context';
import { FormActions } from '@/components/form-actions';
import { LoadingState } from '@/components/loading-state';
import { describeRequestError } from '@/components/error-notice';
import { RegionError, RegionState } from '@/components/region-state';
import { FileToolbar, StripDivider } from '@/components/title-strip';
import { useOptionalSharedTelemetry } from '@/components/node-workspace';
import { useConfigurationSessionStore } from '@/stores/configuration-session.store';

import type { ConfigurationReview } from './configuration-review';

import { DynamicGeneralEditor } from './dynamic-general-editor';
import { useConfigurationSchema } from './use-configuration-schema';
import { ConfigurationCopyDialog } from './configuration-copy-dialog';
import { schemaProblems, summarizeProblems } from './configuration-problems';
import { ConfigurationReviewContext, savedChanges } from './configuration-review';
import { useInstalledConfigurationVersions } from './use-installed-configuration-versions';
import { parseCanonicalDraft, useCanonicalConfiguration } from './use-canonical-configuration';

interface Attention {
  all: boolean;
  left: ReadonlySet<string>;
  file: ConfigurationFile | null;
}

const AdvancedConfigurationEditor = lazy(() => import('./advanced-configuration-editor').then(module => ({ default: module.AdvancedConfigurationEditor })));

export function ConfigurationPage() {
  const { i18n, t } = useTranslation();
  const client = useApiClient();
  const runtime = useOptionalSharedTelemetry(s => s.runtimeStatus);
  const canonical = useCanonicalConfiguration();
  const installed = useInstalledConfigurationVersions();
  const selectedSchemaVersion = useConfigurationSessionStore(state => state.selectedVersion);
  const reconcileVersion = useConfigurationSessionStore(state => state.reconcileVersion);
  const setSelectedSchemaVersion = useConfigurationSessionStore(state => state.setSelectedVersion);
  const enabledVersion = installed.status === 'ready'
    ? installed.runtime?.enabled_core?.exact_core_version
    : undefined;
  const schemaVersion = installed.status === 'ready'
    ? selectedSchemaVersion !== null && installed.versions.includes(selectedSchemaVersion)
      ? selectedSchemaVersion
      : enabledVersion !== undefined && installed.versions.includes(enabledVersion)
        ? enabledVersion
        : installed.versions[0] ?? ''
    : '';
  const schemaArtifact = installed.status === 'ready'
    ? installed.artifactsByVersion.get(schemaVersion) ?? null
    : null;
  const schema = useConfigurationSchema(schemaArtifact);
  const [checking, setChecking] = useState(false);
  const [toolsTarget, setToolsTarget] = useState<HTMLDivElement | null>(null);
  const [linkedInbound] = useState(() => new URLSearchParams(window.location.search).get('inbound'));
  const [selectedEditor, setSelectedEditor] = useHashTab('configuration-', ['visual', 'advanced'] as const, 'visual');
  const checkControllerRef = useRef<AbortController | null>(null);
  useEffect(() => () => checkControllerRef.current?.abort(), []);
  useEffect(() => {
    if (installed.status === 'ready') reconcileVersion(installed.versions, enabledVersion);
  }, [enabledVersion, installed.status, installed.versions, reconcileVersion]);

  /** Checks the saved file with the selected core; `saved` says a save just made the draft the file. */
  async function check(saved = false) {
    if (
      (canonical.dirty && !saved)
      || canonical.editorError !== null
      || checking
      || installed.status !== 'ready'
      || schemaVersion === ''
    ) {
      return;
    }
    const controller = new AbortController();
    checkControllerRef.current = controller;
    setChecking(true);
    try {
      const runtime = await client.getRuntimeStatus(controller.signal);
      const candidates = installed.artifacts.filter(artifact => artifact.exact_version === schemaVersion);
      const enabledID = runtime.enabled_core?.exact_core_version === schemaVersion
        ? runtime.enabled_core.core_artifact_id
        : undefined;
      const core = candidates.find(item => item.id === enabledID) ?? candidates[0];
      if (core === undefined) throw new Error(t('configuration.file.noCore'));
      const result = await client.compileConfiguration({ coreArtifactID: core.id }, controller.signal);
      if (result.artifact.state !== 'ready') throw new Error(t('configuration.file.checkFailed'));
      if (!controller.signal.aborted) toast.add({ title: t('configuration.file.checked'), type: 'success' });
    } catch (error) {
      if (!controller.signal.aborted) toast.add({ title: error instanceof Error ? error.message : t('configuration.file.checkFailed'), type: 'error' });
    } finally {
      if (!controller.signal.aborted) setChecking(false);
    }
  }

  // The visual editor reviews its draft against the saved file and the schema's limits.
  const file = canonical.state.file;
  const savedDraft = useMemo(() => {
    if (file === null) return null;
    try {
      return parseCanonicalDraft(file.content);
    } catch {
      return null;
    }
  }, [file]);
  const resolution = schema.status === 'ready' ? schema.resolution : null;
  const problems = useMemo(
    () => resolution === null || canonical.draft === null
      ? []
      : schemaProblems(resolution.schema, resolution.schema, canonical.draft),
    [canonical.draft, resolution],
  );
  const changed = useMemo(
    () => canonical.draft === null ? [] : savedChanges(savedDraft ?? {}, canonical.draft),
    [canonical.draft, savedDraft],
  );
  // Since the file was loaded or saved: the fields left, and whether a save was refused, which shows every problem.
  const [attention, setAttention] = useState<Attention>(() => ({ file, left: new Set(), all: false }));
  const [reveal, setReveal] = useState<ConfigurationReview['reveal']>(null);
  // A revert starts the visual editor afresh, as the saved file opens it.
  const [reverts, setReverts] = useState(0);
  const revealCountRef = useRef(0);
  const touch = useCallback((pointer: string) => setAttention((previous) => {
    const kept = previous.file === file ? previous : { file, left: new Set<string>(), all: false };
    return kept.left.has(pointer) ? kept : { ...kept, left: new Set(kept.left).add(pointer) };
  }), [file]);
  const revealed = useCallback(
    (nonce: number) => setReveal((previous) => previous?.nonce === nonce ? null : previous),
    [],
  );
  const review = useMemo<ConfigurationReview>(() => {
    const current = attention.file === file ? attention : null;
    return {
      problems,
      changed,
      saved: savedDraft,
      shows: (pointer) => current !== null && (current.all || current.left.has(pointer)),
      touch,
      reveal,
      revealed,
    };
  }, [attention, changed, file, problems, reveal, revealed, savedDraft, touch]);

  const fileReady = canonical.state.status === 'ready';
  const invalid = fileReady && canonical.editorError !== null;
  const noInstalledVersions = installed.status === 'ready' && installed.versions.length === 0;
  const visualUnavailable = invalid || (
    installed.status === 'ready'
    && !noInstalledVersions
    && (schema.status === 'unavailable' || schema.status === 'error')
  );
  const editor = visualUnavailable ? 'advanced' : selectedEditor;
  const loading = canonical.state.status === 'loading' || (
    fileReady
    && editor === 'visual'
    && (installed.status === 'loading' || (!noInstalledVersions && schema.status === 'loading'))
  );
  const locked = !fileReady || canonical.saving || checking;
  const reviewed = editor === 'visual' && resolution !== null && canonical.draft !== null;
  const shown = reviewed ? problems.filter((problem) => review.shows(problem.pointer)) : [];

  function showProblem(pointer: string) {
    revealCountRef.current += 1;
    setReveal({ pointer, nonce: revealCountRef.current });
  }

  /** Saves the draft, then checks the file with its core when asked; a draft with problems stays on its first one. */
  async function save(andCheck: boolean) {
    if (reviewed && problems.length > 0) {
      setAttention((previous) => ({ file, left: previous.file === file ? previous.left : new Set(), all: true }));
      showProblem(problems[0].pointer);
      toast.add({
        title: t('configuration.error.notSaved'),
        description: summarizeProblems(problems, t, i18n.language),
        type: 'error',
      });
      return;
    }
    if (canonical.dirty || file?.revision === 0) {
      if (await canonical.save() === null) return;
    }
    if (andCheck) await check(true);
  }

  function revert() {
    canonical.reset();
    setAttention({ file, left: new Set(), all: false });
    setReverts((count) => count + 1);
  }

  const fileStatus = !fileReady
    ? ''
    : canonical.dirty
      ? changed.length > 0 ? t('common.pendingChanges', { count: changed.length }) : t('configuration.unsaved')
      : invalid
        ? t('configuration.file.savedInvalid')
        : runtime?.observation_state === 'running' && runtime.loaded_canonical_revision_id !== undefined
          ? t(runtime.loaded_canonical_revision_id === (file?.effective_revision_id ?? file?.canonical_revision_id)
              ? 'configuration.file.loaded'
              : 'configuration.file.restartRequired')
          : runtime?.observation_state === 'stopped'
            ? t('configuration.file.nextStart')
            : t('configuration.file.saved');
  const loadingEditor = (
    <LoadingState className='h-full' label={t('configuration.loading')} fullScreen={false} />
  );
  // Size containment keeps the document out of the window's height, so the
  // card fills the window and the editors scroll inside it, toolbar and action
  // bar in place; below its floor the window scrolls instead.
  return (
    <ConfigurationReviewContext value={review}>
      <div className='@container flex min-h-96 min-w-0 flex-1 flex-col gap-[var(--workspace-content-gap)] [contain:size]'>
        <h1 className='sr-only'>{t('configuration.title')}</h1>
        <section className='flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-surface-translucent)] [--configuration-inset:24px] @max-[40rem]:[--configuration-inset:16px]' aria-label={t('configuration.title')} aria-busy={loading}>
          <Tabs className='min-h-0 flex-1 gap-0' value={editor} onValueChange={setSelectedEditor}>
            <FileToolbar
              toolsClassName='max-sm:basis-full @max-[40rem]:pointer-coarse:basis-full'
              tools={editor === 'advanced' && fileReady ? <div className='contents' ref={setToolsTarget} /> : null}
              copy={(
                <ConfigurationCopyDialog
                  disabled={locked}
                  draft={canonical.state.content}
                  onReplace={canonical.updateText}
                />
              )}
            >
              <TabsList aria-label={t('configuration.sections')} className='min-w-0 flex-none @max-[24rem]:*:data-[slot=tabs-trigger]:px-1.5' variant='pill'>
                {installed.status === 'ready' && !noInstalledVersions && schema.status === 'unavailable'
                  ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={<span className='inline-flex rounded-[var(--radius-control)]' />}
                        >
                          <TabsTrigger disabled value='visual'>{t('configuration.file.visual')}</TabsTrigger>
                        </TooltipTrigger>
                        <TooltipContent>{t('configuration.schema.unsupported', { version: schemaVersion })}</TooltipContent>
                      </Tooltip>
                    )
                  : (
                      <TabsTrigger
                        disabled={
                          !fileReady
                          || invalid
                          || installed.status !== 'ready'
                          || (!noInstalledVersions && schema.status !== 'ready')
                        }
                        value='visual'
                      >
                        {t('configuration.file.visual')}
                      </TabsTrigger>
                    )}
                <TabsTrigger aria-label={t('configuration.tab.advanced')} disabled={!fileReady} value='advanced'>
                  <span className='@max-[22rem]:hidden'>{t('configuration.tab.advanced')}</span>
                  <span className='@min-[22rem]:hidden'>{t('configuration.managed.json')}</span>
                </TabsTrigger>
              </TabsList>
              <StripDivider className='max-sm:hidden' />
              <Select
                disabled={installed.status !== 'ready' || noInstalledVersions}
                value={schemaVersion || null}
                onValueChange={value => setSelectedSchemaVersion(value)}
              >
                {/* Secondary at rest like the bar's other controls; the version, the datum, in the text colour. */}
                <SelectTrigger className='w-auto min-w-0 max-w-full gap-2 max-sm:flex-1 @max-[24rem]:gap-1 @max-[24rem]:px-1 hover:text-foreground data-popup-open:text-foreground *:data-[slot=select-value]:max-w-40 *:data-[slot=select-value]:flex-initial *:data-[slot=select-value]:font-[family-name:var(--font-data)] *:data-[slot=select-value]:text-foreground' id='configuration-schema-version' aria-labelledby='configuration-schema-version-label' variant='flat'>
                  {/* A phone shows the version alone; the label still names the select. */}
                  <span className='min-w-0 truncate @max-[40rem]:hidden' id='configuration-schema-version-label'>
                    {t('configuration.schema.version')}
                  </span>
                  <SelectValue placeholder={t('configuration.schema.noInstalledOption')} />
                </SelectTrigger>
                <SelectContent align='end'>
                  <SelectGroup>
                    {installed.versions.map(version => (
                      <SelectItem key={version} value={version}>{version}</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </FileToolbar>
            {schema.status === 'error' && (
              <div className='flex items-center gap-3 border-b px-(--configuration-inset) py-2' role='alert'>
                <p className='m-0 min-w-0 flex-1 text-xs text-[var(--color-text-secondary)] wrap-anywhere'>
                  {t('configuration.schema.failClosed')}
                  :
                  {' '}
                  {describeRequestError(schema.error)}
                </p>
                <Button onClick={schema.retry} size='sm' type='button' variant='outline'>{t('shell.error.retry')}</Button>
              </div>
            )}
            {canonical.state.status === 'error'
              ? <div className='min-h-0 flex-1 overflow-hidden px-(--configuration-inset) pt-2'><RegionError className='h-full' error={canonical.state.error} reload={canonical.reload} title={t('configuration.error.unavailable')} /></div>
              : (
                  <>
                    <TabsContent className='min-h-0 flex-1 overflow-hidden px-(--configuration-inset) pt-2 has-[>[data-configuration-general]]:px-0 has-[>[data-configuration-general]]:pt-0' value='visual'>
                      {installed.status === 'error'
                        ? <RegionError className='h-full' error={installed.error} reload={installed.retry} title={t('configuration.error.versionsUnavailable')} />
                        : noInstalledVersions
                          ? <RegionState className='h-full' icon={Package} title={t('configuration.schema.noInstalledTitle')} />
                          : loading
                            ? loadingEditor
                            : schema.status === 'ready' && canonical.draft !== null
                              ? (
                                  <DynamicGeneralEditor
                                    disabled={locked} draft={canonical.draft} key={reverts}
                                    linkedInbound={linkedInbound ?? undefined}
                                    onChange={canonical.update} resolution={schema.resolution}
                                  />
                                )
                              : null}
                    </TabsContent>
                    <TabsContent className='min-h-0 flex-1 overflow-hidden' value='advanced'>
                      {editor === 'advanced' && (fileReady
                        ? (
                            <Suspense fallback={loadingEditor}>
                              <AdvancedConfigurationEditor
                                toolbarTarget={toolsTarget}
                                disabled={locked} text={canonical.state.content}
                                error={canonical.editorError} onChange={canonical.updateText}
                              />
                            </Suspense>
                          )
                        : loadingEditor)}
                    </TabsContent>
                  </>
                )}
          </Tabs>
          <FormActions
            dirty={canonical.dirty && !locked}
            canSave={!locked && (canonical.dirty || file?.revision === 0)}
            saving={canonical.saving}
            onRevert={revert}
            onSave={() => void save(false)}
            saveLabel={t('configuration.file.save')}
            status={shown.length > 0
              ? (
                  <button className='flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-start text-[var(--color-danger-text)] underline decoration-[color-mix(in_oklab,var(--color-danger)_40%,transparent)] underline-offset-3 outline-none focus-visible:shadow-[0_0_0_1px_var(--ring)]' onClick={() => showProblem(shown[0].pointer)} title={summarizeProblems(shown, t, i18n.language)} type='button'>
                    <CircleAlert aria-hidden='true' className='size-4 flex-none' />
                    <span className='truncate'>{summarizeProblems(shown, t, i18n.language)}</span>
                  </button>
                )
              : <span className='truncate' title={messageLine(fileStatus)}>{messageLine(fileStatus)}</span>}
            validation={(
              <Button
                aria-busy={checking || undefined}
                aria-label={!checking && !canonical.dirty ? t('configuration.file.check') : undefined}
                className='px-2'
                disabled={locked || invalid || schemaVersion === '' || (!canonical.dirty && file?.revision === 0)}
                onClick={() => void save(true)}
                type='button'
                variant='outline'
              >
                {checking ? t('configuration.file.checking') : canonical.dirty ? t('configuration.file.saveAndCheck') : t('configuration.file.checkShort')}
              </Button>
            )}
          />
        </section>
      </div>
    </ConfigurationReviewContext>
  );
}

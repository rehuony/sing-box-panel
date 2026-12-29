import type { FormEvent, ReactNode } from 'react';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Input } from '@shared/components/ui/input';
import { Button } from '@shared/components/ui/button';
import { formatDateTime } from '@shared/lib/format-time';
import { toast } from '@shared/components/ui/toast-manager';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@shared/components/ui/input-group';
import { Box, EthernetPort, Gauge, Globe, Monitor, Network, Server, SlidersHorizontal, Tags, Trash2 } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@shared/components/ui/alert-dialog';

import type { FleetNode, NodeSettings } from '@/api/api-client';

import { queries } from '@/api/queries';
import { useHashTab } from '@/hooks/use-hash-tab';
import { ApiRequestError } from '@/api/api-client';
import { messageLine } from '@/utils/message-line';
import { IconAction } from '@/components/icon-action';
import { useApiClient } from '@/api/api-client-context';
import { FormActions } from '@/components/form-actions';
import { RegionError } from '@/components/region-state';
import { LoadingState } from '@/components/loading-state';
import { MAX_TAGS, TagInput } from '@/components/tag-input';
import { useCurrentNode } from '@/stores/current-node.store';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { describeRequestError } from '@/components/error-notice';
import { useHeldQueryError } from '@/hooks/use-held-query-error';
import { useEnrollmentDialog } from '@/stores/enrollment-dialog.store';
import { useUnsavedChangesContext } from '@/stores/unsaved-changes.store';
import { settingsLayout, settingsNavigation } from '@/components/settings-navigation';
import { SettingsCard, SettingsCardState, SettingsField, SettingsGroupHeading } from '@/components/settings-field';

import { HostNetworkCard } from './host-network-card';
import { NodeNetworkCard } from './node-network-card';
import { parsePorts, validHost } from './network-fields';

interface Draft {
  name: string;
  quota: string;
  months: string;
  resetDay: string;
  publicHost: string;
  publicPorts: string;
  tags: readonly string[];
}

type DraftField = keyof Draft;

function draftOf(node: FleetNode, settings: NodeSettings): Draft {
  return {
    name: node.name,
    publicHost: settings.public_host,
    publicPorts: Object.entries(settings.public_ports ?? {}).map(([local, published]) => `${local}=${published}`).join(', '),
    quota: settings.traffic.quota_gib ? String(settings.traffic.quota_gib) : '',
    months: String(settings.traffic.period_months),
    resetDay: String(settings.traffic.reset_day),
    tags: settings.tags,
  };
}

function integer(value: string, min: number, max: number): number | null {
  const parsed = Number(value);
  return value.trim() !== '' && Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

/** The first field the server cannot accept, checked before saving. */
function invalidField(draft: Draft): DraftField | null {
  const name = draft.name;
  if (name.trim() === '' || name.trim() !== name || [...name].length > 64) return 'name';
  if (!validHost(draft.publicHost)) return 'publicHost';
  if (!parsePorts(draft.publicPorts)) return 'publicPorts';
  if (draft.quota.trim() !== '' && integer(draft.quota, 0, 8_589_934_591) === null) return 'quota';
  if (integer(draft.months, 1, 120) === null) return 'months';
  if (integer(draft.resetDay, 1, 28) === null) return 'resetDay';
  return null;
}

function ResumeNetwork({ node }: { node: FleetNode }) {
  const { t } = useTranslation();
  const client = useApiClient();
  const cache = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const resume = useMutation({
    mutationFn: () => client.resumeNetwork(node.id),
    onSuccess: () => {
      setConfirm(false);
      void cache.invalidateQueries({ queryKey: ['network'], exact: true });
      toast.add({ title: t('network.sync.resumed'), type: 'success' });
    },
  });
  return (
    <SettingsField id='network-resume' label={t('network.sync.onHold')}>
      <Button aria-haspopup='dialog' aria-label={t('network.sync.resume')} id='network-resume' onClick={() => setConfirm(true)} type='button' variant='outline'>
        {t('network.sync.resume')}
      </Button>
      <AlertDialog onOpenChange={open => {
        if (!resume.isPending) setConfirm(open);
      }} open={confirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('network.sync.resumeTitle', { name: node.name })}</AlertDialogTitle>
            <AlertDialogDescription>{t('network.sync.resumeHelp')}</AlertDialogDescription>
          </AlertDialogHeader>
          {resume.error && <p className='text-sm text-[var(--color-danger-text)]' role='alert'>{describeRequestError(resume.error)}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction disabled={resume.isPending} onClick={() => resume.mutate()}>{t('network.sync.resume')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsField>
  );
}

function SettingsForm({ node, settings, picker, paused }: {
  node: FleetNode;
  settings: NodeSettings;
  picker: ReactNode;
  paused: boolean;
}) {
  const { t } = useTranslation();
  const client = useApiClient();
  const cache = useQueryClient();
  const saved = draftOf(node, settings);
  const [draft, setDraft] = useState(saved);
  const [invalid, setInvalid] = useState<DraftField | null>(null);
  const [message, setMessage] = useState('');
  const nameChanged = draft.name !== node.name;
  const changed = (field: DraftField) => field === 'tags' ? draft.tags.join() !== saved.tags.join() : draft[field] !== saved[field];
  const settingsChanges = (['publicHost', 'publicPorts', 'tags', 'quota', 'months', 'resetDay'] as const).filter(changed);
  const settingsChanged = settingsChanges.length > 0;
  const dirty = nameChanged || settingsChanged;
  const save = useMutation({
    mutationFn: async (value: Draft) => {
      if (settingsChanged) {
        const quota = value.quota.trim() === '' ? null : Number(value.quota);
        await client.saveNodeSettings({
          revision: settings.revision,
          public_host: value.publicHost.trim(),
          ...(value.publicPorts !== saved.publicPorts && { public_ports: parsePorts(value.publicPorts)! }),
          traffic: {
            quota_gib: quota === 0 ? null : quota,
            period_months: Number(value.months),
            reset_day: Number(value.resetDay),
          },
          tags: [...value.tags],
        });
      }
      if (nameChanged) await client.renameNode(node.id, value.name);
    },
    onSuccess: () => {
      setMessage('');
      toast.add({ title: t('node.settings.saved'), type: 'success' });
    },
    onError: (error) => {
      setMessage(error instanceof ApiRequestError && error.status === 412
        ? t('node.settings.conflict')
        : describeRequestError(error));
    },
    onSettled: () => Promise.all([
      cache.invalidateQueries({ queryKey: ['nodeSettings', node.id] }),
      cache.invalidateQueries({ queryKey: ['network'], exact: true }),
      cache.invalidateQueries({ queryKey: ['fleetStatus'] }),
    ]),
  });
  useUnsavedChanges(dirty, () => setDraft(saved), save.isPending, { allowSamePathNavigation: true });

  function update<Field extends DraftField>(field: Field, value: Draft[Field]) {
    setDraft(current => ({ ...current, [field]: value }));
    if (invalid === field) {
      setInvalid(null);
      setMessage('');
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (save.isPending || !dirty) return;
    const field = invalidField(draft);
    setInvalid(field);
    if (field !== null) {
      setMessage(t(`node.settings.invalid.${field}`));
      return;
    }
    save.mutate(draft);
  }

  const row = (field: DraftField) => ({ changed: changed(field), invalid: invalid === field });
  const unsaved = settingsChanges.length + (nameChanged ? 1 : 0);
  // The bar's one line: why saving failed or what it refused, otherwise how many rows wait to be saved.
  const line = message ? messageLine(message) : unsaved > 0 ? t('common.pendingChanges', { count: unsaved }) : '';
  return (
    <form className='grid min-h-0 min-w-0 grid-rows-1' noValidate onSubmit={submit}>
      <SettingsCard
        picker={picker}
        footer={(
          <FormActions
            dirty={dirty}
            onRevert={() => {
              setDraft(saved);
              setInvalid(null);
              setMessage('');
            }}
            saving={save.isPending}
            status={<span className={message && invalid !== null ? 'truncate text-[var(--color-danger-text)]' : 'truncate'} title={message ? line : undefined}>{line}</span>}
          />
        )}
        title={t('node.settings.title')}
      >
        {paused && <ResumeNetwork node={node} />}
        <SettingsGroupHeading icon={Tags}>{t('node.settings.groups.identity')}</SettingsGroupHeading>
        <SettingsField {...row('name')} id='node-name' label={t('node.settings.name')}>
          <Input aria-invalid={invalid === 'name' || undefined} autoComplete='off' id='node-name' maxLength={64} onChange={event => update('name', event.target.value)} spellCheck={false} value={draft.name} />
        </SettingsField>
        <SettingsField {...row('tags')} id='node-tags' label={t('node.settings.tags')}>
          <TagInput
            id='node-tags'
            invalid={invalid === 'tags'}
            onChange={tags => update('tags', tags)}
            onReject={(reason) => {
              setInvalid('tags');
              setMessage(t(`node.settings.invalid.tags.${reason}`, { count: MAX_TAGS }));
            }}
            value={draft.tags}
          />
        </SettingsField>
        <SettingsGroupHeading icon={Globe}>{t('node.settings.groups.publishing')}</SettingsGroupHeading>
        <SettingsField {...row('publicHost')} help={t('node.settings.publicHostHelp')} id='node-public-host' label={t('node.settings.publicHost')}>
          <Input aria-invalid={invalid === 'publicHost' || undefined} autoComplete='off' className='font-mono' id='node-public-host' maxLength={253} onChange={event => update('publicHost', event.target.value)} placeholder={node.public_ip || 'node.example.com'} spellCheck={false} value={draft.publicHost} />
        </SettingsField>
        <SettingsField {...row('publicPorts')} help={t('node.settings.publicPortsHelp')} id='node-public-ports' label={t('node.settings.publicPorts')}>
          <Input aria-invalid={invalid === 'publicPorts' || undefined} autoComplete='off' className='font-mono' id='node-public-ports' onChange={event => update('publicPorts', event.target.value)} placeholder='8443=443, 9443=9443' spellCheck={false} value={draft.publicPorts} />
        </SettingsField>
        <SettingsGroupHeading icon={Gauge}>{t('node.settings.groups.traffic')}</SettingsGroupHeading>
        <SettingsField {...row('quota')} help={t('node.settings.quotaHelp')} id='node-quota' label={t('node.settings.quota')}>
          <InputGroup className='@lg/field-group:max-w-48'>
            <InputGroupInput className='font-mono' aria-invalid={invalid === 'quota' || undefined} id='node-quota' inputMode='numeric' min={0} onChange={event => update('quota', event.target.value)} placeholder={t('node.settings.unlimited')} type='number' value={draft.quota} />
            <InputGroupAddon align='inline-end'>GiB</InputGroupAddon>
          </InputGroup>
        </SettingsField>
        <SettingsField {...row('months')} id='node-period' label={t('node.settings.period')}>
          <InputGroup className='@lg/field-group:max-w-48'>
            <InputGroupInput className='font-mono' aria-invalid={invalid === 'months' || undefined} id='node-period' inputMode='numeric' max={120} min={1} onChange={event => update('months', event.target.value)} type='number' value={draft.months} />
            <InputGroupAddon align='inline-end'>{t('node.settings.months')}</InputGroupAddon>
          </InputGroup>
        </SettingsField>
        <SettingsField {...row('resetDay')} help={t('node.settings.resetDayHelp')} id='node-reset-day' label={t('node.settings.resetDay')}>
          <InputGroup className='@lg/field-group:max-w-48'>
            <InputGroupInput className='font-mono' aria-invalid={invalid === 'resetDay' || undefined} id='node-reset-day' inputMode='numeric' max={28} min={1} onChange={event => update('resetDay', event.target.value)} type='number' value={draft.resetDay} />
            {/* Languages that name the day of the month with a unit show it; English needs none. */}
            {t('node.settings.day') ? <InputGroupAddon align='inline-end'>{t('node.settings.day')}</InputGroupAddon> : null}
          </InputGroup>
        </SettingsField>
      </SettingsCard>
    </form>
  );
}

/**
 * What the node reported about itself, each with the action that changes it
 * beside it: its host, system and public address, its version with the
 * update while the panel's release differs and a failed attempt below it,
 * and its enrollment with re-enrollment.
 */
function ProfileCard({ node, picker }: { node: FleetNode; picker: ReactNode }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const client = useApiClient();
  const cache = useQueryClient();
  const [confirm, setConfirm] = useState<'update' | 'reenroll' | null>(null);
  const update = useMutation({
    mutationFn: () => client.updateNode(),
    onSuccess: (result) => {
      setConfirm(null);
      toast.add({ title: t(`node.version.result.${result.state}`, { name: node.name, version: result.version }), type: 'success' });
    },
    onSettled: () => cache.invalidateQueries({ queryKey: ['fleetStatus'] }),
  });
  const reenroll = useMutation({
    mutationFn: () => client.createNodeEnrollment(node.id),
    onSuccess: (enrollment) => {
      setConfirm(null);
      useEnrollmentDialog.getState().reenroll({ enrollment, enrolledBefore: node.enrolled_at });
    },
  });
  const pending = update.isPending || reenroll.isPending;
  const error = confirm === 'update' ? update.error : confirm === 'reenroll' ? reenroll.error : null;
  const last = node.last_update;
  // The version stands alone; only a failed update attempt adds a line below it.
  const updateFailure = last && !last.succeeded ? t('node.version.lastFailed', { version: last.version, code: last.code }) : null;
  const value = 'font-[family-name:var(--font-data)] text-compact';
  // Allow long values to wrap on phones, where there is no hover to reveal them.
  const reading = `block wrap-anywhere @lg/field-group:truncate ${value}`;
  const stacked = 'flex min-w-0 flex-1 flex-col text-balance wrap-anywhere @lg/field-group:*:truncate';
  const meta = 'text-xs text-muted-foreground';
  const enrolled = formatDateTime(node.enrolled_at, locale) || '—';
  const firstEnrolled = node.created_at && node.created_at !== node.enrolled_at
    ? t('node.profile.firstEnrolled', { time: formatDateTime(node.created_at, locale) })
    : null;
  return (
    <SettingsCard picker={picker} title={t('node.profile.title')}>
      <SettingsGroupHeading icon={Monitor}>{t('node.settings.groups.host')}</SettingsGroupHeading>
      <SettingsField id='node-hostname' label={t('node.profile.hostname')}>
        <output className={reading} id='node-hostname' title={node.hostname}>{node.hostname || '—'}</output>
      </SettingsField>
      <SettingsField id='node-system' label={t('node.profile.system')}>
        <output className={reading} id='node-system'>{node.os && node.arch ? `${node.os}/${node.arch}` : '—'}</output>
      </SettingsField>
      <SettingsField id='node-public-ip' label={t('node.profile.publicIp')}>
        <output className={reading} id='node-public-ip' title={node.public_ip}>{node.public_ip || '—'}</output>
      </SettingsField>
      <SettingsGroupHeading icon={Box}>{t('node.settings.groups.service')}</SettingsGroupHeading>
      <SettingsField id='node-version' label={t('node.version.title')}>
        <div className='flex items-center gap-3'>
          <output className={stacked} id='node-version'>
            <span className={value} title={node.build_version || undefined}>{node.build_version || '—'}</span>
            {updateFailure ? <span className={meta} title={updateFailure}>{updateFailure}</span> : null}
          </output>
          {node.update_available && (
            <Button onClick={() => {
              update.reset();
              setConfirm('update');
            }} size='sm' type='button' variant='outline'>
              {t('node.version.update')}
            </Button>
          )}
        </div>
      </SettingsField>
      <SettingsField help={t('node.danger.reenrollDescription')} id='node-enrolled' label={t('node.profile.enrolled')}>
        <div className='flex items-center gap-3'>
          <output className={stacked} id='node-enrolled'>
            <time className={value} dateTime={node.enrolled_at} title={enrolled}>{enrolled}</time>
            {firstEnrolled && <span className={meta} title={firstEnrolled}>{firstEnrolled}</span>}
          </output>
          <Button onClick={() => {
            reenroll.reset();
            setConfirm('reenroll');
          }} size='sm' type='button' variant='outline'>
            {t('node.danger.reenroll')}
          </Button>
        </div>
      </SettingsField>
      <AlertDialog onOpenChange={(open) => {
        if (!open && !pending) setConfirm(null);
      }} open={confirm !== null}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === 'update' ? t('node.version.confirmTitle', { name: node.name }) : t('node.danger.reenrollTitle', { name: node.name })}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === 'update'
                ? t('node.version.confirm', { name: node.name, current: node.build_version })
                : t('node.danger.reenrollConfirm', { name: node.name })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error ? <p className='text-sm text-[var(--color-danger-text)]' role='alert'>{describeRequestError(error)}</p> : null}
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              if (pending) return;
              if (confirm === 'update') update.mutate();
              else reenroll.mutate();
            }}>
              {confirm === 'update'
                ? t(update.isPending ? 'node.version.updating' : 'node.version.updateAction')
                : t(reenroll.isPending ? 'node.danger.issuing' : 'node.danger.reenrollAction')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsCard>
  );
}

function RemoveNodeDialog({ node, open, onClose }: { node: FleetNode; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useApiClient();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const { skipGuard } = useUnsavedChangesContext();
  const remove = useMutation({
    mutationFn: () => client.deleteNode(node.id),
    onSuccess: async () => {
      onClose();
      toast.add({ title: t('node.danger.removed', { name: node.name }), type: 'success' });
      skipGuard(() => void navigate('/nodes', { replace: true }));
      await cache.invalidateQueries({ queryKey: ['fleetStatus'] });
    },
  });
  return (
    <AlertDialog onOpenChange={(next) => {
      if (next || remove.isPending) return;
      remove.reset();
      onClose();
    }} open={open}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('node.danger.removeTitle', { name: node.name })}</AlertDialogTitle>
          <AlertDialogDescription>{t('node.danger.removeConfirm', { name: node.name })}</AlertDialogDescription>
        </AlertDialogHeader>
        {remove.error ? <p className='text-sm text-[var(--color-danger-text)]' role='alert'>{describeRequestError(remove.error)}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={() => {
            if (!remove.isPending) remove.mutate();
          }} variant='destructive'>
            {t(remove.isPending ? 'node.danger.removing' : 'node.danger.removeAction', { name: node.name })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function NodeSettingsPage() {
  const { t } = useTranslation();
  const node = useCurrentNode();
  const client = useApiClient();
  const settings = useQuery(queries.nodeSettings(client));
  const settingsError = useHeldQueryError(settings, node.id);
  const network = useQuery({
    ...queries.network(client),
    refetchInterval: query => query.state.data?.inbounds.some(each => each.node_id === node.id && each.retiring_port)
      ? 5_000
      : false,
  });
  const inbound = network.data?.inbounds.find(each => each.node_id === node.id);
  const items = [
    { id: 'general', title: t('node.settings.title'), heading: t('panelSettings.general'), icon: SlidersHorizontal },
    ...(inbound ? [{ id: 'inbound', title: t('network.inbound.title'), icon: Network }] : []),
    { id: 'host-network', title: t('node.host.title'), heading: t('panelSettings.maintenance'), icon: EthernetPort },
    { id: 'profile', title: t('node.profile.title'), icon: Server },
  ];
  const [section, select] = useHashTab('node-', items.map(item => item.id), 'general');
  const [confirmingRemoval, setConfirmingRemoval] = useState(false);
  const showRemoval = () => setConfirmingRemoval(true);
  const { rail, picker: sectionPicker } = settingsNavigation({
    label: t('node.tabs.settings'),
    items,
    section,
    select,
    bottom: (
      <Button
        aria-haspopup='dialog'
        className='my-2 w-full justify-start px-2.5 text-[var(--color-danger-text)] hover:bg-[var(--color-danger-soft)]'
        onClick={showRemoval}
        type='button'
        variant='flat'
      >
        <Trash2 aria-hidden='true' />
        {t('node.danger.remove')}
      </Button>
    ),
  });
  const picker = (
    <>
      {sectionPicker}
      <IconAction
        aria-haspopup='dialog'
        className='hidden text-[var(--color-danger-text)] hover:bg-[var(--color-danger-soft)] @max-3xl/settings:inline-flex'
        label={t('node.danger.remove')}
        onClick={showRemoval}
        variant='flat'
      >
        <Trash2 aria-hidden='true' />
      </IconAction>
    </>
  );

  return (
    <section className='@container/settings flex min-h-0 min-w-0 flex-1 flex-col'>
      <h1 className='sr-only'>{t('node.tabs.settings')}</h1>
      <div className={settingsLayout}>
        {rail}
        <div className='grid min-h-0 min-w-0 grid-rows-1 overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-surface-translucent)]'>
          {/* Keep independent drafts mounted when switching sections. */}
          <div className='grid min-h-0 grid-rows-1' hidden={section !== 'general'}>
            {settings.data
              ? <SettingsForm key={`${settings.data.revision}:${node.name}`} node={node} paused={network.data?.paused_nodes.includes(node.id) ?? false} picker={picker} settings={settings.data} />
              : (
                  <SettingsCardState picker={picker} title={t('node.settings.title')}>
                    {settingsError
                      ? <RegionError className='min-h-0 flex-1' error={settingsError} reload={() => void settings.refetch()} title={t('node.settings.unavailable')} />
                      : <LoadingState className='min-h-0 flex-1' label={t('node.settings.loading')} fullScreen={false} />}
                  </SettingsCardState>
                )}
          </div>
          {network.data && inbound && (
            <div className='grid min-h-0 grid-rows-1' hidden={section !== 'inbound'}>
              <NodeNetworkCard
                inbound={inbound}
                key={JSON.stringify([
                  node.id, inbound.protocol, inbound.port, inbound.server_name,
                  inbound.advertised_host, inbound.advertised_port,
                ])}
                picker={picker}
                senders={network.data.links.filter(link => link.to === node.id).map(link => link.from)}
              />
            </div>
          )}
          <div className='grid min-h-0 grid-rows-1' hidden={section !== 'host-network'}>
            <HostNetworkCard key={node.id} node={node} picker={picker} visible={section === 'host-network'} />
          </div>
          {section === 'profile' && <ProfileCard node={node} picker={picker} />}
        </div>
      </div>
      <RemoveNodeDialog node={node} onClose={() => setConfirmingRemoval(false)} open={confirmingRemoval} />
    </section>
  );
}

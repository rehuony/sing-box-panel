import type { FormEvent, ReactNode } from 'react';

import { useState } from 'react';
import { Cable, Network } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Input } from '@shared/components/ui/input';
import { toast } from '@shared/components/ui/toast-manager';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@shared/components/ui/select';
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

import type { FleetStatus, NetworkInbound } from '@/api/api-client';

import { queries } from '@/api/queries';
import { ipv4 } from '@/utils/traffic-target';
import { messageLine } from '@/utils/message-line';
import { useApiClient } from '@/api/api-client-context';
import { FormActions } from '@/components/form-actions';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { describeRequestError } from '@/components/error-notice';
import { SettingsCard, SettingsField, SettingsGroupHeading } from '@/components/settings-field';

import { validHost, validPort } from './network-fields';

const protocols = [
  { value: 'vless', label: 'VLESS · REALITY / Vision' },
  { value: 'shadowsocks', label: 'Shadowsocks 2022 · AES-128-GCM' },
] as const;

function peerNames(fleet: FleetStatus) {
  return Object.fromEntries(fleet.items.map(({ node }) => [node.id, node.name]));
}

function draftOf(inbound: NetworkInbound) {
  return {
    protocol: inbound.protocol,
    port: String(inbound.port),
    serverName: inbound.server_name,
    advertisedHost: inbound.advertised_host,
    advertisedPort: inbound.advertised_port ? String(inbound.advertised_port) : '',
    rotation: 'keep',
  };
}

type Draft = ReturnType<typeof draftOf>;
type Field = keyof Draft;

function invalidField(draft: Draft) {
  if (!validPort(draft.port)) return 'port';
  const site = draft.serverName.trim();
  if (draft.protocol === 'vless' && (!site.includes('.') || !validHost(site) || ipv4.test(site) || site.includes(':'))) {
    return 'serverName';
  }
  if (!validHost(draft.advertisedHost)) return 'advertisedHost';
  if (draft.advertisedPort && !validPort(draft.advertisedPort)) return 'advertisedPort';
  return null;
}

export function NodeNetworkCard({ inbound, picker, senders }: {
  inbound: NetworkInbound;
  picker: ReactNode;
  senders: string[];
}) {
  const { t } = useTranslation();
  const client = useApiClient();
  const cache = useQueryClient();
  const { data: names } = useQuery({ ...queries.fleetStatus(client), enabled: senders.length > 0, select: peerNames });
  const saved = draftOf(inbound);
  const [draft, setDraft] = useState(saved);
  const [confirm, setConfirm] = useState(false);
  const [invalid, setInvalid] = useState<Field | null>(null);
  const [message, setMessage] = useState('');
  const changed = (field: Field) => draft[field] !== saved[field];
  const unsaved = (Object.keys(saved) as Field[]).filter(changed).length;
  const rotations = [
    { value: 'keep', label: t('network.inbound.keep') },
    { value: 'all', label: t('network.inbound.rotateAll') },
    ...senders.map(id => ({ value: id, label: t('network.inbound.rotatePeer', { name: names?.[id] ?? id }) })),
  ];
  const reset = () => {
    setDraft(saved);
    setInvalid(null);
    setMessage('');
  };
  const save = useMutation({
    mutationFn: () => client.updateNetworkInbound(inbound.node_id, {
      protocol: draft.protocol,
      port: Number(draft.port),
      ...(draft.protocol === 'vless' && { server_name: draft.serverName.trim() }),
      advertised_host: draft.advertisedHost,
      advertised_port: Number(draft.advertisedPort),
      ...(draft.rotation === 'all' && { rotate: true }),
      ...(draft.rotation !== 'all' && draft.rotation !== 'keep' && { rotate_peer: draft.rotation }),
    }),
    onSuccess: result => {
      setMessage('');
      setDraft(draftOf(result));
      void cache.invalidateQueries({ queryKey: ['network'], exact: true });
      toast.add({ title: t('network.inbound.saved'), type: 'success' });
    },
    onError: error => setMessage(describeRequestError(error)),
  });
  useUnsavedChanges(unsaved > 0, reset, save.isPending, { allowSamePathNavigation: true });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (save.isPending || unsaved === 0) return;
    const field = invalidField(draft);
    setInvalid(field);
    if (field !== null) {
      setMessage(t(`network.inbound.invalid.${field}`));
      return;
    }
    if (changed('protocol') || changed('rotation') || inbound.in_use) setConfirm(true);
    else save.mutate();
  }

  function edit<K extends Field>(field: K, value: Draft[K]) {
    setDraft(current => ({ ...current, [field]: value, ...(field === 'protocol' && { rotation: 'keep' }) }));
    setInvalid(null);
    setMessage('');
  }

  const row = (field: Field) => ({ changed: changed(field), invalid: invalid === field });
  const line = message ? messageLine(message) : unsaved > 0 ? t('common.pendingChanges', { count: unsaved }) : '';
  return (
    <form className='grid min-h-0 min-w-0 grid-rows-1' noValidate onSubmit={submit}>
      <SettingsCard
        picker={picker}
        footer={(
          <FormActions
            dirty={unsaved > 0}
            onRevert={reset}
            saving={save.isPending}
            status={<span className={message ? 'truncate text-[var(--color-danger-text)]' : 'truncate'} title={message ? line : undefined}>{line}</span>}
          />
        )}
        title={t('network.inbound.title')}
      >
        <SettingsGroupHeading icon={Cable}>{t('node.settings.groups.listener')}</SettingsGroupHeading>
        <SettingsField {...row('protocol')} help={t('network.inbound.protocolHelp')} id='network-protocol' label={t('network.inbound.protocol')}>
          <Select items={protocols} onValueChange={value => value && edit('protocol', value)} value={draft.protocol}>
            <SelectTrigger className='@max-[22rem]/field-group:text-compact @lg/field-group:max-w-96' id='network-protocol'><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {protocols.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingsField>
        <SettingsField {...row('port')} help={t(`network.inbound.listen.${draft.protocol}`)} id='network-port' label={t('network.inbound.port')}>
          <Input aria-invalid={invalid === 'port' || undefined} className='font-mono @lg/field-group:max-w-48' id='network-port' inputMode='numeric' max={65535} min={1} onChange={event => edit('port', event.target.value)} type='number' value={draft.port} />
        </SettingsField>
        {inbound.retiring_port && (
          <SettingsField id='network-retiring' label={t('network.inbound.retiring')}>
            <p className='text-sm text-muted-foreground' id='network-retiring'>{t('network.inbound.retiringHelp', { port: inbound.retiring_port })}</p>
          </SettingsField>
        )}
        {draft.protocol === 'vless' && (
          <SettingsField {...row('serverName')} help={t('network.inbound.serverNameHelp')} id='network-server-name' label={t('network.inbound.serverName')}>
            <Input aria-invalid={invalid === 'serverName' || undefined} autoComplete='off' className='font-mono' id='network-server-name' maxLength={253} onChange={event => edit('serverName', event.target.value)} spellCheck={false} value={draft.serverName} />
          </SettingsField>
        )}
        <SettingsGroupHeading icon={Network}>{t('node.settings.groups.peers')}</SettingsGroupHeading>
        <SettingsField {...row('advertisedHost')} help={t('network.inbound.advertisedHostHelp')} id='network-host' label={t('network.inbound.advertisedHost')}>
          <Input aria-invalid={invalid === 'advertisedHost' || undefined} autoComplete='off' className='font-mono' id='network-host' maxLength={253} onChange={event => edit('advertisedHost', event.target.value)} placeholder={inbound.advertised_host ? t('network.inbound.automatic') : inbound.host} spellCheck={false} value={draft.advertisedHost} />
        </SettingsField>
        <SettingsField {...row('advertisedPort')} help={t('network.inbound.advertisedPortHelp')} id='network-advertised-port' label={t('network.inbound.advertisedPort')}>
          <Input aria-invalid={invalid === 'advertisedPort' || undefined} className='font-mono @lg/field-group:max-w-48' id='network-advertised-port' inputMode='numeric' max={65535} min={1} onChange={event => edit('advertisedPort', event.target.value)} placeholder={draft.port} type='number' value={draft.advertisedPort} />
        </SettingsField>
        {!changed('protocol') && (
          <SettingsField {...row('rotation')} help={t('network.inbound.rotationHelp')} id='network-rotation' label={t('network.inbound.rotation')}>
            <Select items={rotations} onValueChange={value => value && edit('rotation', value)} value={draft.rotation}>
              <SelectTrigger className='@lg/field-group:max-w-96' id='network-rotation'><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {rotations.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingsField>
        )}
      </SettingsCard>
      <AlertDialog onOpenChange={setConfirm} open={confirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('network.inbound.confirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {changed('protocol') || draft.rotation === 'all'
                ? t('network.inbound.renewAll')
                : changed('rotation') && t('network.inbound.renewPeer', { name: names?.[draft.rotation] ?? draft.rotation })}
              {inbound.in_use && t('network.inbound.interruption', { count: senders.length })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction disabled={save.isPending} onClick={() => {
              setConfirm(false);
              save.mutate();
            }}>
              {t('common.save')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}

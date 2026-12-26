import type { FormEvent, ReactNode } from 'react';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@shared/components/ui/input';
import { Button } from '@shared/components/ui/button';
import { toast } from '@shared/components/ui/toast-manager';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { NetworkInbound } from '@/api/api-client';

import { messageLine } from '@/utils/message-line';
import { useApiClient } from '@/api/api-client-context';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { describeRequestError } from '@/components/error-notice';
import { SettingsCard, SettingsField } from '@/components/settings-field';

type Field = 'port' | 'serverName';

/** The first field the panel would refuse, checked before saving. */
function invalidField(port: string, serverName: string): Field | null {
  const value = Number(port);
  if (!Number.isInteger(value) || value < 1 || value > 65535) return 'port';
  if (!/^(?=.{1,253}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d-]{2,63}$/i.test(serverName.trim())) return 'serverName';
  return null;
}

/**
 * Where the node's network inbound listens and the site whose handshake it
 * borrows. The panel applies changes to both ends of active links.
 */
export function NodeNetworkCard({ inbound, picker }: { inbound: NetworkInbound; picker: ReactNode }) {
  const { t } = useTranslation();
  const client = useApiClient();
  const cache = useQueryClient();
  const [port, setPort] = useState(String(inbound.port));
  const [serverName, setServerName] = useState(inbound.server_name);
  const [invalid, setInvalid] = useState<Field | null>(null);
  const [message, setMessage] = useState('');
  const changed = { port: port !== String(inbound.port), serverName: serverName !== inbound.server_name };
  const unsaved = Object.values(changed).filter(Boolean).length;
  const reset = () => {
    setPort(String(inbound.port));
    setServerName(inbound.server_name);
    setInvalid(null);
    setMessage('');
  };
  const save = useMutation({
    mutationFn: () => client.updateNetworkInbound(inbound.node_id, {
      port: Number(port),
      server_name: serverName.trim(),
    }),
    onSuccess: () => {
      setMessage('');
      void cache.invalidateQueries({ queryKey: ['network'], exact: true });
      toast.add({ title: t('network.inbound.saved'), type: 'success' });
    },
    onError: error => setMessage(describeRequestError(error)),
  });
  useUnsavedChanges(unsaved > 0, reset, save.isPending, { allowSamePathNavigation: true });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (save.isPending) return;
    if (unsaved === 0) {
      setMessage(t('node.settings.unchanged'));
      return;
    }
    const field = invalidField(port, serverName);
    setInvalid(field);
    if (field !== null) {
      setMessage(t(`network.inbound.invalid.${field}`));
      return;
    }
    save.mutate();
  }

  function edit(field: Field, value: string) {
    if (field === 'port') setPort(value);
    else setServerName(value);
    if (invalid === field) {
      setInvalid(null);
      setMessage('');
    }
  }

  const line = message ? messageLine(message) : unsaved > 0 ? t('node.settings.unsaved', { count: unsaved }) : '';
  return (
    <form className='grid min-h-0 min-w-0 grid-rows-1' noValidate onSubmit={submit}>
      <SettingsCard
        picker={picker}
        footer={(
          <>
            <p className={message && invalid !== null ? 'min-w-0 flex-1 truncate text-sm text-[var(--color-danger-text)]' : 'min-w-0 flex-1 truncate text-sm text-muted-foreground'} role='status' title={message ? line : undefined}>{line}</p>
            <Button onClick={reset} type='button' variant='outline'>{t('node.settings.reset')}</Button>
            <Button type='submit'>{t(save.isPending ? 'node.settings.saving' : 'node.settings.save')}</Button>
          </>
        )}
        title={t('network.inbound.title')}
      >
        <SettingsField changed={changed.port} help={t('network.inbound.portHelp')} id='network-port' invalid={invalid === 'port'} label={t('network.inbound.port')}>
          <Input aria-invalid={invalid === 'port' || undefined} className='font-mono' id='network-port' inputMode='numeric' max={65535} min={1} onChange={event => edit('port', event.target.value)} type='number' value={port} />
        </SettingsField>
        <SettingsField changed={changed.serverName} help={t('network.inbound.serverNameHelp')} id='network-server-name' invalid={invalid === 'serverName'} label={t('network.inbound.serverName')}>
          <Input aria-invalid={invalid === 'serverName' || undefined} autoComplete='off' className='font-mono' id='network-server-name' maxLength={253} onChange={event => edit('serverName', event.target.value)} spellCheck={false} value={serverName} />
        </SettingsField>
      </SettingsCard>
    </form>
  );
}

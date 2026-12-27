import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { useMemo, useRef, useState } from 'react';
import { Input } from '@shared/components/ui/input';
import { Button } from '@shared/components/ui/button';
import { Switch } from '@shared/components/ui/switch';
import { toast } from '@shared/components/ui/toast-manager';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@shared/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFields, DialogFooter, DialogHeader, DialogTitle } from '@shared/components/ui/dialog';

import type { SubscriptionProfile, SubscriptionProfileSave } from '@/api/api-client';

import { queries } from '@/api/queries';
import { ApiRequestError } from '@/api/api-client';
import { useApiClient } from '@/api/api-client-context';
import { InfoTooltip } from '@/components/info-tooltip';
import { RegionError } from '@/components/region-state';
import { useDialogProblem } from '@/hooks/use-dialog-problem';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { describeRequestError } from '@/components/error-notice';
import { useHeldQueryError } from '@/hooks/use-held-query-error';
import { SubscriptionContentState } from '@/components/subscription-content-state';

type Field = keyof SubscriptionProfileSave;
const FIELDS: readonly Field[] = ['name', 'update_hours', 'direct_dns', 'lan_direct', 'block_stun'];
const HOURS = [1, 3, 6, 12, 24, 48, 72] as const;
const DNS = ['alidns', 'dnspod', 'cloudflare', 'google', 'system'] as const;
const sectionHeading = 'mb-3 flex items-center gap-3 text-compact font-medium text-muted-foreground after:h-px after:flex-1 after:bg-border';

function writable({ updated_at: _version, ...fields }: SubscriptionProfile): SubscriptionProfileSave {
  return fields;
}

export function SubscriptionSettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useApiClient();
  const cache = useQueryClient();
  const profile = useQuery({ ...queries.profile(client), enabled: open });
  const profileError = useHeldQueryError(profile);
  const problem = useDialogProblem<'name'>(open);
  const nameRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<SubscriptionProfileSave | null>(null);
  const saved = useMemo(() => profile.data ? writable(profile.data) : null, [profile.data]);
  const value = draft ?? saved;
  const changed = new Set(value && saved ? FIELDS.filter(field => value[field] !== saved[field]) : []);

  const save = useMutation({
    mutationFn: (next: SubscriptionProfileSave) => client.saveSubscriptionProfile(next, profile.data!.updated_at),
    onSuccess: (result) => {
      cache.setQueryData(['profile'], result);
      void cache.invalidateQueries({ queryKey: ['preview'] });
      close();
      toast.add({ title: t('subscriptions.profile.saved'), type: 'success' });
    },
    onError: (error) => {
      if (error instanceof ApiRequestError && error.status === 412) {
        problem.report(t('subscriptions.profile.stale'), { type: 'warning' });
        void profile.refetch();
        return;
      }
      problem.report(t('subscriptions.profile.saveFailed'), { description: describeRequestError(error) });
    },
  });
  function close() {
    problem.clear();
    setDraft(null);
    onClose();
  }
  useUnsavedChanges(changed.size > 0, close, save.isPending);

  function update<K extends Field>(field: K, next: SubscriptionProfileSave[K]) {
    if (!value || !saved) return;
    problem.clear();
    const result = { ...value, [field]: next };
    setDraft(FIELDS.every(each => result[each] === saved[each]) ? null : result);
  }

  function submit() {
    if (!value || changed.size === 0 || save.isPending) return;
    const name = value.name.trim();
    if (!name || new TextEncoder().encode(name).length > 128) {
      nameRef.current?.focus();
      problem.report(t(name ? 'subscriptions.profile.nameTooLong' : 'subscriptions.profile.nameMissing'), { field: 'name' });
      return;
    }
    save.mutate({ ...value, name });
  }

  function fieldLabel(id: string, name: Field, label: string, help: string) {
    return (
      <div className={cn(
        'relative flex min-h-7 items-center',
        changed.has(name) && 'before:absolute before:inset-y-1 before:-start-3 before:w-0.5 before:rounded-full before:bg-primary',
      )}
      >
        <span className='leading-snug select-none' id={id}>{label}</span>
        <InfoTooltip className='text-[var(--color-text-faint)] [&_svg]:size-3.5' label={label}>{help}</InfoTooltip>
      </div>
    );
  }

  let form;
  if (!value) {
    form = profile.isPending && !profileError
      ? <SubscriptionContentState loading />
      : <RegionError className='flex-1' error={profileError} reload={() => void profile.refetch()} title={t('subscriptions.profile.loadFailed')} />;
  } else {
    const intervals = HOURS.map(hours => ({ value: hours, label: t('subscriptions.profile.hours', { count: hours }) }));
    const resolvers = DNS.map(dns => ({ value: dns, label: t(`subscriptions.profile.dnsChoice.${dns}`) }));
    form = (
      <>
        <h3 className={sectionHeading}>{t('subscriptions.profile.basics')}</h3>
        <DialogFields className='min-[521px]:grid-cols-[8.5rem_minmax(0,1fr)]'>
          {fieldLabel('profile-name-label', 'name', t('subscriptions.profile.name'), t('subscriptions.profile.nameHelp'))}
          <Input
            aria-invalid={problem.invalid('name')}
            autoComplete='off'
            aria-labelledby='profile-name-label'
            maxLength={128}
            onChange={event => update('name', event.target.value)}
            ref={nameRef}
            spellCheck={false}
            value={value.name}
          />
          {fieldLabel('profile-hours-label', 'update_hours', t('subscriptions.profile.interval'), t('subscriptions.profile.intervalHelp'))}
          <Select items={intervals} onValueChange={next => next && update('update_hours', next)} value={value.update_hours}>
            <SelectTrigger aria-labelledby='profile-hours-label'><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {intervals.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
        </DialogFields>
        <h3 className={cn(sectionHeading, 'mt-5')}>{t('subscriptions.profile.network')}</h3>
        <DialogFields className='min-[521px]:grid-cols-[8.5rem_minmax(0,1fr)]'>
          {fieldLabel('profile-dns-label', 'direct_dns', t('subscriptions.profile.dns'), t('subscriptions.profile.dnsHelp'))}
          <Select items={resolvers} onValueChange={next => next && update('direct_dns', next)} value={value.direct_dns}>
            <SelectTrigger aria-labelledby='profile-dns-label'><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {resolvers.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
        </DialogFields>
        <div className='mt-2'>
          <div className='flex items-center justify-between gap-3'>
            {fieldLabel('profile-lan-label', 'lan_direct', t('subscriptions.profile.lan'), t('subscriptions.profile.lanHelp'))}
            <Switch className='-me-3' checked={value.lan_direct} aria-labelledby='profile-lan-label' onCheckedChange={checked => update('lan_direct', checked)} />
          </div>
          <div className='flex items-center justify-between gap-3'>
            {fieldLabel('profile-stun-label', 'block_stun', t('subscriptions.profile.stun'), t('subscriptions.profile.stunHelp'))}
            <Switch className='-me-3' checked={value.block_stun} aria-labelledby='profile-stun-label' onCheckedChange={checked => update('block_stun', checked)} />
          </div>
        </div>
      </>
    );
  }

  return (
    <Dialog open={open} onOpenChange={next => {
      if (!next && !save.isPending) close();
    }}>
      <DialogContent className='grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden'>
        <DialogHeader>
          <DialogTitle>{t('subscriptions.profile.settings')}</DialogTitle>
          <DialogDescription className='text-compact'>{t('subscriptions.profile.scope')}</DialogDescription>
        </DialogHeader>
        <form className='contents' onSubmit={event => {
          event.preventDefault();
          submit();
        }}>
          <ScrollArea className='-mx-(--dialog-inset)' contentClassName='px-(--dialog-inset)'>
            <fieldset disabled={save.isPending} className='min-w-0'>
              {form}
            </fieldset>
          </ScrollArea>
          <DialogFooter>
            <Button disabled={save.isPending} onClick={close} type='button' variant='outline'>{t('common.cancel')}</Button>
            <Button disabled={save.isPending || !changed.size} type='submit'>
              {t(save.isPending ? 'subscriptions.profile.saving' : 'subscriptions.profile.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

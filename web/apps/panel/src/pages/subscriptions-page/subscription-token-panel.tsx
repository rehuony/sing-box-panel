import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { Input } from '@shared/components/ui/input';
import { Button } from '@shared/components/ui/button';
import { EM_DASH } from '@shared/lib/telemetry-format';
import { dateTimeFormat } from '@shared/lib/format-time';
import { toast } from '@shared/components/ui/toast-manager';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { verticalListSortingStrategy } from '@dnd-kit/sortable';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@shared/components/ui/table';
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@shared/components/ui/input-group';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@shared/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFields, DialogFooter, DialogHeader, DialogTitle } from '@shared/components/ui/dialog';
import { Check, CirclePlus, Copy, GripVertical, KeyRound, Link2, MoreHorizontal, Power, PowerOff, RefreshCw, Search, Trash2 } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@shared/components/ui/dropdown-menu';

import type { CreatedSubscriptionToken, SubscriptionClient, SubscriptionToken } from '@/api/api-client';

import { IconAction } from '@/components/icon-action';
import { subscriptionClients } from '@/api/api-client';
import { useApiClient } from '@/api/api-client-context';
import { SearchField } from '@/components/search-field';
import { usePhoneLayout } from '@/hooks/use-phone-layout';
import { DateTimeField } from '@/components/date-time-field';
import { useDialogProblem } from '@/hooks/use-dialog-problem';
import { ToolbarActions } from '@/components/workspace-toolbar';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { FilterPopover, StripAction } from '@/components/title-strip';
import { SubscriptionContentState } from '@/components/subscription-content-state';
import { SortableTableHead, SortableTableRow, SortContext } from '@/components/sortable';
import { describeRequestError, ErrorNotice, toastFailure } from '@/components/error-notice';

import type { useSubscriptionTokens } from './use-subscription-tokens';

import { QRCode } from './qr-code';
import { buildPublicSubscriptionURL } from './public-subscription-url';

type KeyAction = 'rotate' | 'delete';
/** What a key action failed to do. */
type KeyFailure = KeyAction | 'enable' | 'disable' | 'reveal' | 'copy';

/** How long a new key lasts: never, a number of days from now, or a chosen time. */
type Expiry = 'never' | '1' | '7' | '30' | '90' | '365' | 'custom';
const expiries: Expiry[] = ['never', '1', '7', '30', '90', '365', 'custom'];

export function SubscriptionTokenPanel({ list, active = true, toolbarTarget }: {
  /** Every key in its saved order, which the page holds. */
  list: ReturnType<typeof useSubscriptionTokens>;
  active?: boolean;
  toolbarTarget?: HTMLElement | null;
}) {
  const { t, i18n } = useTranslation();
  const client = useApiClient();
  const { error, items, loading, move, refresh } = list;
  const [search, setSearch] = useState('');
  const phone = usePhoneLayout();
  const query = search.trim().toLowerCase();
  const visible = query
    ? items.filter(key => key.label.toLowerCase().includes(query) || key.last_address?.toLowerCase().includes(query))
    : items;
  const sortItems = visible.map(key => ({ id: key.id, label: key.label }));
  const [creating, setCreating] = useState(false);
  const [label, setLabel] = useState('');
  const [expiry, setExpiry] = useState<Expiry>('never');
  const [expiresAt, setExpiresAt] = useState<Date | null>(null);
  // The earliest time a chosen expiry may take, read when the choice opens.
  const [earliest, setEarliest] = useState(() => new Date());
  const [limit, setLimit] = useState('');
  // A form problem marks the field it focuses; a refused request marks none.
  const formProblem = useDialogProblem<'name' | 'expiry' | 'quota'>(creating);
  const [issued, setIssued] = useState<{ key: CreatedSubscriptionToken; kind: 'created' | 'rotated' | 'viewed' } | null>(null);
  const [copied, setCopied] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const quotaRef = useRef<HTMLInputElement>(null);
  const [confirmation, setConfirmation] = useState<{ action: KeyAction; key: SubscriptionToken } | null>(null);
  const [busy, setBusy] = useState(false);
  function resetForm() {
    setLabel('');
    setExpiry('never');
    setExpiresAt(null);
    setLimit('');
    formProblem.clear();
  }
  useUnsavedChanges(creating && (label !== '' || expiry !== 'never' || limit !== ''), () => {
    setCreating(false);
    resetForm();
  }, busy);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(setCopied, 1500, false);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const operationRef = useRef(0);
  useEffect(() => () => {
    operationRef.current++;
  }, []);

  /** A failed key action, titled by the action. */
  const report = useCallback((failure: KeyFailure, reason: unknown) => toastFailure(t(`subscriptions.keys.failed.${failure}`), reason), [t]);

  /** A key's state and the colour its dot takes: usable, used up or expired, paused, or revoked. */
  function keyState(key: SubscriptionToken): { label: string; tone: string } {
    if (key.revoked_at) return { label: t('subscriptions.token.state.revoked'), tone: 'text-[var(--color-danger-text)]' };
    if (!key.enabled) return { label: t('subscriptions.token.state.disabled'), tone: 'text-muted-foreground' };
    if (key.download_limit !== undefined && key.body_response_count >= key.download_limit) {
      return { label: t('subscriptions.keys.exhausted'), tone: 'text-[var(--color-warning-text)]' };
    }
    return key.active
      ? { label: t('subscriptions.token.state.active'), tone: 'text-[var(--color-success-text)]' }
      : { label: t('subscriptions.token.state.expired'), tone: 'text-[var(--color-warning-text)]' };
  }
  function formatTime(value: string) {
    // Fixed-width local timestamps keep the three dates aligned, including the expiry time.
    return dateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
  }
  function formatDate(value?: string) {
    return value ? formatTime(value) : t('subscriptions.keys.unlimited');
  }
  function usage(key: SubscriptionToken) {
    return `${key.body_response_count} / ${key.download_limit ?? '∞'}`;
  }
  function expiryDate(choice: Exclude<Expiry, 'never' | 'custom'>) {
    return new Date(Date.now() + Number(choice) * 86_400_000);
  }
  function expiryLabel(choice: Expiry) {
    if (choice === 'never') return t('subscriptions.keys.expiryNever');
    if (choice === 'custom') return t('subscriptions.keys.expiryCustom');
    if (choice === '365') return t('subscriptions.keys.expiryYear');
    return t('subscriptions.keys.expiryDays', { count: Number(choice) });
  }
  /** Saying why the form cannot be saved focuses the field at fault. */
  function refuse(field: 'name' | 'expiry' | 'quota', message: string, description?: string) {
    formProblem.report(message, { description, field });
    if (field === 'name') nameRef.current?.focus();
    else if (field === 'quota') quotaRef.current?.focus();
    else document.getElementById('key-expiry')?.focus();
  }
  async function create() {
    if (busy) return;
    if (!label.trim()) return refuse('name', t('subscriptions.keys.nameRequired'));
    let expires: Date | undefined;
    if (expiry === 'custom') {
      if (!expiresAt) return refuse('expiry', t('subscriptions.keys.expiryMissing'));
      if (expiresAt.getTime() <= Date.now()) return refuse('expiry', t('subscriptions.keys.expiryPast'));
      expires = expiresAt;
    } else if (expiry !== 'never') {
      expires = expiryDate(expiry);
    }
    const quota = limit.trim();
    const downloadLimit = quota === '' ? undefined : Number(quota);
    if (downloadLimit !== undefined && (!/^\d+$/.test(quota) || downloadLimit < 1 || downloadLimit > 1_000_000_000)) {
      return refuse('quota', t('subscriptions.keys.quotaInvalid'), t('subscriptions.keys.quotaUnlimited'));
    }
    setBusy(true);
    formProblem.clear();
    try {
      const result = await client.createSubscriptionToken({
        label: label.trim(), expiresAt: expires?.toISOString(), downloadLimit,
      });
      setCreating(false);
      setIssued({ key: result, kind: 'created' });
      refresh();
      resetForm();
    } catch (reason) {
      formProblem.report(t('subscriptions.keys.failed.create'), { description: describeRequestError(reason) });
    } finally {
      setBusy(false);
    }
  }
  async function run(action: KeyAction | 'toggle', key: SubscriptionToken) {
    if (busy) return;
    // What the action does to this key, which its toasts name.
    const outcome = action === 'toggle' ? (key.enabled ? 'disable' : 'enable') : action;
    setBusy(true);
    try {
      if (action === 'rotate') {
        const result = await client.rotateSubscriptionToken(key.id);
        setIssued({ key: { metadata: result.created, token: result.token }, kind: 'rotated' });
      } else if (action === 'delete') {
        await client.deleteSubscriptionToken(key.id);
      } else {
        await client.setSubscriptionTokenEnabled(key.id, !key.enabled);
      }
      setConfirmation(null);
      refresh();
      // A rotated key shows its new secret instead.
      if (outcome !== 'rotate') toast.add({ title: t(`subscriptions.keys.changed.${outcome}`, { name: key.label }), type: 'success' });
    } catch (reason) {
      report(outcome, reason);
    } finally {
      setBusy(false);
    }
  }
  async function reveal(key: SubscriptionToken) {
    if (busy) return;
    const generation = operationRef.current;
    setBusy(true);
    try {
      const secret = await client.getSubscriptionTokenSecret(key.id);
      if (generation === operationRef.current) setIssued({ key: { metadata: key, token: secret.token }, kind: 'viewed' });
    } catch (reason) {
      if (generation === operationRef.current) report('reveal', reason);
    } finally {
      if (generation === operationRef.current) setBusy(false);
    }
  }
  /** Reads the key's secret and copies its link, which the client takes for its User-Agent. */
  async function copyLink(key: SubscriptionToken) {
    if (busy) return;
    try {
      const secret = await client.getSubscriptionTokenSecret(key.id);
      await navigator.clipboard.writeText(buildPublicSubscriptionURL(secret.token));
      toast.add({ title: t('subscriptions.token.secret.copied'), type: 'success' });
    } catch (reason) {
      report('copy', reason);
    }
  }

  async function copy(value: string) {
    const generation = operationRef.current;
    try {
      await navigator.clipboard.writeText(value);
      if (generation !== operationRef.current) return;
      setCopied(true);
      toast.add({ title: t('subscriptions.token.secret.copied'), type: 'success' });
    } catch (reason) {
      if (generation === operationRef.current) report('copy', reason);
    }
  }

  // The floating row keeps the table's column widths, including the columns hidden on narrow screens.
  const header = (
    <TableHeader>
      <TableRow className='[&>th:nth-child(2)]:ps-1'>
        <SortableTableHead />
        <TableHead>{t('subscriptions.common.name')}</TableHead>
        <TableHead className='w-24 sm:w-32'>{t('subscriptions.common.state')}</TableHead>
        <TableHead className='w-[max(10rem,17%)] max-lg:hidden'>{t('subscriptions.keys.address')}</TableHead>
        <TableHead className='w-[max(10.5rem,18%)] max-[720px]:hidden'>{t('subscriptions.keys.lastUsed')}</TableHead>
        <TableHead className='w-[max(10.5rem,17%)] max-[880px]:hidden'>{t('subscriptions.keys.expiry')}</TableHead>
        <TableHead className='w-28 text-end max-sm:hidden'>{t('subscriptions.keys.downloads')}</TableHead>
        <TableHead className='w-26 max-sm:w-23'><span className='sr-only'>{t('subscriptions.common.actions')}</span></TableHead>
      </TableRow>
    </TableHeader>
  );

  function keyCells(key: SubscriptionToken) {
    const state = keyState(key);
    const lastUsed = key.last_used_at ? formatTime(key.last_used_at) : EM_DASH;
    const expires = formatDate(key.expires_at);
    const revoked = Boolean(key.revoked_at);
    return (
      <>
        <TableCell>
          <button
            aria-haspopup='dialog'
            className='block w-full cursor-pointer truncate text-start font-medium outline-none'
            data-row-title=''
            onClick={() => void reveal(key)}
            title={key.label}
            type='button'
          >
            {key.label}
          </button>
        </TableCell>
        <TableCell>
          <span className={cn('inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap', state.tone)}>
            <span aria-hidden='true' className='size-1.5 flex-none rounded-full bg-current' />
            {state.label}
          </span>
        </TableCell>
        <TableCell className='max-lg:hidden' kind='data' title={key.last_address}>{key.last_address ?? EM_DASH}</TableCell>
        <TableCell className='max-[720px]:hidden' kind='data' title={lastUsed}>{lastUsed}</TableCell>
        <TableCell
          className={cn('max-[880px]:hidden', !key.expires_at && 'font-[family-name:var(--font-body)] text-sm')}
          kind='data'
          title={expires}
        >
          {expires}
        </TableCell>
        <TableCell className='max-sm:hidden' kind='number'>{usage(key)}</TableCell>
        <TableCell kind='actions'>
          {/* A revoked key can only be deleted. */}
          {revoked
            ? null
            : (
                <IconAction disabled={busy || loading} label={t('subscriptions.keys.copyLink', { name: key.label })} onClick={() => void copyLink(key)}>
                  <Link2 aria-hidden='true' />
                </IconAction>
              )}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={(
                <IconAction
                  className='data-popup-open:bg-[var(--color-hover)] data-popup-open:text-foreground'
                  label={t('subscriptions.keys.more', { name: key.label })}
                />
              )}
            >
              <MoreHorizontal aria-hidden='true' />
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end' className='w-auto min-w-40'>
              {!revoked && (
                <>
                  <DropdownMenuGroup>
                    <DropdownMenuItem disabled={busy || loading} onClick={() => void run('toggle', key)}>
                      {key.enabled ? <PowerOff aria-hidden='true' /> : <Power aria-hidden='true' />}
                      {t(key.enabled ? 'subscriptions.common.disable' : 'subscriptions.common.enable')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setConfirmation({ action: 'rotate', key })}>
                      <RefreshCw aria-hidden='true' />
                      {t('subscriptions.token.action.rotate.title')}
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuGroup>
                <DropdownMenuItem onClick={() => setConfirmation({ action: 'delete', key })} variant='destructive'>
                  <Trash2 aria-hidden='true' />
                  {t('subscriptions.token.action.delete.title')}
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      </>
    );
  }

  const searchField = <SearchField className={phone ? 'flex-none' : undefined} label={t('subscriptions.keys.search')} onValueChange={setSearch} value={search} />;
  return (
    <section className='min-h-full min-w-0 flex h-full min-h-0 flex-col' aria-label={t('subscriptions.tabs.keys')}>
      <ToolbarActions active={active} target={toolbarTarget}>
        {phone
          ? (
              <FilterPopover active={search !== ''} icon={<Search aria-hidden='true' />} label={t('subscriptions.keys.search')}>
                {searchField}
              </FilterPopover>
            )
          : searchField}
        <StripAction
          disabled={busy}
          icon={<CirclePlus aria-hidden='true' data-icon='inline-start' />}
          label={t('subscriptions.keys.create')}
          onClick={() => setCreating(true)}
        />
      </ToolbarActions>
      {error ? <ErrorNotice error={error} title={t('subscriptions.token.loadFailed')} /> : null}
      {/*
        One short reading a cell: a row opens the key's details, its state and dates read from the start, its
        downloads end the readings and its actions end the row; a phone keeps the name, state and actions.
      */}
      <ScrollArea aria-busy={loading} className='min-h-0 flex-1' contentClassName='flex flex-col'>
        <Table>
          {header}
          <TableBody>
            <SortContext
              ended={t('common.orderUpdated')}
              instructions={t('common.reorderInstructions')}
              items={sortItems}
              onMove={move}
              renderOverlay={(id) => {
                const dragged = visible.find(each => each.id === id);
                if (!dragged) return null;
                return (
                  <Table aria-hidden='true' className='cursor-grabbing rounded-[var(--radius-control)] border-separate border-spacing-0 bg-popover shadow-[var(--shadow-panel)] [&>thead]:collapse' inert>
                    {header}
                    <TableBody>
                      <TableRow className='border-0 [&>td:nth-child(2)]:ps-1'>
                        <TableCell className='ps-3 pe-0 max-sm:ps-2 max-sm:pe-0'>
                          <GripVertical className='mx-1.5 size-4 text-[var(--color-text-faint)]' />
                        </TableCell>
                        {keyCells(dragged)}
                      </TableRow>
                    </TableBody>
                  </Table>
                );
              }}
              strategy={verticalListSortingStrategy}
            >
              {visible.map(key => (
                <SortableTableRow
                  id={key.id}
                  interactive
                  key={key.id}
                  label={key.label}
                  sortable={!query}
                  onClick={(event) => {
                    // The row opens the key's details; its buttons and their floating layers do their own work.
                    const target = event.target as Element;
                    if (event.currentTarget.contains(target) && !target.closest('button')) void reveal(key);
                  }}
                >
                  {keyCells(key)}
                </SortableTableRow>
              ))}
            </SortContext>
          </TableBody>
        </Table>
        {items.length === 0 && (loading
          ? <SubscriptionContentState loading />
          : !error && <SubscriptionContentState kind='keys' title={t('subscriptions.keys.empty')} />)}
        {items.length > 0 && visible.length === 0 && <SubscriptionContentState kind='search' title={t('subscriptions.keys.noMatches')} />}
      </ScrollArea>

      <Dialog open={creating} onOpenChange={open => {
        if (!busy) setCreating(open);
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('subscriptions.keys.create')}</DialogTitle>
            <DialogDescription className='sr-only'>{t('subscriptions.keys.shared')}</DialogDescription>
          </DialogHeader>
          <form className='contents' noValidate onSubmit={event => {
            event.preventDefault();
            void create();
          }}>
            <DialogFields>
              <label htmlFor='key-name'>{t('subscriptions.common.name')}</label>
              <Input
                aria-invalid={formProblem.invalid('name')}
                id='key-name'
                maxLength={128}
                onChange={event => {
                  setLabel(event.target.value);
                  formProblem.clear();
                }}
                ref={nameRef}
                value={label}
              />
              <label htmlFor='key-expiry'>{t('subscriptions.keys.expiry')}</label>
              {expiry === 'custom'
                ? (
                    <DateTimeField
                      clearLabel={t('subscriptions.keys.backToPresets')}
                      defaultOpen
                      id='key-expiry'
                      invalid={formProblem.invalid('expiry')}
                      min={earliest}
                      onChange={(value) => {
                        setExpiresAt(value);
                        formProblem.clear();
                      }}
                      onClear={() => {
                        setExpiry('never');
                        setExpiresAt(null);
                        formProblem.clear();
                      }}
                      value={expiresAt}
                    />
                  )
                : (
                    <Select<Expiry>
                      items={expiries.map(value => ({ value, label: expiryLabel(value) }))}
                      onValueChange={(next) => {
                        if (next === null) return;
                        if (next === 'custom') setEarliest(new Date());
                        setExpiry(next);
                        formProblem.clear();
                      }}
                      value={expiry}
                    >
                      <SelectTrigger id='key-expiry'>
                        <SelectValue />
                        {expiry === 'never'
                          ? null
                          : (
                              <span className='ms-auto flex-none ps-2 text-xs text-muted-foreground'>
                                {t('subscriptions.keys.expiresOn', { date: expiryDate(expiry).toLocaleDateString(i18n.resolvedLanguage, { dateStyle: 'medium' }) })}
                              </span>
                            )}
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {expiries.map(value => (
                            <SelectItem key={value} value={value}>{expiryLabel(value)}</SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  )}
              <label htmlFor='key-quota'>{t('subscriptions.keys.quota')}</label>
              <InputGroup>
                <InputGroupInput
                  aria-invalid={formProblem.invalid('quota')}
                  id='key-quota'
                  inputMode='numeric'
                  onChange={event => {
                    setLimit(event.target.value);
                    formProblem.clear();
                  }}
                  placeholder={t('subscriptions.keys.unlimited')}
                  ref={quotaRef}
                  value={limit}
                />
                <InputGroupAddon align='inline-end'>
                  <InputGroupText>{t('subscriptions.keys.quotaUnit')}</InputGroupText>
                </InputGroupAddon>
              </InputGroup>
            </DialogFields>
            <DialogFooter>
              <Button type='button' variant='outline' disabled={busy} onClick={() => setCreating(false)}>{t('subscriptions.keys.cancel')}</Button>
              <Button aria-busy={busy || undefined} type='submit'>{t('subscriptions.keys.create')}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={issued !== null} onOpenChange={open => {
        if (!open) {
          setIssued(null);
          operationRef.current++;
        }
      }}>
        <DialogContent className='w-[calc(100%-2rem)]' size={issued?.kind === 'viewed' ? 'wide' : 'default'}>
          {issued
            ? (
                <IssuedKey
                  copied={copied}
                  formatDate={formatDate}
                  formatTime={formatTime}
                  issued={issued}
                  onCopy={value => void copy(value)}
                  onDone={() => {
                    setIssued(null);
                    operationRef.current++;
                  }}
                  state={keyState(issued.key.metadata)}
                  usage={usage}
                />
              )
            : null}
        </DialogContent>
      </Dialog>

      <Dialog open={confirmation !== null} onOpenChange={open => {
        if (!open && !busy) setConfirmation(null);
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirmation ? t(`subscriptions.token.action.${confirmation.action}.title`) : ''}</DialogTitle>
            <DialogDescription>
              {confirmation ? t(`subscriptions.token.action.${confirmation.action}.prompt`, { name: confirmation.key.label }) : ''}
            </DialogDescription>
          </DialogHeader>
          {confirmation
            ? (
                <DialogFooter>
                  <Button variant='outline' disabled={busy} onClick={() => setConfirmation(null)}>{t('subscriptions.keys.cancel')}</Button>
                  <Button variant={confirmation.action === 'delete' ? 'destructive' : 'default'} disabled={busy} onClick={() => void run(confirmation.action, confirmation.key)}>{t(`subscriptions.token.action.${confirmation.action}.name`)}</Button>
                </DialogFooter>
              )
            : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** A fact of the key: its label above its value, the value in the data face when it is data. */
function KeyFact({ label, value, data = false }: { label: string; value: string; data?: boolean }) {
  return (
    <div className='min-w-0'>
      <dt className='text-xs text-[var(--color-text-faint)]'>{label}</dt>
      <dd className={cn('truncate text-compact text-[var(--color-text-secondary)]', data && 'font-[family-name:var(--font-data)] tabular-nums')} title={value}>
        {value}
      </dd>
    </div>
  );
}

/**
 * A key's secret and what governs it. Viewed, the key's name heads it with its
 * state, the secret follows on one line with its copy action, then when it was
 * made and last used, its expiry and downloads. Created or rotated, a mark and
 * the outcome head it over the key's name, the secret follows, and Done
 * acknowledges it.
 */
function IssuedKey({ issued, state, copied, onCopy, onDone, formatDate, formatTime, usage }: {
  issued: { key: CreatedSubscriptionToken; kind: 'created' | 'rotated' | 'viewed' };
  state: { label: string; tone: string };
  copied: boolean;
  onCopy: (link: string) => void;
  onDone: () => void;
  formatDate: (value?: string) => string;
  formatTime: (value: string) => string;
  usage: (key: SubscriptionToken) => string;
}) {
  const { t } = useTranslation();
  const key = issued.key.metadata;
  const [linkClient, setLinkClient] = useState<SubscriptionClient | ''>('');
  const link = buildPublicSubscriptionURL(issued.key.token, linkClient || undefined);
  const secret = (
    // One line, cut at its end; the full key reads on hover and Copy takes all of it. Without
    // min-w-0 the dialog's grid would widen to the whole key instead.
    <div className='flex h-11 min-w-0 items-center gap-3 rounded-lg border bg-[var(--color-surface-raised)] ps-3.5 pe-1.5'>
      <code className='min-w-0 flex-1 truncate font-[family-name:var(--font-data)] text-compact' title={link}>{link}</code>
      <Button
        className={cn('flex-none', copied && 'text-[var(--color-success-text)] hover:text-[var(--color-success-text)]')}
        onClick={() => onCopy(link)}
        size='sm'
        type='button'
        variant='outline'
      >
        {copied ? <Check aria-hidden='true' data-icon='inline-start' /> : <Copy aria-hidden='true' data-icon='inline-start' />}
        {t(copied ? 'subscriptions.token.secret.copied' : 'subscriptions.token.secret.copy')}
      </Button>
    </div>
  );
  if (issued.kind === 'viewed') {
    return (
      <>
        <DialogHeader>
          <DialogTitle className='flex min-w-0 items-center gap-2.5'>
            <span className='min-w-0 truncate'>{key.label}</span>
            <span className={cn('inline-flex flex-none items-center gap-1.5 text-xs font-medium whitespace-nowrap', state.tone)}>
              <span aria-hidden='true' className='size-1.5 rounded-full bg-current' />
              {state.label}
            </span>
          </DialogTitle>
          <DialogDescription className='sr-only'>{t('subscriptions.keys.key')}</DialogDescription>
        </DialogHeader>
        <div className='grid min-w-0 items-center gap-5 sm:grid-cols-[minmax(0,1fr)_auto] max-sm:[&>svg]:justify-self-center'>
          <div className='flex min-w-0 flex-col gap-3'>
            <span className='text-compact font-medium text-muted-foreground'>{t('subscriptions.keys.link')}</span>
            <Tabs onValueChange={value => setLinkClient(value as SubscriptionClient | '')} value={linkClient}>
              <TabsList
                aria-label={t('subscriptions.keys.linkClient')}
                className='h-(--control-height) w-full *:data-[slot=tabs-trigger]:px-1! *:data-[slot=tabs-trigger]:text-compact max-sm:*:data-[slot=tabs-trigger]:text-xs'
                variant='pill'
              >
                <TabsTrigger value=''>{t('subscriptions.keys.anyClient')}</TabsTrigger>
                {subscriptionClients.map(value => (
                  <TabsTrigger key={value} value={value}>{value}</TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {secret}
          </div>
          <QRCode label={t('subscriptions.keys.qrCode')} value={link} />
        </div>
        <dl className='grid min-w-0 grid-cols-2 justify-between gap-4 border-t pt-4 sm:grid-cols-[repeat(4,minmax(0,max-content))]'>
          <KeyFact data label={t('subscriptions.keys.createdAt')} value={formatTime(key.created_at)} />
          <KeyFact data label={t('subscriptions.keys.lastUsed')} value={key.last_used_at ? formatTime(key.last_used_at) : EM_DASH} />
          <KeyFact data={Boolean(key.expires_at)} label={t('subscriptions.keys.expiry')} value={formatDate(key.expires_at)} />
          <KeyFact data label={t('subscriptions.keys.downloads')} value={usage(key)} />
        </dl>
      </>
    );
  }
  return (
    <>
      <DialogHeader className='flex-row items-center gap-3.5 pe-9'>
        <span aria-hidden='true' className='flex size-10 flex-none items-center justify-center rounded-lg border border-[var(--color-success-border)] bg-[var(--color-success-soft)] text-[var(--color-success-text)]'>
          <KeyRound className='size-5' />
        </span>
        <div className='grid min-w-0 gap-0.5'>
          <DialogTitle className='pr-0'>{t(issued.kind === 'created' ? 'subscriptions.keys.created' : 'subscriptions.keys.rotated')}</DialogTitle>
          <DialogDescription className='truncate text-compact'>
            {issued.kind === 'created' ? key.label : `${key.label} · ${t('subscriptions.keys.rotatedNote')}`}
          </DialogDescription>
        </div>
      </DialogHeader>
      {secret}
      <DialogFooter>
        <Button onClick={onDone}>{t('subscriptions.keys.done')}</Button>
      </DialogFooter>
    </>
  );
}

import { useTranslation } from 'react-i18next';
import { Input } from '@shared/components/ui/input';
import { Slider } from '@shared/components/ui/slider';
import { Check, Languages, RefreshCw, RotateCcw } from 'lucide-react';
import { ToggleGroup, ToggleGroupItem } from '@shared/components/ui/toggle-group';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@shared/components/ui/input-group';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@shared/components/ui/select';

import type { PanelSettingsView } from '@/api/api-client';

import { IconAction } from '@/components/icon-action';
import { StripAction } from '@/components/title-strip';
import { FormActions } from '@/components/form-actions';
import { RegionError } from '@/components/region-state';
import { LoadingState } from '@/components/loading-state';
import { usePanelSettings } from '@/stores/panel-settings.store';
import { settingsLayout } from '@/components/settings-navigation';
import { DEFAULT_APPEARANCE, THEME_PRESETS } from '@/theme/appearance';
import { ReadOnlySetting, SettingsCard, SettingsCardState, SettingsField } from '@/components/settings-field';

import { ThemeChoices } from './theme-choices';
import { PanelSettingsStrip } from './panel-settings-strip';
import { PanelBackupSettings } from './panel-backup-settings';
import { PanelUpdateSettings } from './panel-update-settings';
import { useSettingsNavigation } from './settings-navigation';
import { AppearanceColorPicker } from './appearance-color-picker';
import { usePanelSettingsDraft } from './use-panel-settings-draft';

/** A whole number with its unit at the end of the field. */
function UnitInput({ id, unit, value, min, max, invalid, onChange }: {
  id: string;
  unit: string;
  value: number;
  min: number;
  max: number;
  invalid?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <InputGroup className='@lg/field-group:max-w-48'>
      <InputGroupInput aria-invalid={invalid || undefined} className='font-mono' id={id} inputMode='numeric' max={max} min={min} onChange={event => onChange(Number(event.target.value))} required type='number' value={value} />
      <InputGroupAddon align='inline-end'>{unit}</InputGroupAddon>
    </InputGroup>
  );
}

/** The backup intervals offered, with a saved one that is none of them. */
function scheduleChoices(current: number): number[] {
  const choices = [0, 6, 12, 24, 168];
  return choices.includes(current) ? choices : [...choices, current].sort((a, b) => a - b);
}

const settingsSurface = 'grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)_auto] overflow-hidden rounded-[var(--radius-card)] border bg-[var(--color-surface-translucent)]';

function SettingsEditor({ initial }: { initial: PanelSettingsView }) {
  const { t } = useTranslation();
  const { error, reload } = usePanelSettings();
  const {
    email, setEmail,
    preferences,
    service,
    github,
    clearGithub,
    changed,
    saving,
    invalidField,
    password,
    newPasswordError,
    passwordValid,
    colorValid,
    dirty,
    setPassword,
    passwordOpen,
    openPassword,
    closePassword,
    revert,
    setGithub,
    setClearGithub,
    update,
    updateService,
    appearance,
    submit,
  } = usePanelSettingsDraft(initial);
  const { section, reveal, rail, picker } = useSettingsNavigation(changed, invalidField);
  const input = (id: string) => ({ id, invalid: invalidField === id });
  const field = (id: string) => ({ ...input(id), changed: changed.has(id) });
  const days = t('panelSettings.days');
  const scheduleLabel = (hours: number) => {
    if (hours === 0) return t('panelSettings.backupScheduleOff');
    if (hours === 24) return t('panelSettings.backupScheduleDaily');
    if (hours === 168) return t('panelSettings.backupScheduleWeekly');
    return t('panelSettings.backupScheduleHours', { count: hours });
  };
  return (
    <form className={settingsLayout} noValidate onSubmit={event => {
      event.preventDefault();
      void submit(reveal);
    }}>
      {rail}
      <div className={settingsSurface}>
        {section === 'service' && (
          <SettingsCard
            picker={picker}
            mark={(
              <span className={initial.restart_required
                ? 'me-2 rounded-[var(--radius-pill)] border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-1.5 text-2xs leading-4 whitespace-nowrap text-[var(--color-warning-text)]'
                : 'me-2 rounded-[var(--radius-pill)] border border-[var(--color-border-strong)] px-1.5 text-2xs leading-4 whitespace-nowrap text-[var(--color-text-secondary)]'}
              >
                {t(initial.restart_required ? 'panelSettings.restartPending' : 'panelSettings.restartRequired')}
              </span>
            )}
            title={t('panelSettings.access')}
          >
            <SettingsField {...field('listen-host')} invalid={invalidField === 'listen-host' || invalidField === 'listen-port'} label={t('panelSettings.listenHost')}>
              <div className='flex items-center gap-2'>
                <Input aria-invalid={invalidField === 'listen-host' || undefined} className='min-w-0 flex-1 font-mono' id='listen-host' required spellCheck={false} value={preferences.listen_host} onChange={e => update('listen_host', e.target.value)} />
                <span aria-hidden='true' className='text-[var(--color-text-faint)]'>:</span>
                <Input aria-invalid={invalidField === 'listen-port' || undefined} aria-label={t('panelSettings.listenPort')} className='w-22 flex-none font-mono' id='listen-port' max={65535} min={1} required type='number' value={preferences.listen_port} onChange={e => update('listen_port', Number(e.target.value))} />
              </div>
            </SettingsField>
            <SettingsField {...field('origin')} help={t('panelSettings.originHelp')} label={t('panelSettings.origin')}>
              <Input aria-invalid={invalidField === 'origin' || undefined} className='font-mono' id='origin' placeholder='https://panel.example.com' spellCheck={false} type='url' value={preferences.external_origin} onChange={e => update('external_origin', e.target.value)} />
            </SettingsField>
            <SettingsField {...field('base-path')} help={t('panelSettings.basePathHelp')} label={t('panelSettings.basePath')}>
              <Input aria-invalid={invalidField === 'base-path' || undefined} className='font-mono' id='base-path' placeholder='/' spellCheck={false} value={service.base_path} onChange={e => updateService('base_path', e.target.value)} />
            </SettingsField>
            <SettingsField id='data-dir' help={t('panelSettings.dataDirHelp')} label={t('panelSettings.dataDir')}>
              <ReadOnlySetting id='data-dir' value={service.data_dir} />
            </SettingsField>
          </SettingsCard>
        )}

        {section === 'appearance' && (
          <SettingsCard
            picker={picker}
            actions={(
              <StripAction
                icon={<RotateCcw aria-hidden='true' data-icon='inline-start' />}
                label={t('panelSettings.reset')}
                onClick={() => appearance({ color: DEFAULT_APPEARANCE.color, radius: DEFAULT_APPEARANCE.radius })}
              />
            )}
            title={t('panelSettings.appearanceGroup')}
          >
            <SettingsField {...field('theme')} help={t('panelSettings.themeHelp')} label={t('panelSettings.theme')} stacked>
              <ThemeChoices value={preferences.appearance.theme} onChange={theme => appearance({ theme })} />
            </SettingsField>
            <SettingsField {...field('accent-color')} invalid={!colorValid || invalidField === 'accent-color'} label={t('panelSettings.color')}>
              <div className='flex flex-wrap items-center gap-x-3 gap-y-2 @lg/field-group:max-w-96'>
                <ToggleGroup aria-label={t('panelSettings.color')} className='@container/palette min-w-[min(100%,9rem)] flex-1 gap-0' value={[preferences.appearance.color]} onValueChange={values => {
                  if (values[0]) appearance({ color: values[0] });
                }}>
                  {THEME_PRESETS.map((color, index) => (
                    <ToggleGroupItem
                      aria-label={t(`panelSettings.colors.${index}`)}
                      className='min-w-0 flex-1 rounded-full border border-transparent p-0 focus-visible:border-foreground aria-pressed:bg-transparent'
                      key={color}
                      value={color}
                    >
                      <span className='flex size-6 items-center justify-center rounded-full text-white outline-offset-2 outline-primary group-aria-pressed/toggle:outline-1 @max-[14rem]/palette:size-5 @max-[11rem]/palette:size-4' style={{ backgroundColor: color }}>
                        {preferences.appearance.color === color && <Check aria-hidden='true' className='size-3.5' strokeWidth={3} />}
                      </span>
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                <AppearanceColorPicker id='accent-color' value={preferences.appearance.color} onChange={color => appearance({ color })} />
              </div>
            </SettingsField>
            <SettingsField {...field('radius')} help={t('panelSettings.radiusHelp')} label={t('panelSettings.radius')}>
              <div className='grid grid-cols-[minmax(0,1fr)_6.25rem] items-center gap-3 @lg/field-group:max-w-96'>
                <Slider
                  aria-label={t('panelSettings.radius')}
                  className='[&_[data-slot=slider-thumb]]:size-4 [&_[data-slot=slider-thumb]]:border-2 [&_[data-slot=slider-track]]:bg-border'
                  max={32}
                  min={0}
                  step={1}
                  value={[preferences.appearance.radius]}
                  onValueChange={value => appearance({ radius: Array.isArray(value) ? value[0]! : value })}
                />
                <UnitInput id='radius' invalid={invalidField === 'radius'} max={32} min={0} unit='px' value={preferences.appearance.radius} onChange={value => appearance({ radius: Math.max(0, Math.min(32, Math.round(value))) })} />
              </div>
            </SettingsField>
            <SettingsField {...field('language')} label={t('panelSettings.language')}>
              <Select value={preferences.language} onValueChange={value => {
                if (value) update('language', value);
              }}>
                <SelectTrigger className='@lg/field-group:max-w-96' id='language'>
                  <Languages aria-hidden='true' className='text-muted-foreground' />
                  <SelectValue>{preferences.language === 'zh-CN' ? '简体中文' : 'English'}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value='zh-CN'>简体中文</SelectItem>
                    <SelectItem value='en'>English</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </SettingsField>
          </SettingsCard>
        )}

        {section === 'retention' && (
          <SettingsCard picker={picker} title={t('panelSettings.retention')}>
            <SettingsField {...field('sample-retention')} label={t('panelSettings.sampleRetention')}>
              <UnitInput {...input('sample-retention')} max={366} min={1} unit={days} value={service.sample_retention_days} onChange={value => updateService('sample_retention_days', value)} />
            </SettingsField>
            <SettingsField {...field('runtime-history-retention')} help={t('panelSettings.runtimeHistoryRetentionHelp')} label={t('panelSettings.runtimeHistoryRetention')}>
              <UnitInput {...input('runtime-history-retention')} max={3650} min={1} unit={days} value={service.runtime_history_retention_days ?? 90} onChange={value => updateService('runtime_history_retention_days', value)} />
            </SettingsField>
            <SettingsField {...field('core-log-retention')} help={t('panelSettings.coreLogRetentionHelp')} label={t('panelSettings.coreLogRetention')}>
              <UnitInput {...input('core-log-retention')} max={3650} min={1} unit={days} value={service.core_log_retention_days ?? 7} onChange={value => updateService('core_log_retention_days', value)} />
            </SettingsField>
            <SettingsField {...field('core-log-max-files')} help={t('panelSettings.coreLogMaxFilesHelp')} label={t('panelSettings.coreLogMaxFiles')}>
              <UnitInput {...input('core-log-max-files')} max={1024} min={0} unit={t('panelSettings.files')} value={service.core_log_max_files ?? 0} onChange={value => updateService('core_log_max_files', value)} />
            </SettingsField>
            <SettingsField {...field('core-log-size')} label={t('panelSettings.coreLogSize')}>
              <UnitInput {...input('core-log-size')} max={1024} min={1} unit='MiB' value={service.core_log_max_file_size_mib ?? 32} onChange={value => updateService('core_log_max_file_size_mib', value)} />
            </SettingsField>
          </SettingsCard>
        )}

        {section === 'account' && (
          <SettingsCard picker={picker} title={t('panelSettings.account')}>
            <SettingsField {...field('admin-email')} label={t('panelSettings.adminEmail')}>
              <Input aria-invalid={invalidField === 'admin-email' || undefined} autoComplete='username' id='admin-email' inputMode='email' type='text' value={email} onChange={e => setEmail(e.target.value)} />
            </SettingsField>
            <SettingsField {...field('new-password')} help={t('panelSettings.passwordHelp')} invalid={!passwordValid} label={t('panelSettings.password')}>
              <InputGroup>
                {passwordOpen
                  ? (
                      <InputGroupInput
                        aria-describedby={!passwordValid ? 'password-error' : undefined}
                        aria-invalid={!passwordValid || undefined}
                        autoComplete='new-password'
                        autoFocus
                        className='font-[family-name:var(--font-data)] text-base placeholder:font-sans placeholder:text-sm md:text-base'
                        id='new-password'
                        placeholder={t('panelSettings.newPassword')}
                        type='password'
                        value={password}
                        onChange={e => setPassword(e.target.value)}
                      />
                    )
                  : <span aria-hidden='true' className='min-w-0 flex-1 truncate px-3 font-[family-name:var(--font-data)] text-base text-[var(--color-text-faint)] select-none'>••••••••••••</span>}
                <InputGroupAddon align='inline-end'>
                  <InputGroupButton className='h-(--control-height-xs)' onClick={passwordOpen ? closePassword : openPassword}>
                    {passwordOpen ? t('common.cancel') : t('panelSettings.changePassword')}
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
              {newPasswordError && <span className='sr-only' id='password-error'>{t(newPasswordError)}</span>}
            </SettingsField>
          </SettingsCard>
        )}

        {section === 'updates' && (
          <PanelUpdateSettings picker={picker}>
            <SettingsField {...field('github-token')} help={t('panelSettings.githubHelp')} label={t('panelSettings.github')}>
              {/* One field like its neighbours: a stored token reads as the password's dots,
                    and Remove sits inside the field's end. */}
              <InputGroup>
                <InputGroupInput
                  aria-description={initial.github_token_configured && !clearGithub ? t('panelSettings.configured') : undefined}
                  aria-invalid={invalidField === 'github-token' || undefined}
                  autoComplete='new-password'
                  // The token's dots, stored or typed, read as the password's: the data face at 16px.
                  className={clearGithub ? undefined : 'font-[family-name:var(--font-data)] text-base placeholder:text-[var(--color-text-faint)] md:text-base'}
                  id='github-token'
                  maxLength={8192}
                  placeholder={clearGithub ? t('panelSettings.removed') : initial.github_token_configured ? '••••••••••••' : undefined}
                  readOnly={clearGithub}
                  spellCheck={false}
                  type='password'
                  value={github}
                  onChange={e => setGithub(e.target.value)}
                />
                {initial.github_token_configured && (
                  <InputGroupAddon align='inline-end'>
                    <InputGroupButton onClick={() => {
                      setClearGithub(!clearGithub);
                      setGithub('');
                    }}>
                      {t(clearGithub ? 'panelSettings.undo' : 'panelSettings.remove')}
                    </InputGroupButton>
                  </InputGroupAddon>
                )}
              </InputGroup>
            </SettingsField>
            <SettingsField {...field('catalog-refresh-interval')} label={t('panelSettings.catalogRefreshInterval')}>
              <UnitInput {...input('catalog-refresh-interval')} max={720} min={1} unit={t('panelSettings.hours')} value={service.catalog_refresh_interval_hours} onChange={value => updateService('catalog_refresh_interval_hours', value)} />
            </SettingsField>
          </PanelUpdateSettings>
        )}

        {section === 'backup' && (
          <PanelBackupSettings picker={picker}>
            <SettingsField {...field('backup-interval')} label={t('panelSettings.backupSchedule')}>
              <Select value={String(service.backup_interval_hours ?? 24)} onValueChange={(value) => {
                if (value !== null) updateService('backup_interval_hours', Number(value));
              }}>
                <SelectTrigger className='@lg/field-group:max-w-48' id='backup-interval'><SelectValue>{scheduleLabel(service.backup_interval_hours ?? 24)}</SelectValue></SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {scheduleChoices(service.backup_interval_hours ?? 24).map(hours => (
                      <SelectItem key={hours} value={String(hours)}>{scheduleLabel(hours)}</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </SettingsField>
            <SettingsField {...field('backup-keep')} label={t('panelSettings.backupKeep')}>
              <UnitInput {...input('backup-keep')} max={100} min={1} unit={t('panelSettings.backupKeepUnit')} value={service.backup_keep ?? 7} onChange={value => updateService('backup_keep', value)} />
            </SettingsField>
          </PanelBackupSettings>
        )}
        <FormActions
          dirty={dirty}
          onRevert={revert}
          saveLabel={t('panelSettings.save')}
          saving={saving}
          status={error
            ? (
                <div className='flex min-w-0 items-center gap-1 text-[var(--color-warning-text)]'>
                  <span className='truncate' title={error}>{t('panelSettings.loadFailed')}</span>
                  <IconAction label={t('panelSettings.retry')} onClick={reload} size='icon-xs'><RefreshCw aria-hidden='true' /></IconAction>
                </div>
              )
            : changed.size > 0 ? t('common.pendingChanges', { count: changed.size }) : null}
        />
      </div>
    </form>
  );
}

function SettingsState({ error, reload }: { error: string | null; reload: () => void }) {
  const { t } = useTranslation();
  const { rail, picker, title } = useSettingsNavigation(new Set(), null);
  return (
    <div aria-busy={!error} className={settingsLayout}>
      <div aria-hidden='true' className='contents' inert>{rail}</div>
      <div className={settingsSurface}>
        <SettingsCardState picker={<div className='contents' inert>{picker}</div>} title={title}>
          {error
            ? <RegionError className='flex-1' error={error} reload={reload} title={t('panelSettings.loadFailed')} />
            : <LoadingState className='min-h-0 flex-1' fullScreen={false} label={t('common.loading')} />}
        </SettingsCardState>
      </div>
    </div>
  );
}

export function PanelSettingsPage() {
  const { view, error, reload } = usePanelSettings();
  return (
    <section className='@container/settings flex min-h-0 min-w-0 flex-1 flex-col gap-[var(--workspace-content-gap)] [contain:size]'>
      <PanelSettingsStrip />
      {view ? <SettingsEditor initial={view} /> : <SettingsState error={error} reload={reload} />}
    </section>
  );
}

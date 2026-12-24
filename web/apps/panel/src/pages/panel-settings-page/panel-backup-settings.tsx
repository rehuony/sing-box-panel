import type { ReactNode } from 'react';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dateTimeFormat } from '@shared/lib/format-time';
import { formatBytes } from '@shared/lib/telemetry-format';
import { toast } from '@shared/components/ui/toast-manager';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@shared/components/ui/table';
import { Archive, DatabaseBackup, Download, History, Lock, MoreHorizontal, RotateCcw, Trash2 } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@shared/components/ui/dropdown-menu';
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

import type { PanelBackupInfo } from '@/api/api-client';

import { queries } from '@/api/queries';
import { IconAction } from '@/components/icon-action';
import { StripAction } from '@/components/title-strip';
import { useApiClient } from '@/api/api-client-context';
import { toastFailure } from '@/components/error-notice';
import { LoadingState } from '@/components/loading-state';
import { SettingsCard } from '@/components/settings-field';
import { RegionError, RegionState } from '@/components/region-state';

import { contentsLabel, downloadBackup } from './panel-backup';
import { CreateBackupDialog, RestoreBackupDialog } from './panel-backup-dialogs';

const detailColumn = '@max-2xl/field-group:hidden';
const actionsColumn = 'w-[calc(2*var(--control-height-sm)+1.5rem)] px-2 max-sm:px-2';

/**
 * Backup and restore: the schedule's rows the editor passes in, then the
 * backups in the panel's folder, how many and their size, with Back up now,
 * and the backups themselves, newest first, each with its download and a menu
 * to restore or delete it. Restore in the title bar picks a backup or a file.
 */
export function PanelBackupSettings({ children, picker }: { children: ReactNode; picker: ReactNode }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en';
  const client = useApiClient();
  const cache = useQueryClient();
  const backups = useQuery(queries.panelBackups(client));
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState<{ backup: PanelBackupInfo | null } | null>(null);
  const [deleting, setDeleting] = useState<PanelBackupInfo | null>(null);
  const items = backups.data?.items ?? [];
  const total = items.reduce((sum, backup) => sum + backup.size, 0);
  const timestamp = dateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short' });

  async function remove(backup: PanelBackupInfo) {
    try {
      await client.deletePanelBackup(backup.name);
      setDeleting(null);
      void cache.invalidateQueries({ queryKey: ['panelBackups'] });
      toast.add({ title: t('panelSettings.backupDeleted'), type: 'success' });
    } catch (cause) {
      setDeleting(null);
      toastFailure(t('panelSettings.backupFailed'), cause);
    }
  }

  const state = 'min-h-40';
  let list: ReactNode;
  if (backups.isPending) {
    list = <LoadingState className={state} fullScreen={false} label={t('panelSettings.backupLoading')} />;
  } else if (backups.error) {
    list = <RegionError className={state} error={backups.error} reload={() => void backups.refetch()} title={t('panelSettings.backupLoadFailed')} />;
  } else if (items.length === 0) {
    list = <RegionState className={state} icon={Archive} title={t('panelSettings.backupNone')} />;
  } else {
    list = (
      <Table aria-labelledby='panel-backups'>
        <TableHeader className='@max-2xl/field-group:sr-only'>
          <TableRow>
            <TableHead className='w-50'>{t('panelSettings.backupTime')}</TableHead>
            <TableHead className={`w-34 ${detailColumn}`}>{t('panelSettings.backupType')}</TableHead>
            <TableHead className={detailColumn}>{t('panelSettings.backupContents')}</TableHead>
            <TableHead className={`w-26 text-end ${detailColumn}`}>{t('panelSettings.backupSize')}</TableHead>
            <TableHead className={actionsColumn}><span className='sr-only'>{t('common.actions')}</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((backup) => {
            const time = timestamp.format(new Date(backup.created_at));
            const kind = t(`panelSettings.backupKind.${backup.kind}`);
            const contents = contentsLabel(t, backup.categories) || t('panelSettings.backupAll');
            const contentColor = backup.categories.length ? 'text-[var(--color-text-secondary)]' : 'text-[var(--color-warning-text)]';
            return (
              <TableRow className='@max-2xl/field-group:h-16' key={backup.name}>
                <TableCell className='@max-2xl/field-group:py-2'>
                  <div className='flex items-center gap-2'>
                    <time className='font-[family-name:var(--font-data)] text-compact tabular-nums' dateTime={backup.created_at} title={backup.name}>{time}</time>
                    {backup.encrypted && <Lock aria-label={t('panelSettings.backupEncrypted')} className='size-3.5 shrink-0 text-muted-foreground' role='img' />}
                  </div>
                  <div className='mt-1 hidden text-compact wrap-anywhere whitespace-normal text-muted-foreground @max-2xl/field-group:block'>
                    {`${kind} · `}
                    <span className={contentColor}>{contents}</span>
                  </div>
                </TableCell>
                <TableCell className={detailColumn}>{kind}</TableCell>
                <TableCell className={`${detailColumn} ${contentColor}`} title={contents}>{contents}</TableCell>
                <TableCell className={detailColumn} kind='number'>{formatBytes(backup.size, locale)}</TableCell>
                <TableCell className={actionsColumn} kind='actions'>
                  <IconAction label={t('panelSettings.backupDownload')} onClick={() => downloadBackup(client, backup.name)}>
                    <Download aria-hidden='true' />
                  </IconAction>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={(
                        <IconAction
                          className='data-popup-open:bg-[var(--color-hover)] data-popup-open:text-foreground'
                          label={t('panelSettings.backupMore', { time })}
                        />
                      )}
                    >
                      <MoreHorizontal aria-hidden='true' />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align='end' className='w-auto min-w-40'>
                      <DropdownMenuGroup>
                        <DropdownMenuItem onClick={() => setRestoring({ backup })}>
                          <RotateCcw aria-hidden='true' />
                          {t('panelSettings.backupRestoreAction')}
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuItem onClick={() => setDeleting(backup)} variant='destructive'>
                          <Trash2 aria-hidden='true' />
                          {t('panelSettings.backupDelete')}
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    );
  }

  return (
    <SettingsCard
      actions={(
        <StripAction
          icon={<History aria-hidden='true' data-icon='inline-start' />}
          label={t('panelSettings.backupRestoreAction')}
          onClick={() => setRestoring({ backup: null })}
        />
      )}
      picker={picker}
      title={t('panelSettings.backup')}
    >
      {children}
      <div className='flex min-h-11 items-center gap-3 ps-4 pe-2'>
        <h3 className='text-sm font-medium' id='panel-backups'>{t('panelSettings.backupLocal')}</h3>
        <output aria-labelledby='panel-backups' className='flex min-w-0 flex-1 items-baseline gap-2 truncate font-[family-name:var(--font-data)] text-compact text-muted-foreground tabular-nums'>
          <span>{backups.data ? t('panelSettings.backupCount', { count: items.length }) : '—'}</span>
          {items.length > 0 && <span>{`· ${formatBytes(total, locale)}`}</span>}
        </output>
        <StripAction
          icon={<DatabaseBackup aria-hidden='true' data-icon='inline-start' />}
          label={t('panelSettings.backupNow')}
          onClick={() => setCreating(true)}
        />
      </div>
      {list}
      <CreateBackupDialog onOpenChange={setCreating} open={creating} />
      <RestoreBackupDialog
        initial={restoring?.backup ?? null}
        onClose={() => setRestoring(null)}
        open={restoring !== null}
      />
      <AlertDialog onOpenChange={open => !open && setDeleting(null)} open={deleting !== null}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('panelSettings.backupDeleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription className='wrap-anywhere'>
              {t('panelSettings.backupDeleteDescription', { name: deleting?.name ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => deleting && void remove(deleting)} variant='destructive'>{t('panelSettings.backupDelete')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsCard>
  );
}

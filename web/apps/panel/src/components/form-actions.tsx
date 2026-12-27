import type { ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/button';
import { Spinner } from '@shared/components/ui/spinner';

/** Keep the same action slots while the form changes, validates or saves. */
export function FormActions({ dirty, canSave = dirty, saving, status, onRevert, saveLabel, onSave, validation }: {
  dirty: boolean;
  canSave?: boolean;
  saving: boolean;
  status: ReactNode;
  onRevert: () => void;
  saveLabel?: string;
  onSave?: () => void;
  validation?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <footer className='@container/actions flex-none border-t'>
      <div className='flex items-center gap-3 px-4 py-2 @max-[32rem]/actions:flex-col @max-[32rem]/actions:items-stretch @max-[32rem]/actions:gap-1.5 @max-[22rem]/actions:px-2'>
        <div className='flex min-h-4 min-w-0 flex-1 text-sm text-muted-foreground tabular-nums @max-[32rem]/actions:text-xs' role='status'>
          {status}
        </div>
        <div
          className={cn(
            'grid grid-cols-[auto_5rem] items-center gap-3 @max-[32rem]/actions:grid-cols-2 @max-[32rem]/actions:gap-1.5',
            validation && 'grid-cols-[auto_10rem_5rem] @max-[32rem]/actions:grid-cols-[1fr_1.35fr_0.65fr] @max-[24rem]/actions:grid-cols-[0.8fr_1.45fr_0.65fr] @max-[32rem]/actions:*:px-1 @max-[24rem]/actions:*:text-compact',
          )}
        >
          <Button aria-label={t('common.revert')} disabled={!dirty || saving} onClick={onRevert} type='button' variant='outline'>
            <span className='@max-[24rem]/actions:hidden'>{t('common.revert')}</span>
            <span className='@min-[24rem]/actions:hidden'>{t('common.revertShort')}</span>
          </Button>
          {validation}
          <Button
            aria-busy={saving || undefined}
            aria-label={saving ? t('common.saving') : saveLabel}
            className='gap-1 px-1'
            disabled={saving || !canSave}
            onClick={onSave}
            type={onSave ? 'button' : 'submit'}
          >
            {saving && <Spinner aria-hidden='true' />}
            {t('common.save')}
          </Button>
        </div>
      </div>
    </footer>
  );
}

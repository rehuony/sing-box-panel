import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Dialog, DialogTrigger } from '@shared/components/ui/dialog';

import type { RuleLine } from '@/api/api-client';

import { StripAction } from '@/components/title-strip';

import { RuleLinesForm } from './rule-lines-form';

export function RuleAddDialog({ current, onAdd, onOpenChange, open }: {
  /** The lines the set holds. */
  current: readonly RuleLine[];
  onAdd: (lines: RuleLine[]) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogTrigger
        render={(
          <StripAction
            className='@max-[30rem]/pane:w-(--control-height-sm) @max-[30rem]/pane:px-0'
            icon={<Plus aria-hidden='true' data-icon='inline-start' />}
            label={t('rules.entries.addLabel')}
            labelClassName='@max-[30rem]/pane:sr-only'
          />
        )}
      />
      <RuleLinesForm current={current} onClose={() => onOpenChange(false)} onSubmit={onAdd} />
    </Dialog>
  );
}

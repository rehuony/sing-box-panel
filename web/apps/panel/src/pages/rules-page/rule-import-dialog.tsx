import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@shared/components/ui/input';
import { Label } from '@shared/components/ui/label';
import { toast } from '@shared/components/ui/toast-manager';
import { Dialog, DialogFields } from '@shared/components/ui/dialog';

import type { RuleLine } from '@/api/api-client';

import { RuleLinesForm } from './rule-lines-form';

/**
 * Makes one new set from a block of rules, such as one copied from another
 * client's configuration: classic rule lines, lists and plain domains or
 * ranges. A block with a line it cannot read stays open.
 */
export function RuleImportDialog({ onClose, onImport }: {
  onClose: () => void;
  onImport: (name: string, lines: RuleLine[]) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const defaultName = t('rules.import.defaultName');

  function submit(lines: RuleLine[]) {
    onImport(name.trim() || defaultName, [
      ...lines.filter(line => line.kind === 'list'),
      ...lines.filter(line => line.kind !== 'list'),
    ]);
    toast.add({ title: t('rules.import.imported', { count: lines.length }), type: 'success' });
  }

  return (
    <Dialog onOpenChange={open => !open && onClose()} open>
      <RuleLinesForm onClose={onClose} onSubmit={submit}>
        <DialogFields className='flex-none rounded-md border-input transition-colors min-[520px]:h-(--control-height) min-[520px]:border min-[520px]:bg-[var(--color-field)] min-[520px]:focus-within:border-[var(--input-focus)]'>
          <Label className='min-[520px]:h-5 min-[520px]:border-e min-[520px]:ps-3 min-[520px]:text-compact' htmlFor='rule-import-name'>
            {t('rules.name')}
          </Label>
          <Input
            autoComplete='off'
            className='rounded-md placeholder:text-[var(--color-text-faint)] min-[520px]:h-full min-[520px]:border-0 min-[520px]:bg-transparent min-[520px]:ps-0 md:placeholder:text-compact'
            id='rule-import-name'
            maxLength={128}
            onChange={event => setName(event.target.value)}
            placeholder={defaultName}
            spellCheck={false}
            value={name}
          />
        </DialogFields>
      </RuleLinesForm>
    </Dialog>
  );
}

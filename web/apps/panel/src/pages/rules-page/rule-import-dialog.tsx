import { useState } from 'react';
import { FileDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Input } from '@shared/components/ui/input';
import { Label } from '@shared/components/ui/label';
import { Button } from '@shared/components/ui/button';
import { Textarea } from '@shared/components/ui/textarea';
import { toast } from '@shared/components/ui/toast-manager';
import { Dialog, DialogContent, DialogFields, DialogFooter, DialogHeader, DialogTitle } from '@shared/components/ui/dialog';

import type { RuleLine } from '@/api/api-client';

import { readLines } from './rule-lines';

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
  const [name, setName] = useState(() => t('rules.import.defaultName'));
  const [text, setText] = useState('');

  function submit() {
    const parts = text.split(/\r?\n/).flatMap(line => line.includes(',') ? [line] : line.trim().split(/\s+/));
    const read = readLines(parts.join('\n'));
    if (read.refused.length > 0) {
      toast.add({ title: t('rules.entries.unread', { count: read.refused.length, line: parts[read.refused[0]! - 1]?.trim() ?? '' }), type: 'error' });
      return;
    }
    if (read.lines.length === 0) {
      toast.add({ title: t('rules.import.nothing'), type: 'warning' });
      return;
    }
    onImport(name.trim() || t('rules.import.defaultName'), [
      ...read.lines.filter(line => line.kind === 'list'),
      ...read.lines.filter(line => line.kind !== 'list'),
    ]);
    toast.add({ title: t('rules.import.imported', { count: read.lines.length }), type: 'success' });
  }

  return (
    <Dialog onOpenChange={open => !open && onClose()} open>
      <DialogContent size='wide'>
        <DialogHeader>
          <DialogTitle>{t('rules.import.title')}</DialogTitle>
        </DialogHeader>
        <DialogFields>
          <Label htmlFor='rule-import-name'>{t('rules.import.name')}</Label>
          <Input autoComplete='off' id='rule-import-name' maxLength={128} onChange={event => setName(event.target.value)} spellCheck={false} value={name} />
        </DialogFields>
        <Textarea
          aria-label={t('rules.import.text')}
          autoFocus
          className='h-64 resize-none font-[family-name:var(--font-data)] text-compact leading-5'
          onChange={event => setText(event.target.value)}
          placeholder={t('rules.import.placeholder')}
          spellCheck={false}
          value={text}
          wrap='off'
        />
        <DialogFooter>
          <Button onClick={onClose} type='button' variant='outline'>{t('common.cancel')}</Button>
          <Button onClick={submit} type='button'>
            <FileDown aria-hidden='true' data-icon='inline-start' />
            {t('rules.import.action')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

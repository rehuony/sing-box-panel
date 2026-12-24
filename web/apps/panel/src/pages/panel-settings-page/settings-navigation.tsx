import type { KeyboardEvent } from 'react';

import { useTranslation } from 'react-i18next';
import { useLayoutEffect, useRef } from 'react';
import { CircleArrowUp, Database, DatabaseBackup, Palette, Server, UserRound } from 'lucide-react';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger } from '@shared/components/ui/select';

import { useHashTab } from '@/hooks/use-hash-tab';
import { Rail, RailItem } from '@/components/rail';

const sections = [
  { id: 'interface', label: 'appearanceGroup', icon: Palette, fields: ['theme', 'accent-color', 'radius', 'language'] },
  { id: 'service', label: 'access', icon: Server, fields: ['listen-host', 'listen-port', 'origin', 'base-path', 'data-dir'] },
  { id: 'account', label: 'account', icon: UserRound, fields: ['admin-email', 'new-password'] },
  { id: 'retention', label: 'retention', icon: Database, fields: ['sample-retention', 'runtime-history-retention', 'core-log-retention', 'core-log-max-files', 'core-log-size'] },
  { id: 'backup', label: 'backup', icon: DatabaseBackup, fields: ['backup-interval', 'backup-keep'] },
  { id: 'updates', label: 'updates', icon: CircleArrowUp, fields: ['github-token', 'catalog-refresh-interval'] },
];

const ids = sections.map(section => section.id);

export function useSettingsNavigation(changed: ReadonlySet<string>, invalidField: string | null) {
  const { t } = useTranslation();
  const [section, select] = useHashTab('panel-', ids, 'service');
  const pendingFocusRef = useRef<string | null>(null);

  // A save validates the whole draft, including fields outside the mounted section.
  function reveal(field: string) {
    const target = sections.find(item => item.fields.includes(field))!;
    if (target.id === section) {
      document.getElementById(field)?.focus();
    } else {
      pendingFocusRef.current = field;
      select(target.id);
    }
  }

  useLayoutEffect(() => {
    if (pendingFocusRef.current) {
      document.getElementById(pendingFocusRef.current)?.focus();
      pendingFocusRef.current = null;
    }
  }, [section]);

  const items = sections.map(({ id, label, icon, fields }) => {
    const invalid = invalidField !== null && fields.includes(invalidField);
    const count = fields.filter(field => changed.has(field)).length;
    const description = invalid ? t('panelSettings.invalidField') : count ? t('panelSettings.unsaved', { count }) : undefined;
    const marker = description && (
      <span aria-label={description} className={invalid ? 'size-1.5 flex-none rounded-full bg-[var(--color-danger)]' : 'size-1.5 flex-none rounded-full bg-primary'} role='img' />
    );
    return { id, title: t(`panelSettings.${label}`), icon, marker };
  });
  const current = items.find(item => item.id === section)!;
  const CurrentIcon = current.icon;
  const rail = (
    <Rail className='rounded-none border-0 border-e border-[var(--color-border-strong)] bg-transparent @max-3xl/settings:hidden' label={t('panelSettings.title')}>
      {items.map(({ id, title, icon: Icon, marker }, index) => (
        <RailItem
          className='h-(--control-height) focus-visible:shadow-[inset_0_0_0_1px_var(--ring)]'
          current={id === section}
          icon={<Icon />}
          item={id === 'retention' ? { className: 'mt-1.5 border-t pt-1.5' } : undefined}
          key={id}
          marker={marker}
          name={title}
          onClick={() => select(id)}
          onKeyDown={event => moveFocus(event, index)}
          tabIndex={id === section ? 0 : -1}
        />
      ))}
    </Rail>
  );
  const picker = (
    <div className='hidden min-w-0 flex-1 @max-3xl/settings:block'>
      <Select value={section} onValueChange={value => value && select(value)}>
        <SelectTrigger aria-label={t('panelSettings.title')} className='-ms-2.5 max-w-full font-medium text-foreground' variant='flat'>
          <CurrentIcon aria-hidden='true' className='text-muted-foreground' />
          <span className='truncate'>{current.title}</span>
          {current.marker}
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {items.map(({ id, title, icon: Icon, marker }) => (
              <SelectItem key={id} value={id}>
                <Icon aria-hidden='true' className='text-muted-foreground' />
                {title}
                {marker}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
  return { section, reveal, rail, picker };
}

function moveFocus(event: KeyboardEvent<HTMLButtonElement>, index: number) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const last = sections.length - 1;
  const position: Record<string, number> = {
    ArrowUp: index === 0 ? last : index - 1,
    ArrowDown: index === last ? 0 : index + 1,
    Home: 0,
    End: last,
  };
  const next = position[event.key];
  if (next === undefined) return;
  event.preventDefault();
  event.currentTarget.closest('ul')!.querySelectorAll('button')[next]!.focus();
}

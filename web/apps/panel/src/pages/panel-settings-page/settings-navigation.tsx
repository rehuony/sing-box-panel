import { useTranslation } from 'react-i18next';
import { useLayoutEffect, useRef } from 'react';
import { CircleArrowUp, Database, DatabaseBackup, Palette, Server, UserRound } from 'lucide-react';

import { useHashTab } from '@/hooks/use-hash-tab';
import { settingsNavigation } from '@/components/settings-navigation';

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
    const description = invalid ? t('panelSettings.invalidField') : count ? t('common.pendingChanges', { count }) : undefined;
    const marker = description && (
      <span aria-label={description} className={invalid ? 'size-1.5 flex-none rounded-full bg-[var(--color-danger)]' : 'size-1.5 flex-none rounded-full bg-primary'} role='img' />
    );
    return { id, title: t(`panelSettings.${label}`), icon, marker };
  });
  return { section, reveal, ...settingsNavigation({ label: t('panelSettings.title'), items, section, select, divider: 'retention' }) };
}

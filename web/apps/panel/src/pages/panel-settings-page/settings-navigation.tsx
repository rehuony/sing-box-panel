import { useTranslation } from 'react-i18next';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { CircleArrowUp, Database, DatabaseBackup, Palette, Server, UserRound } from 'lucide-react';

import { settingsNavigation } from '@/components/settings-navigation';

const sections = [
  { id: 'appearance', label: 'appearanceGroup', heading: 'general', icon: Palette, fields: ['theme', 'accent-color', 'radius', 'language'] },
  { id: 'service', label: 'access', icon: Server, fields: ['listen-host', 'listen-port', 'origin', 'base-path'] },
  { id: 'account', label: 'account', icon: UserRound, fields: ['admin-email', 'new-password'] },
  { id: 'retention', label: 'retention', heading: 'maintenance', icon: Database, fields: ['sample-retention', 'runtime-history-retention', 'core-log-retention', 'core-log-max-files', 'core-log-size'] },
  { id: 'backup', label: 'backup', icon: DatabaseBackup, fields: ['backup-interval', 'backup-keep'] },
  { id: 'updates', label: 'updates', icon: CircleArrowUp, fields: ['github-token', 'catalog-refresh-interval'] },
];

export function useSettingsNavigation(changed: ReadonlySet<string>, invalidField: string | null) {
  const { t } = useTranslation();
  const { section: segment } = useParams();
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  // Resolve old bookmarks once, then let the path own the selected section.
  const bookmark = hash.match(/^#panel-([^/]+)/)?.[1];
  const requested = segment ?? (bookmark === 'interface' ? 'appearance' : bookmark);
  const current = sections.find(item => item.id === requested) ?? sections[0]!;
  const section = current.id;
  const path = `/settings/${section}`;
  const pendingFocusRef = useRef<string | null>(null);

  useEffect(() => {
    if (pathname !== path) void navigate({ pathname: path, search }, { replace: true, state });
  }, [navigate, path, pathname, search, state]);

  function select(id: string) {
    if (section !== id) void navigate({ pathname: `/settings/${id}`, search }, { state });
  }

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

  const items = sections.map(({ id, label, heading, icon, fields }) => {
    const invalid = invalidField !== null && fields.includes(invalidField);
    const count = fields.filter(field => changed.has(field)).length;
    const description = invalid ? t('panelSettings.invalidField') : count ? t('common.pendingChanges', { count }) : undefined;
    const marker = description && (
      <span aria-label={description} className={invalid ? 'size-1.5 flex-none rounded-full bg-[var(--color-danger)]' : 'size-1.5 flex-none rounded-full bg-primary'} role='img' />
    );
    return { id, title: t(`panelSettings.${label}`), heading: heading && t(`panelSettings.${heading}`), icon, marker };
  });
  return { section, title: t(`panelSettings.${current.label}`), reveal, ...settingsNavigation({ label: t('panelSettings.title'), items, section, select }) };
}

import { useTranslation } from 'react-i18next';

import { CoreLogView } from './core-log-view';

/** The node's logs window: its core log in one card. */
export function NodeLogsPage() {
  const { t } = useTranslation();
  return (
    <section className='flex min-h-0 min-w-0 flex-1 flex-col gap-[var(--workspace-content-gap)] [contain:size]'>
      <h1 className='sr-only'>{t('node.tabs.logs')}</h1>
      <CoreLogView />
    </section>
  );
}

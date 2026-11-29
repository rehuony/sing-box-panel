import type { ReactNode } from 'react';

import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';

import { LoadingState } from '@/components/loading-state';

import { ConfigurationDiffPanel } from './configuration-diff-panel';

// CodeMirror loads with the first difference shown, not with the configuration page.
const ConfigurationDiffView = lazy(() => import('./configuration-diff-view').then(module => ({ default: module.ConfigurationDiffView })));

/**
 * What replacing `original` with `next` changes, as one read-only document:
 * the next text with the removed lines shown where they were. Until the
 * editor has loaded, its panel holds the loading state.
 */
export function ConfigurationDiff({ next, original, source }: { next: string; original: string; source: ReactNode }) {
  const { t } = useTranslation();
  return (
    <Suspense fallback={(
      <ConfigurationDiffPanel source={source}>
        <LoadingState className='flex-1' fullScreen={false} label={t('configuration.copy.loading')} />
      </ConfigurationDiffPanel>
    )}
    >
      <ConfigurationDiffView next={next} original={original} source={source} />
    </Suspense>
  );
}

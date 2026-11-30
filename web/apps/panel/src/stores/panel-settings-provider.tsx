import type { ReactNode } from 'react';

import { useLocation } from 'react-router-dom';
import { setAppLanguage } from '@shared/i18n/language';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo } from 'react';

import type { PanelSettingsView, PanelSettingsWrite } from '@/api/api-client';

import { queries } from '@/api/queries';
import { useTheme } from '@/theme/theme-context';
import { useApiClient } from '@/api/api-client-context';
import { useHeldQueryError } from '@/hooks/use-held-query-error';

import { PanelSettingsContext } from './panel-settings.store';

export function PanelSettingsProvider({ children }: { children: ReactNode }) {
  const api = useApiClient();
  const { pathname } = useLocation();
  const { setAppearance, previewAppearance: preview } = useTheme();
  const cache = useQueryClient();
  const query = useQuery(queries.settings(api));
  const view = query.data ?? null;
  // A failed read stays failed while it reads again, so the settings page keeps its error in place.
  const error = useHeldQueryError(query)?.message ?? null;
  const reload = useCallback(() => {
    void cache.invalidateQueries({ queryKey: ['settings'] });
  }, [cache]);
  useEffect(() => {
    if (!view) return;
    setAppearance(view.preferences.appearance, true);
    void setAppLanguage(view.preferences.language);
  }, [view, setAppearance]);

  const isSettings = pathname === '/settings';
  useLayoutEffect(() => {
    if (!isSettings) preview(null);
    return () => preview(null);
  }, [isSettings, preview]);

  const accept = useCallback(async (result: PanelSettingsView) => {
    cache.setQueryData(queries.settings(api).queryKey, result);
    setAppearance(result.preferences.appearance);
    await setAppLanguage(result.preferences.language);
  }, [setAppearance, cache, api]);
  const save = useCallback(async (input: PanelSettingsWrite) => {
    const result = await api.savePanelSettings(input);
    if (!result.reauthentication_required) await accept(result.settings);
    return result;
  }, [api, accept]);
  const value = useMemo(
    () => ({ view, error, reload, preview, save }),
    [view, error, reload, preview, save],
  );
  return <PanelSettingsContext value={value}>{children}</PanelSettingsContext>;
}

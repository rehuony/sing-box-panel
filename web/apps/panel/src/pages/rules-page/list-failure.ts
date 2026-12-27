type Translate = (key: string, options?: Record<string, unknown>) => string;

/** Why a list's last download failed, in words. */
export function listFailure(error: string, t: Translate): string {
  const answered = /^http_status_(\d+)$/.exec(error);
  return answered
    ? t('rules.list.error.http_status', { status: answered[1] })
    : t(`rules.list.error.${error}`, { defaultValue: t('rules.list.error.request_failed') });
}

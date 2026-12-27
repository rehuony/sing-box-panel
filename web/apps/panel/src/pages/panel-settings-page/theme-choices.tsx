import type { ThemePreference } from '@shared/theme/theme';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';

/** A miniature of the same rail and rows in both tones, split for the system option. */
function ThemeSample({ dark, split }: { dark?: boolean; split?: boolean }) {
  return (
    <span className={cn(
      'absolute inset-0 grid grid-cols-[28%_1fr] grid-rows-[0.5rem_1fr] gap-1 p-2',
      dark ? 'bg-foreground text-background dark:bg-background dark:text-foreground' : 'bg-background text-foreground dark:bg-foreground dark:text-background',
      split && '[clip-path:inset(0_0_0_50%)]',
    )}>
      <span className='col-span-2 flex items-center gap-1 rounded-[calc(var(--radius-control)/2)] bg-current/10 px-1'>
        <span className='size-1 rounded-full bg-primary' />
        <span className='h-0.5 w-1/4 rounded-full bg-current/30' />
      </span>
      <span className='flex flex-col gap-1 rounded-[calc(var(--radius-control)/2)] bg-current/10 p-1'>
        <span className='h-1.5 rounded-[calc(var(--radius-control)/3)] bg-primary' />
        <span className='h-0.5 w-2/3 rounded-full bg-current/25' />
        <span className='h-0.5 w-1/2 rounded-full bg-current/25' />
      </span>
      <span className='flex flex-col justify-center gap-1 rounded-[calc(var(--radius-control)/2)] bg-current/5 px-2'>
        <span className='h-1 w-2/3 rounded-full bg-current/40' />
        <span className='h-1 w-full rounded-full bg-current/15' />
        <span className='h-1 w-1/2 rounded-full bg-current/15' />
      </span>
    </span>
  );
}

export function ThemeChoices({ value, onChange }: {
  value: ThemePreference;
  onChange: (theme: ThemePreference) => void;
}) {
  const { t } = useTranslation();
  return (
    <div aria-label={t('panelSettings.theme')} className='grid grid-cols-3 gap-2 py-1' role='radiogroup'>
      {(['light', 'dark', 'system'] as const).map(theme => (
        <label
          className='flex min-w-0 cursor-pointer flex-col items-center gap-2 rounded-lg border border-input bg-[var(--color-field)] p-1 pb-2 text-compact text-muted-foreground transition-colors hover:border-[var(--color-border-strong)] has-checked:border-primary has-checked:bg-accent has-checked:text-foreground has-focus-visible:shadow-[inset_0_0_0_1px_var(--ring)]'
          key={theme}
        >
          <span aria-hidden='true' className='relative h-16 w-full overflow-hidden rounded-md border border-border'>
            {theme !== 'dark' && <ThemeSample />}
            {theme !== 'light' && <ThemeSample dark split={theme === 'system'} />}
          </span>
          <span className='inline-flex items-center gap-1.5 whitespace-nowrap'>
            <input
              aria-label={t(`panelSettings.${theme}`)}
              checked={value === theme}
              className='size-3.5 shrink-0 appearance-none rounded-full border border-muted-foreground checked:border-4 checked:border-primary focus:outline-none'
              id={value === theme ? 'theme' : undefined}
              name='theme'
              type='radio'
              value={theme}
              onChange={() => onChange(theme)}
            />
            {t(`panelSettings.${theme}`)}
          </span>
        </label>
      ))}
    </div>
  );
}

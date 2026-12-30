import type { ThemePreference } from '@shared/theme/theme';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { Check, Monitor, Moon, Sun } from 'lucide-react';

/** Keep the two halves of the system preview aligned as the tiles resize. */
function ThemeSample({ dark, split }: { dark?: boolean; split?: boolean }) {
  return (
    <span className={cn(
      'absolute inset-0',
      dark ? 'bg-foreground text-background dark:bg-background dark:text-foreground' : 'bg-background text-foreground dark:bg-foreground dark:text-background',
      split && '[clip-path:polygon(59%_0,100%_0,100%_100%,41%_100%)]',
    )}>
      <span className={cn(
        'absolute inset-x-0 top-[15%] bottom-0 mx-auto grid w-[82%] max-w-64 grid-cols-[30%_1fr] grid-rows-[22%_1fr] overflow-hidden rounded-t-md border border-b-0 border-current/10 shadow-[var(--shadow-card)]',
        dark ? 'bg-current/5' : 'bg-card dark:bg-foreground',
      )}>
        <span className='col-span-2 flex items-center gap-[2%] border-b border-current/10 px-[6%]'>
          <span className='aspect-square w-[3%] rounded-full bg-current/30' />
          <span className='aspect-square w-[3%] rounded-full bg-current/20' />
          <span className='aspect-square w-[3%] rounded-full bg-current/15' />
        </span>
        <span className='flex flex-col gap-[14%] border-e border-current/10 px-[12%] pt-[24%]'>
          <span className='h-[15%] rounded-full bg-primary' />
          <span className='h-[8%] w-3/4 rounded-full bg-current/20' />
          <span className='h-[8%] w-2/3 rounded-full bg-current/20' />
        </span>
        <span className='flex flex-col gap-[13%] px-[10%] pt-[10%]'>
          <span className='h-[10%] w-1/2 rounded-full bg-current/60' />
          <span className='h-[7%] w-5/6 rounded-full bg-current/20' />
          <span className='mt-auto mb-[10%] flex h-[22%] items-center justify-between'>
            <span className='h-1/3 w-2/5 rounded-full bg-current/25' />
            <span className='flex aspect-[1.8] h-full items-center justify-end rounded-full bg-primary pe-[2%]'>
              <span className='aspect-square h-2/3 rounded-full bg-primary-foreground' />
            </span>
          </span>
        </span>
      </span>
    </span>
  );
}

const choices = [
  { theme: 'light', icon: Sun },
  { theme: 'dark', icon: Moon },
  { theme: 'system', icon: Monitor },
] as const;

export function ThemeChoices({ value, onChange }: {
  value: ThemePreference;
  onChange: (theme: ThemePreference) => void;
}) {
  const { t } = useTranslation();
  return (
    <div aria-label={t('panelSettings.theme')} className='@container/choices grid grid-cols-3 gap-2 py-1 @lg/field-group:gap-[var(--workspace-content-gap)]' role='radiogroup'>
      {choices.map(({ theme, icon: Icon }) => (
        <label
          className='relative min-w-0 cursor-pointer overflow-hidden rounded-lg border bg-[var(--color-field)] text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-border-strong)] has-checked:border-primary/50 has-checked:bg-accent has-checked:text-primary has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-2 has-focus-visible:ring-offset-card'
          key={theme}
        >
          <input
            aria-label={t(`panelSettings.${theme}`)}
            checked={value === theme}
            className='sr-only'
            id={value === theme ? 'theme' : undefined}
            name='theme'
            type='radio'
            value={theme}
            onChange={() => onChange(theme)}
          />
          <span aria-hidden='true' className='relative block aspect-[2/1] max-h-40 w-full overflow-hidden border-b border-inherit'>
            {theme !== 'dark' && <ThemeSample />}
            {theme !== 'light' && <ThemeSample dark split={theme === 'system'} />}
          </span>
          <span className='flex h-10 items-center justify-center gap-1.5 px-1 text-xs font-medium whitespace-nowrap @sm/choices:justify-start @sm/choices:px-3 @sm/choices:text-sm @lg/choices:h-11'>
            <Icon aria-hidden='true' className='hidden size-4 @sm/choices:block' />
            {t(`panelSettings.${theme}`)}
            <span aria-hidden='true' className={cn(
              'flex size-4 items-center justify-center rounded-full @max-sm/choices:absolute @max-sm/choices:end-1.5 @max-sm/choices:top-1.5 @sm/choices:ms-auto',
              value === theme ? 'bg-primary text-primary-foreground' : 'border border-[var(--color-border-strong)] @max-sm/choices:hidden',
            )}>
              {value === theme && <Check className='size-3' strokeWidth={3} />}
            </span>
          </span>
        </label>
      ))}
    </div>
  );
}

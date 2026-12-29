import type { ReactNode } from 'react';

import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';
import { Button } from '@shared/components/ui/button';
import { Spinner } from '@shared/components/ui/spinner';
import { ScrollArea } from '@shared/components/ui/scroll-area';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover';
import { ChevronDown, CircleAlert, CircleCheck, ListChecks, TriangleAlert } from 'lucide-react';

import type { SubscriptionSourcePreview } from '@/api/api-client';

import type { ReadIssue } from './source-read-issue';

import { contentLabel, contentProtocols } from './source-format';

/** Node counts and a list of results, or a read error and the action that can resolve it. */
export function SourceNodeSummary({ issue, labelId, loading, notice, onAction, onParseAsContent, preview, waiting }: {
  labelId: string;
  waiting: string | null;
  loading: boolean;
  notice?: string;
  /** Why the content, its fetch or the filter could not be read. */
  issue: ReadIssue | null;
  onAction: (action: NonNullable<ReadIssue['action']>) => void;
  onParseAsContent?: () => void;
  preview: SubscriptionSourcePreview | undefined;
}) {
  const { t } = useTranslation();
  const problem = preview?.error;
  const action = issue?.action;
  const items = loading || waiting || action ? [] : preview?.items ?? [];
  const kept = items.filter(item => item.kept).length;
  let icon: ReactNode;
  let status: ReactNode;
  if (waiting) {
    icon = <ListChecks aria-hidden='true' className='size-4 flex-none text-muted-foreground' />;
    status = <span className='text-muted-foreground'>{waiting}</span>;
  } else if (loading) {
    icon = <Spinner className='size-3.5 text-muted-foreground' />;
    status = <span className='text-muted-foreground'>{t('subscriptions.sources.preview.loading')}</span>;
  } else if (issue) {
    icon = <CircleAlert aria-hidden='true' className='size-4 flex-none text-[var(--color-danger-text)]' />;
    status = (
      <ScrollArea contentClassName='pe-2 wrap-anywhere' viewportClassName='max-h-10 @max-[21rem]/summary:max-h-12'>
        <span className='text-[var(--color-danger-text)]' title={issue.detail}>{issue.text}</span>
      </ScrollArea>
    );
  } else if (preview && kept === 0) {
    icon = <TriangleAlert aria-hidden='true' className='size-4 flex-none text-[var(--color-warning-text)]' />;
    status = items.length
      ? t('subscriptions.sources.preview.filtered', { total: items.length })
      : t('subscriptions.sources.preview.empty');
  } else if (preview) {
    icon = <CircleCheck aria-hidden='true' className='size-4 flex-none text-[var(--color-success-text)]' />;
    const label = contentLabel(preview.format, contentProtocols(items), t);
    status = (
      <>
        <span className='tabular-nums'>
          {t('subscriptions.sources.preview.summary', { kept, total: items.length })}
        </span>
        {label
          ? (
              <>
                <span aria-hidden='true' className='mx-1.5 text-[var(--color-text-faint)] @max-[21rem]/summary:hidden'>·</span>
                <span className='font-mono text-xs text-[var(--color-text-secondary)] @max-[21rem]/summary:block @max-[21rem]/summary:truncate' title={label}>{label}</span>
              </>
            )
          : null}
      </>
    );
  }

  return (
    <div className='@container/summary flex min-h-(--control-height) min-w-0 flex-wrap items-center justify-end gap-x-2 max-sm:min-h-12'>
      <div
        aria-busy={loading || undefined}
        aria-labelledby={labelId}
        className={cn('flex min-w-0 flex-1 items-center gap-2 text-sm @max-[21rem]/summary:text-xs', (onParseAsContent || action === 'keep') && '@max-[29rem]/summary:basis-full')}
        role='status'
      >
        {icon}
        <div className='min-w-0 flex-1'>
          <div className={cn(kept > 0 && !issue && 'truncate')}>{status}</div>
          {notice && <p className='text-xs text-[var(--color-warning-text)]'>{notice}</p>}
        </div>
      </div>
      {action && (
        <Button className='text-primary @max-[21rem]/summary:px-2' onClick={() => onAction(action)} size='sm' type='button' variant='ghost'>
          {t(`subscriptions.sources.actions.${action}`)}
        </Button>
      )}
      {onParseAsContent && (
        <Button className='text-primary @max-[21rem]/summary:px-2' onClick={onParseAsContent} size='sm' type='button' variant='ghost'>
          {t('subscriptions.sources.actions.parseAsContent')}
        </Button>
      )}
      {items.length > 0
        ? (
            <Popover>
              <PopoverTrigger render={<Button className='group/nodes flex-none gap-1 pe-2' size='sm' type='button' variant='ghost' />}>
                {t('subscriptions.sources.preview.view')}
                <ChevronDown
                  aria-hidden='true'
                  className='size-3.5 transition-transform duration-[var(--dur-short)] ease-[var(--ease-out)] group-data-popup-open/nodes:rotate-180 motion-reduce:transition-none'
                />
              </PopoverTrigger>
              <PopoverContent align='end' className='w-[min(28rem,calc(100vw-2rem))] gap-0 p-1' side='top' sideOffset={6}>
                <ScrollArea viewportClassName='max-h-60'>
                  <ul aria-label={t('subscriptions.sources.field.nodes')} className='font-[family-name:var(--font-data)] text-xs'>
                    {items.map(item => (
                      <li
                        className={cn(
                          'grid h-7 grid-cols-[minmax(0,1fr)_6rem_3rem] items-center gap-3 rounded-[var(--radius-control)] px-2',
                          !item.kept && 'text-muted-foreground',
                        )}
                        data-kept={item.kept}
                        key={item.location}
                        title={`${item.location} · ${item.name}`}
                      >
                        <span className={cn('truncate', item.location === problem?.location && 'text-[var(--color-danger-text)]')}>{item.name}</span>
                        <span className={cn('truncate', item.kept && 'text-[var(--color-text-secondary)]')}>{item.protocol}</span>
                        <span>{t(item.kept ? 'subscriptions.sources.preview.kept' : 'subscriptions.sources.preview.excluded')}</span>
                      </li>
                    ))}
                  </ul>
                </ScrollArea>
              </PopoverContent>
            </Popover>
          )
        : null}
    </div>
  );
}

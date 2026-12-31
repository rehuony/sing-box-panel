import { cn } from '@shared/lib/utils';
import { ArrowUpRight, Ban, CloudDownload, CornerDownRight, HardDriveUpload, Layers2, Server, Users } from 'lucide-react';

import { ruleSetIcon } from '@/constants/rule-set-icons';

import type { Tone } from './map-marks';
import type { Place } from './routing-graph';

import { StateMark } from './map-mark';
import { kindColor } from './topology-names';

/** Direct or reject, in its colour. */
export function ArrowIcon({ className, kind }: { className?: string; kind: 'direct' | 'reject' }) {
  const Icon = kind === 'direct' ? ArrowUpRight : Ban;
  return <Icon aria-hidden='true' className={cn('text-[var(--k)]', kindColor[kind], className)} />;
}

export function GroupIcon() {
  return <Layers2 aria-hidden='true' className='text-primary' />;
}

export function RestIcon() {
  return <CornerDownRight aria-hidden='true' />;
}

/** A rule set's icon, at the size of what holds it. */
export function SetIcon({ className, icon }: { className?: string; icon: string | undefined }) {
  const found = ruleSetIcon(icon);
  return <found.Icon aria-hidden='true' className={className} stroke={1.75} />;
}

/** A proxy exported by a managed host or imported from a subscription source. */
export function ProxyIcon({ manual, className }: { manual: boolean; className?: string }) {
  const Icon = manual ? HardDriveUpload : CloudDownload;
  return (
    <Icon
      aria-hidden
      className={cn('size-4 flex-none', manual ? 'text-[var(--color-text-secondary)]' : 'text-[var(--color-node-imported)]', className)}
    />
  );
}

/** The same type and state marks lead the library and the destination picker. */
export function PlaceMark({ place, tone }: { place: Place; tone?: Tone }) {
  if (place.kind === 'client') return <Users aria-hidden className={cn('size-4 flex-none text-[var(--k)]', kindColor.client)} />;
  if (place.kind === 'imported') return <ProxyIcon manual={!!place.host} />;
  if (place.group) return <Layers2 aria-hidden className='size-4 flex-none text-primary' />;
  return (
    <span aria-hidden className='relative flex-none text-muted-foreground'>
      <Server className='size-4' />
      {tone && <StateMark className='absolute -end-1 -bottom-1 size-2.5! rounded-full bg-card' tone={tone} />}
    </span>
  );
}

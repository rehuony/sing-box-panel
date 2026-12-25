import { cn } from '@shared/lib/utils';
import { ArrowUpRight, Ban, CornerDownRight, Globe, Layers2, Server, Users } from 'lucide-react';

import { ruleSetIcon } from '@/constants/rule-set-icons';

import type { Tone } from './map-marks';
import type { Place } from './routing-graph';

import { StateMark } from './map-mark';
import { kindColor } from './topology-names';

/** Direct or reject, in its colour. */
export function ArrowIcon({ kind }: { kind: 'direct' | 'reject' }) {
  const Icon = kind === 'direct' ? ArrowUpRight : Ban;
  return <Icon aria-hidden='true' className={cn('text-[var(--k)]', kindColor[kind])} />;
}

export function GroupIcon() {
  return <Layers2 aria-hidden='true' />;
}

export function RestIcon() {
  return <CornerDownRight aria-hidden='true' />;
}

/** A rule set's icon, at the size of what holds it. */
export function SetIcon({ className, icon }: { className?: string; icon: string | undefined }) {
  const found = ruleSetIcon(icon);
  return <found.Icon aria-hidden='true' className={className} stroke={1.75} />;
}

/** The same type and state marks lead the library and the destination picker. */
export function PlaceMark({ place, tone }: { place: Place; tone?: Tone }) {
  if (place.kind === 'client') return <Users aria-hidden className={cn('size-4 flex-none text-[var(--k)]', kindColor.client)} />;
  if (place.kind === 'imported') return <Globe aria-hidden className={cn('size-4 flex-none text-[var(--k)]', kindColor.imported)} />;
  if (place.group) {
    return <Layers2 aria-hidden className={cn('size-4 flex-none text-[var(--k,var(--color-text-secondary))]', place.group.kind === 'imported' && kindColor.imported)} />;
  }
  return (
    <span aria-hidden className='relative flex-none text-muted-foreground'>
      <Server className='size-4' />
      {tone && <StateMark className='absolute -end-1 -bottom-1 size-2.5! rounded-full bg-card' tone={tone} />}
    </span>
  );
}

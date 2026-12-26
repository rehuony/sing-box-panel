import type { CSSProperties } from 'react';

import { cn } from '@shared/lib/utils';

import type { Spot, Tone } from './map-marks';

import { TAU } from './map-projection';
import { isHollow, reachOf, TONES } from './map-marks';

const DOT = 4.75;

const toneColor: Record<Tone, string> = {
  down: '[--tone:var(--color-map-danger)]',
  imported: '[--tone:var(--color-map-imported)]',
  off: '[--tone:var(--color-map-danger)]',
  ok: '[--tone:var(--color-success)]',
  site: '[--tone:var(--color-map-label)]',
  user: '[--tone:var(--color-network-user)]',
  warn: '[--tone:var(--color-warning)]',
};

/** What fades keeps this share of its colour and takes the floor's for the rest. */
const faded = '[--mix:45%] dark:[--mix:46%]';
const paint = 'transition-[fill,stroke] duration-[var(--dur-short)] motion-reduce:transition-none';
const filled = 'fill-[color-mix(in_oklab,var(--tone)_var(--mix,100%),var(--color-map-floor))]';
const drawn = 'stroke-[color-mix(in_oklab,var(--tone)_var(--mix,100%),var(--color-map-floor))]';

function Dot({ tone }: { tone: Tone }) {
  return isHollow(tone)
    ? <circle className={cn('fill-popover', paint, drawn)} r={DOT - 1} strokeWidth={2} />
    : <circle className={cn(paint, filled)} r={DOT} />;
}

/** The dot of a state, as the map, its lists and its legend show it. */
export function StateMark({ className, tone }: { className?: string; tone: Tone }) {
  return (
    <svg aria-hidden='true' className={cn('flex-none overflow-visible', toneColor[tone], className)} height={12} viewBox='-6 -6 12 12' width={12}>
      <Dot tone={tone} />
    </svg>
  );
}

const lineColor = {
  preview: 'text-[var(--color-map-line)]',
  broken: 'text-[var(--color-map-broken)]',
  cut: 'text-[var(--color-map-broken)]',
  link: 'text-[color-mix(in_oklab,var(--color-map-line)_60%,var(--color-surface))] dark:text-[color-mix(in_oklab,var(--color-map-line)_50%,var(--color-surface))]',
  trace: 'text-[var(--color-map-label)]',
};

/** A line as the map draws it: with a broken link on it, dashed once none of its links works, or a trace's. */
export function LineMark({ kind }: { kind: keyof typeof lineColor }) {
  return (
    <svg aria-hidden='true' className={cn('flex-none overflow-visible stroke-current', lineColor[kind])} height={10} strokeLinecap='round' viewBox='0 0 18 10' width={18}>
      <path d='M1 5H17' strokeDasharray={kind === 'preview' ? '1 4' : kind === 'cut' ? '3 4' : undefined} strokeWidth={kind === 'trace' ? 1.8 : 1.6} />
      {kind === 'trace' ? <path className='fill-current stroke-none' d='M13 5 6 1.4 7.5 5 6 8.6z' /> : null}
    </svg>
  );
}

/** The arcs of a ring: a part for each state, the worst first, those that fade after those that do not. */
function arcsOf(spots: readonly Spot[], lit: ReadonlySet<string> | null, thick: number, ring: number) {
  const groups = (lit ? [true, false] : [true]).flatMap(on => TONES.map(tone => ({
    count: spots.filter(spot => spot.tone === tone && (!lit || lit.has(spot.id) === on)).length, on, tone,
  }))).filter(({ count }) => count > 0);
  // A lone node among dozens still shows.
  const shares = groups.map(({ count }) => Math.max(0.09, count / spots.length));
  const sum = shares.reduce((a, b) => a + b, 0);
  const length = TAU * ring;
  const gap = groups.length > 1 ? 1.6 : 0;
  let from = 0;
  return groups.map(({ on, tone }, index) => {
    const run = (shares[index]! / sum) * length;
    const at = from;
    from += run;
    const dash = (inset: number) => ({
      fill: 'none', r: ring, strokeDasharray: `${(run - gap - 2 * inset).toFixed(2)} ${length.toFixed(2)}`,
      strokeDashoffset: (-(at + gap / 2 + inset)).toFixed(2), strokeWidth: thick - 2 * inset, transform: 'rotate(-90)',
    });
    return (
      <g className={cn(toneColor[tone], !on && faded)} key={`${tone} ${on}`}>
        <circle {...dash(0)} className={cn(paint, drawn)} />
        {isHollow(tone) ? <circle {...dash(1.1)} className='stroke-popover' /> : null}
      </g>
    );
  });
}

/**
 * A mark's picture: a dot on its plate, or a ring with the number it stands
 * for. Beside what is in focus it fades, and a ring that holds some of that
 * fades its other parts.
 */
export function MarkFace({ dim, lit, spots }: {
  dim: boolean;
  lit: ReadonlySet<string> | null;
  spots: readonly Spot[];
}) {
  const radius = reachOf(spots.length);
  const large = radius > 17;
  const thick = large ? 4 : 3.2;
  // Under the pointer it grows by a pixel all round, whatever its size, which leaves its name alone.
  const grown = { '--grown': 1 + 1 / radius } as CSSProperties;
  return (
    <svg
      aria-hidden='true'
      className={cn('overflow-visible transition-transform duration-[var(--dur-short)] ease-[var(--ease-out)] group-hover/mark:scale-[var(--grown)] motion-reduce:transition-none', dim && faded)}
      height={radius * 2}
      style={grown}
      viewBox={`${-radius} ${-radius} ${radius * 2} ${radius * 2}`}
      width={radius * 2}
    >
      <circle className='fill-[var(--color-map-shadow)] group-data-dim/mark:fill-transparent' cy={0.75} r={radius + 0.75} />
      <circle className={cn('fill-[color-mix(in_oklab,var(--color-popover)_var(--mix,100%),var(--color-map-floor))]', paint)} r={radius} />
      {spots.length === 1
        ? <g className={toneColor[spots[0]!.tone]}><Dot tone={spots[0]!.tone} /></g>
        : (
            <>
              {arcsOf(spots, lit, thick, radius - thick / 2 - 1.9)}
              <text
                className={cn(
                  'fill-[color-mix(in_oklab,var(--color-foreground)_var(--mix,100%),var(--color-map-floor))] font-semibold tabular-nums group-data-dim/mark:[--mix:58%]',
                  large ? 'text-compact' : 'text-[11px]', paint,
                )}
                textAnchor='middle'
                y={large ? 4.6 : 3.9}
              >
                {spots.length}
              </text>
            </>
          )}
      {/* The plate's edge once it is chosen or has the keyboard, in the room its name leaves it. */}
      <circle
        className='fill-none stroke-primary opacity-0 group-focus-visible/mark:opacity-100 group-data-chosen/mark:opacity-100 group-data-chosen/mark:group-focus-visible/mark:stroke-foreground'
        r={radius + 0.75}
        strokeWidth={2}
      />
    </svg>
  );
}

import type { NetworkProbeHistory } from '@/api/api-client';

const WIDTH = 300;
const DAY = 86_400_000;

/** The chart's vertical room: the line runs between the two hairlines. */
const TOP = 4;
const FLOOR = 60;

const ms = (value: number) => `${value < 10 ? value.toFixed(1) : Math.round(value)} ms`;

/**
 * A link's last day of latency, one point per bucket at its middle, the line
 * broken where nothing was measured or nothing opened; a bucket that lost
 * connections marks the floor in warning. Time runs from a day before now to
 * now, so the line ends where the measurements do; its range stands at the
 * end and its name under it.
 */
export function LatencyChart({ history, label, now }: { history: NetworkProbeHistory; label: string; now: number }) {
  const span = history.bucket_seconds * 1000;
  const measured = history.items.flatMap(item => (item.round_trip_ms === undefined ? [] : [item.round_trip_ms]));
  if (measured.length === 0) return null;
  let high = Math.max(...measured);
  let low = Math.min(...measured);
  if (high - low < 1) {
    high += 0.5;
    low = Math.max(0, low - 0.5);
  }
  const x = (start: string) => ((Date.parse(start) + span / 2 - (now - DAY)) / DAY) * WIDTH;
  const y = (value: number) => FLOOR - ((value - low) / (high - low)) * (FLOOR - TOP);
  let line = '';
  let loss = '';
  let previous: number | null = null;
  for (const item of history.items) {
    const start = Date.parse(item.start);
    const left = x(item.start);
    if (item.received < item.sent) loss += `M${left.toFixed(1)} ${FLOOR}V64`;
    if (item.round_trip_ms === undefined) {
      previous = null;
      continue;
    }
    const point = `${left.toFixed(1)} ${y(item.round_trip_ms).toFixed(1)}`;
    // A bucket right after a measured one continues the line; any other starts a piece, which a dot shows alone.
    line += previous !== null && start - previous <= span ? `L${point}` : `M${point}l0.01 0`;
    previous = start;
  }
  return (
    <figure aria-label={`${label}: ${ms(Math.min(...measured))} – ${ms(Math.max(...measured))}`} className='h-21 px-4 pt-2 text-2xs text-muted-foreground' role='img'>
      <div aria-hidden='true' className='grid grid-cols-[minmax(0,1fr)_auto] gap-3'>
        <svg className='block h-14 w-full overflow-visible' preserveAspectRatio='none' viewBox={`0 0 ${WIDTH} 64`}>
          <path className='stroke-border' d={`M0 ${TOP}H${WIDTH}M0 ${FLOOR}H${WIDTH}`} vectorEffect='non-scaling-stroke' />
          <path d={line} fill='none' stroke='var(--color-text-secondary)' strokeLinecap='round' strokeLinejoin='round' strokeWidth={1.5} vectorEffect='non-scaling-stroke' />
          {loss ? <path d={loss} stroke='var(--color-warning)' strokeWidth={2} vectorEffect='non-scaling-stroke' /> : null}
        </svg>
        <div className='flex flex-col justify-between text-end tabular-nums'>
          <span>{ms(high)}</span>
          <span>{ms(low)}</span>
        </div>
      </div>
      <figcaption aria-hidden='true' className='pt-0.5'>{label}</figcaption>
    </figure>
  );
}

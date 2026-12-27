import { memo } from 'react';
import { cn } from '@shared/lib/utils';
import { useTranslation } from 'react-i18next';

import type { Mark, Place, Spot } from './map-marks';

import { MarkFace } from './map-mark';
import { SITE } from './network-model';
import { TONE_WORD } from './map-marks';

/** The name a mark shows: what is in focus in it, or the only thing it stands for or lights, or its place. */
function labelOf(
  { spots, title }: Pick<Mark, 'spots' | 'title'>, focused: string | null, lit: ReadonlySet<string> | null,
): string {
  const own = spots.find(spot => spot.id === focused);
  if (own) return own.name;
  if (spots.length === 1) return spots[0]!.name;
  const held = lit ? spots.filter(spot => lit.has(spot.id)) : [];
  return held.length === 1 ? held[0]!.name : title;
}

/** Where the engine finds a mark's element, by the id of its place. */
type Register = (id: string, element: HTMLElement | null) => void;

// On touch screens a finger has 44 pixels to hit.
const markClass = cn(
  'group/mark pointer-events-auto absolute z-[1] grid place-items-center rounded-full outline-none data-lit:z-[2] in-data-moving:cursor-grabbing!',
  'transition-opacity duration-[var(--dur-short)] ease-[var(--ease-out)] data-gone:pointer-events-none data-gone:opacity-0 motion-reduce:transition-none',
  'pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:left-1/2 pointer-coarse:after:size-11 pointer-coarse:after:-translate-1/2',
);
function frameOf(radius: number) {
  const half = Math.max(15, radius + 3);
  // Until the engine places it, a mark waits past the corner.
  return { height: half * 2, left: -half, top: -half, transform: 'translate(-99px, -99px)', width: half * 2 };
}

/** A mark's name, outlined in the floor's colour so land and lines pass behind it; a press on it is one on the mark. */
function MarkName({ children, data = false }: { children: string; data?: boolean }) {
  return (
    <span
      className={cn(
        'pointer-events-none absolute top-0 left-0 flex h-5 items-center text-xs leading-5 font-medium whitespace-nowrap opacity-0 transition-opacity duration-150 motion-reduce:transition-none',
        'data-shown:pointer-events-auto data-shown:opacity-100 data-under:pointer-events-none data-under:opacity-0',
        'text-[color-mix(in_oklab,var(--color-map-label)_86%,var(--color-map-floor))] group-data-dim/mark:text-[color-mix(in_oklab,var(--color-map-label)_58%,var(--color-map-floor))]',
        'group-data-lit/mark:text-[var(--color-map-label)] group-data-chosen/mark:text-[var(--color-map-label)]',
      )}
      data-name=''
    >
      {/* Room for the outline at both ends, which the ellipsis' clipping would cut. Forced colours would fill it. */}
      <span
        className={cn(
          '-mx-0.5 max-w-[194px] truncate px-0.5 [-webkit-text-stroke:3.5px_var(--color-map-floor)] [paint-order:stroke_fill] forced-colors:[-webkit-text-stroke:0]',
          data && 'font-[family-name:var(--font-data)]',
        )}
      >
        {children}
      </span>
    </span>
  );
}

/**
 * The button of one place, for all that its mark stands for. It is drawn
 * again only when something of its own changes, as a zoom joins and parts a
 * few marks among many.
 */
export const PlaceMark = memo(({ chosen, focused, listed, lit, mark, place, register }: {
  chosen: boolean;
  /** The node or user in focus. */
  focused: string | null;
  /** Its list is open. */
  listed: boolean;
  /** What is lit while something is in focus. */
  lit: ReadonlySet<string> | null;
  /** None for a place that another mark took in, which fades on its way there. */
  mark: Mark | undefined;
  place: Place;
  register: Register;
}) => {
  const { t } = useTranslation();
  const shown = mark ?? { radius: 7, spots: place.spots, title: place.city };
  const { radius, spots, title } = shown;
  const [only] = spots as [Spot];
  const several = spots.length > 1;
  const isLit = lit !== null && spots.some(spot => lit.has(spot.id));
  const isDim = lit !== null && !isLit;
  const name = labelOf(shown, focused, lit);
  // Of several it says how many there are, and which states among them need a look, after the name that shows.
  const worst = (['down', 'off', 'warn'] as const).filter(tone => spots.some(spot => spot.tone === tone));
  const told = several
    ? [...new Set([name, title]), t('network.map.count', { count: spots.length }), ...worst.map(tone => t(TONE_WORD[tone]))]
    : [only.name, place.city, only.state || t(TONE_WORD[only.tone])].filter(Boolean);
  return (
    <button
      aria-current={several && focused !== null && chosen ? 'true' : undefined}
      aria-expanded={several ? listed : undefined}
      aria-hidden={mark ? undefined : true}
      aria-label={told.join(', ')}
      aria-pressed={several ? undefined : only.id === focused}
      className={cn(markClass, 'cursor-pointer', listed && 'z-[4]!')}
      data-chosen={chosen ? '' : undefined}
      data-dim={isDim ? '' : undefined}
      data-gone={mark ? undefined : ''}
      data-lit={isLit ? '' : undefined}
      data-place={place.id}
      ref={element => register(place.id, element)}
      style={frameOf(radius)}
      // The engine picks the one Tab reaches as it draws, among those in view.
      tabIndex={-1}
      type='button'
    >
      <MarkFace dim={isDim} lit={isLit ? lit : null} spots={spots} />
      <MarkName>{name}</MarkName>
    </button>
  );
});

/** Where a traced address is, which opens nothing. */
export function SiteMark({ mark: { radius, spots, title }, register }: { mark: Mark; register: Register }) {
  const { t } = useTranslation();
  const [only] = spots as [Spot];
  return (
    <div
      aria-label={[only.name, title, t(TONE_WORD[only.tone])].join(', ')}
      className={markClass}
      data-lit=''
      data-place={SITE}
      ref={element => register(SITE, element)}
      role='img'
      style={frameOf(radius)}
    >
      <MarkFace dim={false} lit={null} spots={spots} />
      <MarkName data>{only.name}</MarkName>
    </div>
  );
}

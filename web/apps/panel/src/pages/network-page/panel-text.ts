import type { Tone } from './map-marks';

export const dataFace = 'font-[family-name:var(--font-data)]';
export const faint = 'text-[var(--color-text-faint)]';
export const warning = 'text-[var(--color-warning-text)]';
const danger = 'text-[var(--color-danger-text)]';

/** What a state's words read in where something is wrong. */
export const toneText: Partial<Record<Tone, string>> = { down: danger, off: danger, warn: warning };

/** A row that is one action, on a line a finger can press; where it stands sets its columns and its inset. */
export const rowClass = 'grid h-8 w-full cursor-pointer items-center rounded-[var(--radius-control)] text-start text-compact whitespace-nowrap outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)] pointer-coarse:h-11';

/** The columns of a panel's rows: a mark, a name and what its end says, in line with the details. */
export const panelRow = 'grid-cols-[1rem_minmax(0,1fr)_auto] gap-x-3 px-3';

/** An icon action at a line's end, its icon in line with the text above it. */
export const endAction = '-me-1.5 pointer-coarse:-me-3.5';

const letters = new Intl.Segmenter();

/** Where the end of a name starts, at most its later half; 0 for one so short that it stays in one piece. */
export function endOf(name: string, most: number): number {
  // A flag is one letter, not the two it is written with.
  const starts = Array.from(letters.segment(name), ({ index }) => index);
  return starts.length > 6 ? starts.at(-Math.min(most, starts.length >> 1))! : 0;
}

import { isLosslessNumber } from 'lossless-json';
import { createContext, use, useCallback, useEffect, useMemo, useState } from 'react';

import type { ConfigurationProblem } from './configuration-problems';

import { schemaDataIdentity } from './schema-ui';
import { valueAtPointer } from './canonical-document';

/** What the visual editor knows about the draft beside its values: its edits and problems. */
export interface ConfigurationReview {
  /** The saved file's document, against which a list tells its new and edited entries. */
  saved: unknown;
  /** Pointers where the draft differs from the saved file. */
  changed: readonly string[];
  touch: (pointer: string) => void;
  /** Called by whoever showed the reveal, so a section opened later does not show it again. */
  revealed: (nonce: number) => void;
  /** Whether a problem at a pointer shows: once its field is left, or after a refused save. */
  shows: (pointer: string) => boolean;
  /** The draft's problems, wherever they are. */
  problems: readonly ConfigurationProblem[];
  /** The problem the editor last asked to show, so sections and groups open on it. */
  reveal: { pointer: string; nonce: number } | null;
}

export const ConfigurationReviewContext = createContext<ConfigurationReview | null>(null);

export function useConfigurationReview(): ConfigurationReview | null {
  return use(ConfigurationReviewContext);
}

/** A form's view of the review, by pointers of the document it edits. */
export interface FormReview {
  basePointer: string;
  /**
   * The edits at or around the form's document. RJSF redraws a field only when
   * its props differ as data, ignoring functions, so the marks' data lives here.
   */
  changed: readonly string[];
  touch: (pointer: string) => void;
  /** The problems that show, in document order. */
  shown: readonly ConfigurationProblem[];
  changedAt: (pointer: string) => boolean;
  /** Whether a shown problem lies at or below a pointer. */
  problemWithin: (pointer: string) => boolean;
  /** The shown problem at a pointer itself. */
  problemAt: (pointer: string) => ConfigurationProblem | undefined;
  /** Whether an array's member is new or edited since the save. */
  entryChanged: (arrayPointer: string, index: number, value: unknown) => boolean;
}

export function within(pointer: string, base: string): boolean {
  return pointer === base || pointer.startsWith(`${base}/`);
}

/** A form's review from the editor's: what the page knows of edits and problems. */
export function formReviewFrom(review: ConfigurationReview, basePointer: string): FormReview {
  const shown = review.problems.filter((problem) => review.shows(problem.pointer));
  return {
    basePointer,
    shown: shown.filter((problem) => within(problem.pointer, basePointer)),
    changed: review.changed.filter((changed) => within(changed, basePointer) || within(basePointer, changed)),
    problemAt: (pointer) => shown.find((problem) => problem.pointer === pointer),
    problemWithin: (pointer) => shown.some((problem) => within(problem.pointer, pointer)),
    changedAt: (pointer) => review.changed.some((changed) => within(changed, pointer)),
    entryChanged: (arrayPointer, index, value) => {
      if (review.changed.some((changed) => within(changed, `${arrayPointer}/${index}`))) return true;
      if (!review.changed.includes(arrayPointer)) return false;
      const saved = valueAtPointer(review.saved, arrayPointer);
      return !Array.isArray(saved) || !saved.some((item) => JSON.stringify(item) === JSON.stringify(value));
    },
    touch: review.touch,
  };
}

/**
 * A dialog's own review of the value it edits: its problems show once a field
 * is left or after a refused apply, and it knows no edits of the saved file.
 */
export function useLocalReview(
  problems: readonly ConfigurationProblem[],
  showAll: boolean,
  basePointer: string,
  /** What the dialog edits now; another one starts with no field left yet. */
  session: unknown = null,
): FormReview {
  const [left, setLeft] = useState<{ session: unknown; pointers: ReadonlySet<string> }>(() => ({
    session,
    pointers: new Set(),
  }));
  const touch = useCallback((pointer: string) => setLeft((current) => ({
    session,
    pointers: new Set(current.session === session ? current.pointers : []).add(pointer),
  })), [session]);
  return useMemo(() => {
    const touched = left.session === session ? left.pointers : new Set<string>();
    const shown = problems.filter((problem) => showAll || touched.has(problem.pointer));
    return {
      basePointer,
      shown,
      changed: [],
      problemAt: (pointer) => shown.find((problem) => problem.pointer === pointer),
      problemWithin: (pointer) => shown.some((problem) => within(problem.pointer, pointer)),
      changedAt: () => false,
      entryChanged: () => false,
      touch,
    };
  }, [basePointer, left, problems, session, showAll, touch]);
}

/** The property a pointer names directly under a base, such as a dialog's field group key. */
export function topKey(pointer: string, basePointer: string): string {
  return (pointer.slice(basePointer.length).split('/')[1] ?? '').replaceAll('~1', '/').replaceAll('~0', '~');
}

/**
 * Brings the element of a pointer, or of its nearest parent that has one, into
 * view and focuses its control, opening the disclosures around it.
 */
export function revealPointer(container: ParentNode, pointer: string): boolean {
  for (let current = pointer; ; current = current.slice(0, current.lastIndexOf('/'))) {
    const element = container.querySelector<HTMLElement>(`[data-pointer="${CSS.escape(current)}"]`);
    if (element !== null) {
      for (let details = element.closest('details'); details !== null; details = details.parentElement?.closest('details') ?? null) details.open = true;
      // A field's control comes before the help beside its label, a list row's title before its drag handle.
      const target = element.matches('input, textarea, button')
        ? element
        : element.querySelector<HTMLElement>('[data-row-title], input:not([type=hidden]), textarea, [role=combobox], [role=switch]')
          ?? element.querySelector<HTMLElement>('button, [tabindex]:not([tabindex="-1"])');
      element.scrollIntoView({ block: 'center' });
      target?.focus({ preventScroll: true });
      return true;
    }
    if (current === '') return false;
  }
}

/**
 * Focuses a pointer's field once the render that shows it has committed, so a
 * section or tab selected for it has its fields in place.
 */
export function useRevealFocus(container: () => ParentNode | null): (pointer: string) => void {
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    if (pending === null) return;
    const root = container();
    if (root !== null) revealPointer(root, pending);
    // The reveal is spent once its field has focus.
    // eslint-disable-next-line react/set-state-in-effect
    setPending(null);
  }, [container, pending]);
  return setPending;
}

/**
 * Shows the editor's revealed problem when it lies in a scope: `open` selects
 * what holds it, then its field takes focus and the reveal is spent.
 */
export function useScopeReveal(scope: string, open?: (pointer: string) => void) {
  const review = useConfigurationReview();
  const focus = useRevealFocus(documentRoot);
  const reveal = review?.reveal ?? null;
  useEffect(() => {
    if (review === null || reveal === null || !within(reveal.pointer, scope)) return;
    open?.(reveal.pointer);
    focus(reveal.pointer);
    review.revealed(reveal.nonce);
    // Each reveal is shown once, when it is asked for or when its section opens.
    // eslint-disable-next-line react/exhaustive-deps
  }, [reveal?.nonce]);
}

function documentRoot(): ParentNode {
  return document;
}

function escapePointerToken(token: string): string {
  return token.replaceAll('~', '~0').replaceAll('/', '~1');
}

export function pointerOf(base: string, path: readonly (string | number)[]): string {
  // RJSF adds a synthetic segment beside a union's base object; it names no data.
  return base + path.filter((part) => part !== 'XxxOf').map((part) => `/${escapePointerToken(String(part))}`).join('');
}

function sameJSON(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function arrayMembersChanged(before: unknown[], after: unknown[]): boolean {
  const beforeIdentities = before.map(schemaDataIdentity);
  const afterIdentities = after.map(schemaDataIdentity);
  if (
    beforeIdentities.some((identity) => identity !== undefined)
    || afterIdentities.some((identity) => identity !== undefined)
  ) {
    return beforeIdentities.some((identity, index) => identity !== afterIdentities[index]);
  }

  const used = new Set<number>();
  for (const [index, value] of after.entries()) {
    const originalIndex = before.findIndex((candidate, candidateIndex) =>
      !used.has(candidateIndex) && sameJSON(candidate, value));
    if (originalIndex < 0) return false;
    used.add(originalIndex);
    if (originalIndex !== index) return true;
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !isLosslessNumber(value);
}

function differences(before: unknown, after: unknown, pointer: string, fields: boolean): string[] {
  if (sameJSON(before, after)) return [];
  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length !== after.length || arrayMembersChanged(before, after)) return [pointer];
    return before.flatMap((value, index) => differences(value, after[index], `${pointer}/${index}`, fields));
  }
  // Fields also count an object added or removed by its own fields.
  const left = isRecord(before) ? before : fields && before === undefined ? {} : undefined;
  const right = isRecord(after) ? after : fields && after === undefined ? {} : undefined;
  if (left !== undefined && right !== undefined) {
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    return [...keys].flatMap((key) => differences(
      left[key], right[key], `${pointer}/${escapePointerToken(key)}`, fields,
    ));
  }
  return [pointer];
}

/**
 * The pointers where two documents differ: a leaf, an object added or removed
 * as a whole, or an array whose members moved, joined or left as a whole.
 */
export function changedPointers(before: unknown, after: unknown, pointer = ''): string[] {
  return differences(before, after, pointer, false);
}

/** A draft's edits since its save, down to each field an added or removed object holds. */
export function savedChanges(saved: unknown, draft: unknown): string[] {
  return differences(saved, draft, '', true);
}

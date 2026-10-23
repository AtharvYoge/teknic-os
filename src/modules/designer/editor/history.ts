/**
 * Undo/redo of editor snapshots. A step with a coalesce key replaces the previous step with the
 * same key instead of adding one: a drag ("gesture:<n>") is one step however long it runs, and
 * repeated nudges or typing ("nudge", "text:<id>") within `windowMs` are one step.
 */

export const HISTORY_LIMIT = 200;
export const COALESCE_WINDOW_MS = 1000;

export interface History<T> {
  past: readonly T[];
  present: T;
  future: readonly T[];
  /** Key and time of the step that produced `present`. */
  key: string | null;
  at: number;
}

export const createHistory = <T>(present: T): History<T> => ({ past: [], present, future: [], key: null, at: 0 });

const coalesces = (key: string | undefined, h: History<unknown>, now: number): boolean => {
  if (!key || key !== h.key || h.past.length === 0) return false;
  return key.startsWith("gesture:") || now - h.at <= COALESCE_WINDOW_MS;
};

export function commit<T>(h: History<T>, next: T, key: string | undefined, now: number): History<T> {
  if (next === h.present) return h;
  if (coalesces(key, h, now)) return { ...h, present: next, future: [], at: now };
  const past = [...h.past, h.present];
  if (past.length > HISTORY_LIMIT) past.splice(0, past.length - HISTORY_LIMIT);
  return { past, present: next, future: [], key: key ?? null, at: now };
}

export function undo<T>(h: History<T>): History<T> {
  const previous = h.past[h.past.length - 1];
  if (previous === undefined) return h;
  return { past: h.past.slice(0, -1), present: previous, future: [h.present, ...h.future], key: null, at: 0 };
}

export function redo<T>(h: History<T>): History<T> {
  const [next, ...rest] = h.future;
  if (next === undefined) return h;
  return { past: [...h.past, h.present], present: next, future: rest, key: null, at: 0 };
}

/** Replaces the present without a step (selection changes, for example). */
export const replacePresent = <T>(h: History<T>, present: T): History<T> => ({ ...h, present });

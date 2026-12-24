// The same notebook can be on screen twice (two pages side by side) and be
// written on another device meanwhile. Whoever changes it says so here, and
// every surface that shows it follows.
import type { Page } from "../db";
import type { Stroke } from "../strokes/format";

export interface LiveChange {
  /** Every page there is now, in order. Absent when the pages did not change. */
  pages?: Page[] | null;
  gonePages?: string[];
  strokes?: Stroke[];
  goneStrokes?: string[];
  /** Pictures of imported pages that have just arrived. */
  assets?: string[];
}

type Listener = (change: LiveChange, source: unknown) => void;
const listeners = new Map<string, Set<Listener>>();

/** Hear the changes of a notebook. Returns how to stop. */
export function follow(notebookId: string, listener: Listener): () => void {
  const all = listeners.get(notebookId) ?? new Set();
  listeners.set(notebookId, all.add(listener));
  return () => {
    all.delete(listener);
    if (!all.size) listeners.delete(notebookId);
  };
}

/** Whether some surface is showing it. */
export const onScreen = (notebookId: string) => listeners.has(notebookId);

/** `source` is who made the change, so that it does not apply its own twice. */
export function announce(notebookId: string, change: LiveChange, source?: unknown) {
  for (const listener of [...(listeners.get(notebookId) ?? [])]) listener(change, source);
}

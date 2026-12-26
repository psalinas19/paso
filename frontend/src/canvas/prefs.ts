// Small per-device preferences of the notebook screen. Not notes: losing them
// only means the toolbar opens with its defaults.
import { useSyncExternalStore } from "react";
import type { Page } from "../db";
import type { ToolKind } from "./Toolbar";

export interface ToolPrefs extends WritingPrefs {
  active: "pen" | "highlighter";
  pen: number;
  size: number;
}

/** What is chosen in Settings, for every notebook at once. */
export interface WritingPrefs {
  /** Two-finger tap undoes, three-finger tap redoes. */
  gestures: boolean;
  /** Scribbling over ink erases it. Off from the factory: it can be mistaken for a crossing-out. */
  scribble: boolean;
  /** The paper of a new notebook. */
  background: Page["background"];
}

export const PAPERS = [
  { id: "grid", name: "Cuadrícula" },
  { id: "ruled", name: "Rayas" },
  { id: "blank", name: "Blanco" },
] as const;

export const DEFAULT_PREFS: ToolPrefs = { active: "pen", pen: 0, size: 1, gestures: true, scribble: false, background: "grid" };
const KEY = "paso:tools";

const index = (value: unknown, count: number, fallback: number) =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) < count ? (value as number) : fallback;

/** Whatever was stored, reduced to something the toolbar can show. */
export function parsePrefs(raw: string | null, pens: number, sizes: number): ToolPrefs {
  try {
    const saved = JSON.parse(raw ?? "{}") ?? {};
    return {
      active: saved.active === "highlighter" ? "highlighter" : "pen",
      pen: index(saved.pen, pens, DEFAULT_PREFS.pen),
      size: index(saved.size, sizes, DEFAULT_PREFS.size),
      gestures: saved.gestures !== false,
      scribble: saved.scribble === true,
      background: saved.background === "ruled" || saved.background === "blank" ? saved.background : "grid",
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function loadPrefs(pens: number, sizes: number): ToolPrefs {
  try {
    return parsePrefs(localStorage.getItem(KEY), pens, sizes);
  } catch {
    return DEFAULT_PREFS; // storage blocked
  }
}

/** The eraser and the lasso are momentary: reopening always starts on a writing tool. */
export function savePrefs(prefs: { active: ToolKind; pen: number; size: number }, writing: "pen" | "highlighter") {
  const active = prefs.active === "pen" || prefs.active === "highlighter" ? prefs.active : writing;
  keep({ ...prefs, active });
}

/** Change some of what is stored and leave the rest: two notebooks and Settings write here. */
function keep(change: Partial<ToolPrefs>) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...parsePrefs(localStorage.getItem(KEY), Infinity, Infinity), ...change }));
  } catch {
    // Nothing to do: the preference just will not stick.
  }
}

let now: WritingPrefs | undefined;
const listeners = new Set<() => void>();

export function writingPrefs(): WritingPrefs {
  if (!now) {
    const { gestures, scribble, background } = loadPrefs(Infinity, Infinity);
    now = { gestures, scribble, background };
  }
  return now;
}

export function changeWriting(change: Partial<WritingPrefs>) {
  now = { ...writingPrefs(), ...change };
  keep(now);
  for (const tell of listeners) tell();
}

/** What Settings says now, in every notebook that is open. */
export const useWritingPrefs = (): WritingPrefs =>
  useSyncExternalStore((tell) => {
    listeners.add(tell);
    return () => listeners.delete(tell);
  }, writingPrefs);

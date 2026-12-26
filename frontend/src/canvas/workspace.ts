// Which notebooks are open: the tabs, and the one or two pages on screen. Pure.
import { own } from "../account/space";

export interface Tab {
  notebookId: string;
  /** Where it was left. */
  pageId?: string;
}

/** One half of the screen, or all of it. */
export interface Pane extends Tab {
  /** Changes when the pane must start over: another notebook, or sent to a given page. */
  key: number;
  /** A saved review to show on arrival. */
  reviewId?: string;
}

export interface Workspace {
  tabs: Tab[];
  panes: Pane[];
  /** The pane last touched: what a tab or the library opens into. */
  focus: number;
}

export const EMPTY: Workspace = { tabs: [], panes: [], focus: 0 };

const nextKey = (w: Workspace) => Math.max(0, ...w.panes.map((p) => p.key)) + 1;
const at = (w: Workspace) => Math.min(w.focus, Math.max(0, w.panes.length - 1));

/** Open a notebook in the pane in use, as a tab if it was not one. */
export function open(w: Workspace, notebookId: string, pageId?: string, reviewId?: string): Workspace {
  const tab = w.tabs.find((t) => t.notebookId === notebookId);
  const focus = at(w), now = w.panes[focus];
  const tabs = tab ? w.tabs : [...w.tabs, { notebookId, pageId }];
  // Already there, and not sent anywhere in particular: leave it as it is.
  if (now?.notebookId === notebookId && !pageId && !reviewId) return { ...w, tabs, focus };
  const pane: Pane = { key: nextKey(w), notebookId, pageId: pageId ?? tab?.pageId, reviewId };
  return { tabs, focus, panes: w.panes.length ? w.panes.map((p, i) => (i === focus ? pane : p)) : [pane] };
}

/** Close a tab. Its pane shows a neighbouring tab, or goes away. */
export function close(w: Workspace, notebookId: string): Workspace {
  const index = w.tabs.findIndex((t) => t.notebookId === notebookId);
  if (index < 0) return w;
  const tabs = w.tabs.filter((t) => t.notebookId !== notebookId);
  const next = tabs[Math.min(index, tabs.length - 1)];
  let key = nextKey(w);
  let panes = w.panes.map((p) => (p.notebookId !== notebookId ? p : next ? { ...next, key: key++ } : null)).filter((p) => p !== null);
  // Two halves that end up on the same notebook are one page again.
  if (w.panes.length === 2 && panes.length === 2 && w.panes.some((p) => p.notebookId === notebookId) && panes[0].notebookId === panes[1].notebookId) {
    panes = [panes.find((p) => w.panes.includes(p)) ?? panes[0]];
  }
  return { tabs, panes, focus: Math.min(w.focus, Math.max(0, panes.length - 1)) };
}

/** Two pages side by side: the second starts as the same notebook, and takes whatever tab is tapped next. */
export function split(w: Workspace, pageId?: string): Workspace {
  if (w.panes.length !== 1) return w;
  const [pane] = w.panes;
  return { ...w, panes: [pane, { key: nextKey(w), notebookId: pane.notebookId, pageId: pageId ?? pane.pageId }], focus: 1 };
}

/** Back to one page: the one in use stays. */
export function unsplit(w: Workspace): Workspace {
  return w.panes.length < 2 ? w : { ...w, panes: [w.panes[at(w)]], focus: 0 };
}

/** Remember the page a pane is on, so the tab reopens there. Never restarts the pane. */
export function remember(w: Workspace, key: number, pageId: string): Workspace {
  const pane = w.panes.find((p) => p.key === key);
  if (!pane || pane.pageId === pageId) return w;
  return {
    ...w,
    panes: w.panes.map((p) => (p.key === key ? { ...p, pageId } : p)),
    tabs: w.tabs.map((t) => (t.notebookId === pane.notebookId ? { ...t, pageId } : t)),
  };
}

/** Keep only notebooks that can still be shown. */
export function only(w: Workspace, ids: Set<string>): Workspace {
  const panes = w.panes.filter((p) => ids.has(p.notebookId));
  return { tabs: w.tabs.filter((t) => ids.has(t.notebookId)), panes, focus: Math.min(w.focus, Math.max(0, panes.length - 1)) };
}

const KEY = own("workspace");

export function save(w: Workspace) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ tabs: w.tabs, panes: w.panes.map(({ notebookId, pageId }) => ({ notebookId, pageId })), focus: w.focus }));
  } catch {
    // Storage blocked: it opens on the library next time.
  }
}

export function restore(): Workspace {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    const sound = (list: unknown): Tab[] =>
      Array.isArray(list) ? list.filter((t) => typeof t?.notebookId === "string").map((t) => ({ notebookId: t.notebookId, ...(typeof t.pageId === "string" ? { pageId: t.pageId } : {}) })) : [];
    const panes = sound(saved?.panes).slice(0, 2).map((p, i) => ({ ...p, key: i + 1 }));
    return { tabs: sound(saved?.tabs), panes, focus: saved?.focus === 1 && panes.length === 2 ? 1 : 0 };
  } catch {
    return EMPTY;
  }
}

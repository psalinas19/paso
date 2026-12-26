// Two devices wrote on the same notebook: put both together (ADR 0016).
//
// Pure functions. A merge has three inputs: what this device has, what the
// server has, and what both had when they last agreed (the base). The unit is
// one page, one stroke or one cell. Something only one side has is either new
// there or deleted by the other, and the base tells which. The rule when in
// doubt is to keep the ink: an erased stroke that comes back is a nuisance, a
// lost one is gone.
import type { Cell, Page, SyncBase } from "../db";
import type { ExportedPage } from "../export/notebook";
import type { Stroke } from "../strokes/format";

/** The content of a notebook, as either side has it. */
export interface Copy {
  title: string;
  pages: ExportedPage[];
}

const pageMark = (p: Page) => [p.position, p.background, p.asset_id ?? ""].join("|");
/** Moving or stretching a stroke changes its points and nothing else: where it starts and what they add up to tell. */
const strokeMark = (s: Stroke) => [s.page_id, s.color, s.size, s.points.length, s.points[0], s.points.reduce((sum, [x, y]) => sum + x + 3.1 * y, 0)].join("|");
const cellMark = (c: Cell) => `${c.updated_at}${c.picture ? "p" : ""}`;

const marks = <T extends { id: string }>(items: T[], mark: (item: T) => string) => Object.fromEntries(items.map((i) => [i.id, mark(i)]));
const strokesOf = (copy: Copy) => copy.pages.flatMap((p) => p.strokes);
const cellsOf = (copy: Copy) => copy.pages.flatMap((p) => p.cells ?? []);

/** What both sides now agree on. */
export function baseOf(notebookId: string, rev: number, copy: Copy): SyncBase {
  return {
    notebook_id: notebookId, rev, title: copy.title,
    pages: marks(copy.pages.map((p) => p.page), pageMark), strokes: marks(strokesOf(copy), strokeMark), cells: marks(cellsOf(copy), cellMark),
  };
}

/** Whether a copy is exactly what the base describes. */
export function matches(base: SyncBase, copy: Copy): boolean {
  const same = (a: Record<string, string>, b: Record<string, string>) => {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
  };
  const now = baseOf(base.notebook_id, base.rev, copy);
  return base.title === now.title && same(base.pages, now.pages) && same(base.strokes, now.strokes) && same(base.cells, now.cells);
}

function pick<T extends { id: string }>(base: Record<string, string>, here: T[], there: T[], mark: (item: T) => string, newer: (mine: T, theirs: T) => T): Map<string, T> {
  const mine = new Map(here.map((i) => [i.id, i])), theirs = new Map(there.map((i) => [i.id, i]));
  const kept = new Map<string, T>();
  for (const id of new Set([...mine.keys(), ...theirs.keys()])) {
    const a = mine.get(id), b = theirs.get(id);
    if (a && b) kept.set(id, mark(a) === mark(b) || mark(a) === base[id] ? b : mark(b) === base[id] ? a : newer(a, b));
    else {
      // Gone from one side: deleted there, unless this side is new or changed since.
      const only = (a ?? b)!;
      if (base[id] !== mark(only)) kept.set(id, only);
    }
  }
  return kept;
}

export function merge(base: SyncBase | undefined, here: Copy, there: Copy): Copy {
  const from = base ?? { title: undefined, pages: {}, strokes: {}, cells: {} };
  const strokes = pick(from.strokes, strokesOf(here), strokesOf(there), strokeMark, (mine) => mine);
  const cells = pick(from.cells, cellsOf(here), cellsOf(there), cellMark, (mine, theirs) => (mine.updated_at >= theirs.updated_at ? mine : theirs));
  // A device with an older version of the app does not know photos, and gives them back without their picture.
  for (const c of [...cellsOf(there), ...cellsOf(here)]) if (c.picture && cells.has(c.id) && !cells.get(c.id)!.picture) cells.set(c.id, c);
  const pages = pick(from.pages, here.pages.map((p) => p.page), there.pages.map((p) => p.page), pageMark, (mine) => mine);
  // A page deleted on one device while the other wrote on it: the ink wins, and brings its page back.
  const known = new Map([...there.pages, ...here.pages].map((p) => [p.page.id, p.page]));
  for (const { page_id } of [...strokes.values(), ...cells.values()]) {
    if (!pages.has(page_id)) pages.set(page_id, known.get(page_id)!);
  }
  // Each device deleted the page the other kept: a notebook is never left with none.
  if (!pages.size && there.pages.length) pages.set(there.pages[0].page.id, there.pages[0].page);
  const ordered = [...pages.values()].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  // Both devices added a page at the same place: they need places of their own.
  const clash = new Set(ordered.map((p) => p.position)).size !== ordered.length;
  return {
    title: here.title === from.title ? there.title : here.title,
    pages: ordered.map((page, position) => {
      const cellsHere = [...cells.values()].filter((c) => c.page_id === page.id).sort((a, b) => a.id.localeCompare(b.id));
      return {
        page: clash ? { ...page, position } : page,
        strokes: [...strokes.values()].filter((s) => s.page_id === page.id).sort((a, b) => a.created_at - b.created_at),
        ...(cellsHere.length ? { cells: cellsHere } : {}),
      };
    }),
  };
}

/** What has to be written and removed here to turn one copy into another. */
export interface Change {
  /** Every page there is now, in order; null when none was added, moved or removed. */
  pages: Page[] | null;
  gonePages: string[];
  strokes: Stroke[];
  goneStrokes: string[];
  cells: Cell[];
  goneCells: string[];
}

export function difference(from: Copy, to: Copy): Change {
  const compare = <T extends { id: string }>(a: T[], b: T[], mark: (item: T) => string) => {
    const old = marks(a, mark), now = new Set(b.map((i) => i.id));
    return { put: b.filter((i) => old[i.id] !== mark(i)), gone: a.filter((i) => !now.has(i.id)).map((i) => i.id) };
  };
  const pages = compare(from.pages.map((p) => p.page), to.pages.map((p) => p.page), pageMark);
  const strokes = compare(strokesOf(from), strokesOf(to), strokeMark), cells = compare(cellsOf(from), cellsOf(to), cellMark);
  return {
    pages: pages.put.length || pages.gone.length ? to.pages.map((p) => p.page) : null, gonePages: pages.gone,
    strokes: strokes.put, goneStrokes: strokes.gone, cells: cells.put, goneCells: cells.gone,
  };
}

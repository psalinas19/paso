import Dexie, { type EntityTable } from "dexie";
import type { BankError, ChatMessage, CheckResponse, Exercise, Explanation, Hint, PracticeProgress, Solution } from "./review/api";
import type { PlotTree, PlotView } from "./plot/evaluate";
import type { SurfaceView } from "./plot/surface";
import type { Stroke } from "./strokes/format";
import { SPACE } from "./account/space";
import { termOf } from "./library/names";

export interface Semester {
  id: string;
  name: string;
  archived: boolean;
}

export interface Subject {
  id: string;
  semester_id: string;
  name: string;
  slug: string;
  /** Which subject template it was created from; the backend config arrives in phase 2. */
  template: string;
  tags: string[];
  /** Which of SUBJECT_COLORS marks it in the library. One not made here has none, and gets one from its name. */
  color?: number;
}

export interface Notebook {
  id: string;
  subject_id: string;
  title: string;
  position: number;
  /** Its pages are not on this iPad: the semester was archived and the server holds them (SPEC 5). */
  evicted?: boolean;
  /** The one that came with the app, to look at. It stays on this device until something is written on it. */
  example?: boolean;
}

export interface Page {
  id: string;
  notebook_id: string;
  position: number;
  background: "grid" | "ruled" | "blank";
  /** The picture the page is written on: a page of an imported PDF. See `Asset`. */
  asset_id?: string;
  /** The text that page had, to find it, place it on the map and make exams from it. */
  text?: string;
}

/** A picture pages are written on. Never changes, so it is uploaded once, apart from the notebook. */
export interface Asset {
  id: string;
  type: string;
  /** Bytes, not a Blob: a Blob does not survive every storage engine. */
  data: ArrayBuffer;
  /** The server has it. */
  uploaded?: boolean;
}

/** The part of an `Asset` a photo shows, and how. */
export interface Picture {
  asset_id: string;
  /** Height on the page, in page units. The width is the cell's `w`. */
  h: number;
  /** Left, top, width and height of the part shown, as shares of the whole picture. */
  crop: [number, number, number, number];
  /** Degrees clockwise, around its centre. */
  angle: number;
  /** Photos are drawn from the lowest to the highest. */
  z: number;
  /** When it was sent to the front: it covers the ink written before then. Without it, it is under all the ink. */
  over?: number;
}

/**
 * Something placed on the page that is not ink: Python (its code, and what it
 * last answered) or, when it has a `picture`, a photo. One table for both:
 * whatever sync, merge, archive and export do for one they do for the other.
 */
export interface Cell {
  id: string;
  notebook_id: string;
  page_id: string;
  /** Top left corner and width, in page units. */
  x: number;
  y: number;
  w: number;
  code: string;
  output?: { ok: boolean; text: string; /** Figures, as PNG data URLs. */ images: string[] } | null;
  picture?: Picture;
  /** When it last changed: which of two versions is newer. */
  updated_at: number;
}

export type Photo = Cell & { picture: Picture };
export const isPhoto = (cell: Cell): cell is Photo => !!cell.picture;

/** What the server held when this device last agreed with it: what a merge starts from. */
export interface SyncBase {
  notebook_id: string;
  rev: number;
  title: string;
  /** A fingerprint of each page, stroke and cell, by id. */
  pages: Record<string, string>;
  strokes: Record<string, string>;
  cells: Record<string, string>;
}

/** A review as shown in the panel, kept on the iPad so it can be read offline (SPEC 6.9). */
export interface Review {
  /** Same id as the Check stored by the backend. */
  id: string;
  notebook_id: string;
  page_id: string;
  /** Where on the page the reviewed selection was: [x0, y0, x1, y1] in page units. */
  box: [number, number, number, number];
  created_at: number;
  recognition: CheckResponse["recognition"];
  verification: CheckResponse["verification"];
  /** The strokes that were reviewed. Absent in reviews saved before marks existed: those get none. */
  stroke_ids?: string[];
  /** Which strokes are each step, when that could be told without guessing (see review/marks.ts). */
  step_strokes?: Record<string, string[]> | null;
  /** Steps the student retyped. Absent in reviews saved before corrections existed. */
  corrected?: string[];
  /** Level-1 hint, once asked for. Cleared when a step is corrected. */
  hint?: Hint | null;
  /** Level-2 explanation and level-3 solution, once asked for. Cleared with the hint. */
  explanation?: Explanation | null;
  solution?: Solution | null;
  /** The conversation with the tutor about this review, kept here to read it offline. */
  chat?: ChatMessage[];
  /** The practice exercise this review attempts, and what the attempt did to the streak of its mistake. */
  practice?: { exercise: Exercise; progress?: PracticeProgress | null };
  /** Where the time of the last request went, in seconds; the rest of the wait was network. */
  timing?: { total: number; model: number; verify: number };
  /** Everything this review has cost so far: reading, corrections and hint. */
  cost_usd: number;
  month_spend_usd: number;
  budget_usd: number;
  /** The student said it is wrong, and got its credits back. */
  reported?: boolean;
  /** Part of the example notebook: made here, the server does not know it. */
  example?: boolean;
}

/** A review asked for with no connection, waiting for the user to send it (SPEC 6.9). */
export interface QueuedReview {
  id: string;
  notebook_id: string;
  page_id: string;
  box: [number, number, number, number];
  created_at: number;
  /** Subject slug the backend will read it as. */
  subject: string;
  /** The selection as a PNG. Kept as bytes: a Blob does not survive every storage engine. */
  image: ArrayBuffer;
  strokes: Stroke[];
  /** The practice exercise the page attempts, if any. */
  exercise_id?: string;
}

/** A round of practice (SPEC 6.6): each exercise lives on a page of a notebook. */
export interface PracticeRound {
  /** Same id as the backend's practice session. */
  id: string;
  subject_name: string;
  exam: boolean;
  created_at: number;
  /** The notebook its pages were added to. */
  notebook_id: string;
  exercises: (Exercise & { page_id: string })[];
  cost_usd: number;
}

/** A graph of a handwritten equation (SPEC 6.10), kept with its page so it opens offline. */
export interface SavedPlot {
  id: string;
  notebook_id: string;
  page_id: string;
  created_at: number;
  /** The equation as it was read, and what the curve gives and depends on. */
  latex: string;
  label: string;
  variable: string;
  /** The expression, as the tree the card evaluates. */
  tree: PlotTree;
  /** Where it was last left: zoom and position. */
  view: PlotView;
  /** A surface z = f(x, y): its second variable, and how it was last left. */
  variable2?: string;
  surface?: SurfaceView;
}

/** The notes of whoever is writing: each account has a database of its own here (account/space.ts). */
export const db = new Dexie(SPACE) as Dexie & {
  semesters: EntityTable<Semester, "id">;
  subjects: EntityTable<Subject, "id">;
  notebooks: EntityTable<Notebook, "id">;
  pages: EntityTable<Page, "id">;
  strokes: EntityTable<Stroke, "id">;
  reviews: EntityTable<Review, "id">;
  queue: EntityTable<QueuedReview, "id">;
  /** A copy of the error bank, which lives in the backend, to read it offline. */
  errors: EntityTable<BankError, "id">;
  practice: EntityTable<PracticeRound, "id">;
  plots: EntityTable<SavedPlot, "id">;
  assets: EntityTable<Asset, "id">;
  cells: EntityTable<Cell, "id">;
  bases: EntityTable<SyncBase, "notebook_id">;
};

// Schema changes go in a new .version(n) with an upgrade function; never edit this one.
db.version(1).stores({
  semesters: "id",
  subjects: "id, semester_id",
  notebooks: "id, [subject_id+position]",
  pages: "id, [notebook_id+position]",
  // One row per stroke: autosave writes only the new stroke, never the whole page.
  strokes: "id, [page_id+created_at]",
});

// v2 (phase 2): reviews. Only the new table is declared; the others carry over untouched.
db.version(2).stores({
  reviews: "id, notebook_id, page_id, created_at",
});

// v3 (phase 3): reviews asked for offline, waiting to be sent.
db.version(3).stores({
  queue: "id, notebook_id, created_at",
});

// v4 (phase 4): the error bank as last fetched. The backend's copy is the one that counts.
db.version(4).stores({
  errors: "id, check_id, created_at",
});

// v5 (phase 4): rounds of practice, and which page holds each exercise.
db.version(5).stores({
  practice: "id, notebook_id, created_at",
});

// v6 (phase 4): graphs of handwritten equations.
db.version(6).stores({
  plots: "id, notebook_id, created_at",
});

// v7: pages of imported PDFs, Python cells, and what the server last agreed on.
db.version(7).stores({
  assets: "id",
  cells: "id, notebook_id, page_id",
  bases: "notebook_id",
});

/** Strokes of a page in drawing order. */
export function loadStrokes(pageId: string): Promise<Stroke[]> {
  return db.strokes
    .where("[page_id+created_at]")
    .between([pageId, Dexie.minKey], [pageId, Dexie.maxKey])
    .toArray();
}

/** Pages of a notebook in order. */
export function loadPages(notebookId: string): Promise<Page[]> {
  return db.pages
    .where("[notebook_id+position]")
    .between([notebookId, Dexie.minKey], [notebookId, Dexie.maxKey])
    .toArray();
}

/**
 * First run: create a semester, subject, notebook and page so writing starts at
 * once. Null when there are notebooks but none has pages here (every semester
 * is archived): then there is a library to show, not a blank start to invent.
 */
export function ensureFirstPage(): Promise<Page | null> {
  return db.transaction("rw", db.semesters, db.subjects, db.notebooks, db.pages, async () => {
    const existing = await db.pages.toCollection().first();
    if (existing) return existing;
    if (await db.notebooks.count()) return null;
    const semester = { id: crypto.randomUUID(), name: termOf(new Date()), archived: false };
    const subject = { id: crypto.randomUUID(), semester_id: semester.id, name: "General", slug: "general", template: "generic", tags: [] };
    const notebook = { id: crypto.randomUUID(), subject_id: subject.id, title: "General", position: 0 };
    const page: Page = { id: crypto.randomUUID(), notebook_id: notebook.id, position: 0, background: "grid" };
    await db.semesters.add(semester);
    await db.subjects.add(subject);
    await db.notebooks.add(notebook);
    await db.pages.add(page);
    return page;
  });
}

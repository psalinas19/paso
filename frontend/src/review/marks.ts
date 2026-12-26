// Marks on the page (SPEC 6.4): which strokes are which step, and what to draw
// beside them. Pure functions; the canvas only draws what these decide.
//
// The rule everything here serves: a mark beside the wrong line is a false
// error in plain sight. A step is placed only when its place is unambiguous;
// otherwise the review gets a single badge and no marks at all.
import type { Review } from "../db";
import { unionBox, type Box } from "../strokes/geometry";
import type { Step, StepStatus } from "./api";
import { selectionFrame } from "./frame";

export interface Inked {
  id: string;
  /** Bounding box in page units. */
  box: Box;
}

/** What moves together when lines are told apart: one stroke, or a whole fraction. */
interface Piece { box: Box; strokes: Inked[] }

/**
 * Fractions, each as one piece: a bar with something written close above it and
 * close below it. By the height of the ink alone, a fraction with room around
 * its bar reads as three lines, and no mark of the review could be placed.
 * An equals sign has no writing in between, and a minus has none that close.
 */
function pieces(strokes: Inked[]): Piece[] {
  const flat = ({ box: [x0, y0, x1, y1] }: Inked) => x1 - x0 > 3 * (y1 - y0);
  const signs = strokes.filter((s) => !flat(s));
  const heights = signs.map((s) => s.box[3] - s.box[1]).sort((a, b) => a - b);
  const tall = heights[Math.floor(heights.length * 0.75)] ?? 0; // a capital, not an x
  const owner = new Map<Inked, Piece>(strokes.map((s) => [s, { box: s.box, strokes: [s] }]));
  const join = (a: Piece, b: Piece) => {
    if (a === b) return;
    a.strokes.push(...b.strokes);
    a.box = unionBox([a.box, b.box]);
    for (const s of b.strokes) owner.set(s, a);
  };
  for (const bar of strokes.filter(flat)) {
    const [x0, y0, x1, y1] = bar.box, middle = (y0 + y1) / 2;
    const over = signs.filter(({ box: b }) => (b[0] + b[2]) / 2 > x0 && (b[0] + b[2]) / 2 < x1);
    // What crosses the bar is not above or below it: the upright of a plus.
    if (over.some(({ box: b }) => b[1] < y0 - 0.2 * tall && b[3] > y1 + 0.2 * tall && b[3] - b[1] < 1.5 * tall)) continue;
    const top = over.filter(({ box: b }) => (b[1] + b[3]) / 2 < middle && y0 - b[3] < 0.6 * tall);
    const bottom = over.filter(({ box: b }) => (b[1] + b[3]) / 2 > middle && b[1] - y1 < 0.7 * tall);
    if (!top.length || !bottom.length) continue;
    for (const s of [...top, ...bottom]) join(owner.get(bar)!, owner.get(s)!);
  }
  return [...new Set(owner.values())];
}

/**
 * Group the strokes of a selection into the lines they were written on.
 *
 * A stroke joins a line when it sits inside that line's band. Lines that all
 * but touch are then merged, so a fraction (numerator, bar, denominator) reads
 * as one line; a descender that merely dips into the next line does not merge them.
 */
export function groupRows(strokes: Inked[]): Inked[][] {
  interface Row { top: number; bottom: number; items: Inked[] }
  const rows: Row[] = [];
  for (const piece of pieces(strokes).sort((a, b) => a.box[1] - b.box[1])) {
    const [, top, , bottom] = piece.box;
    const height = Math.max(bottom - top, 1), middle = (top + bottom) / 2;
    let home: Row | undefined, best = 0;
    for (const row of rows) {
      const overlap = Math.min(bottom, row.bottom) - Math.max(top, row.top);
      const inside = middle >= row.top && middle <= row.bottom;
      if ((inside || overlap >= 0.5 * height) && overlap >= best) [home, best] = [row, overlap];
    }
    if (home) {
      home.items.push(...piece.strokes);
      home.top = Math.min(home.top, top);
      home.bottom = Math.max(home.bottom, bottom);
    } else rows.push({ top, bottom, items: [...piece.strokes] });
  }

  rows.sort((a, b) => a.top - b.top);
  const heights = rows.map((r) => r.bottom - r.top).sort((a, b) => a - b);
  const typical = Math.max(6, heights[Math.floor(heights.length / 2)] ?? 6);
  for (let i = 0; i < rows.length - 1; ) {
    const a = rows[i], b = rows[i + 1];
    const gap = b.top - a.bottom;
    const shorter = Math.max(1, Math.min(a.bottom - a.top, b.bottom - b.top));
    // Raised a little over what it follows: the exponents of the line below, not a line of their own.
    const left = (r: Row) => Math.min(...r.items.map((s) => s.box[0]));
    const exponents = -gap > 0.1 * shorter && a.bottom - a.top < 0.8 * (b.bottom - b.top) && left(a) > left(b) + typical;
    // Nearly touching, or one mostly inside the other.
    if ((gap >= 0 && gap < 0.3 * typical) || -gap > 0.5 * shorter || exponents) {
      rows.splice(i, 2, { top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom), items: [...a.items, ...b.items] });
      i = Math.max(0, i - 1);
    } else i++;
  }
  return rows.map((row) => row.items.sort((a, b) => a.box[0] - b.box[0]));
}

/**
 * Which strokes are each step, or null when that cannot be told. Steps come in
 * reading order, so lines and steps are paired one to one, and only when there
 * are exactly as many lines as steps. Any other count means a line was split or
 * two were joined somewhere, and guessing where would put marks on wrong lines.
 */
export function placeSteps(stepIds: string[], strokes: Inked[]): Record<string, string[]> | null {
  if (!stepIds.length) return null;
  const rows = groupRows(strokes);
  if (rows.length !== stepIds.length) return null;
  return Object.fromEntries(stepIds.map((id, i) => [id, rows[i].map((s) => s.id)]));
}

/** Below this share of the ink inside some box, the boxes do not describe this page. */
const COVERED = 0.8;

/**
 * Which strokes are each step, from the boxes the model gave (2c, stage 2). The
 * boxes are approximate and in proportions of the image; the strokes decide.
 *
 * A stroke belongs to the box its centre falls in, and to the nearest one when
 * two claim it. A step without a box, or whose box holds no ink, is simply left
 * out: it gets no mark. And when much of the ink is outside every box, or a box
 * takes strokes from the middle of a line that another one also claims, the
 * boxes are not to be trusted and the answer is null: one badge, no marks.
 */
export function placeByBoxes(steps: Pick<Step, "id" | "box">[], strokes: Inked[], selection: Box): Record<string, string[]> | null {
  const frame = selectionFrame(selection);
  const w = frame.width / frame.scale, h = frame.height / frame.scale;
  const boxes = steps.flatMap(({ id, box }) =>
    box ? [{ id, box: [frame.x + box.x0 * w, frame.y + box.y0 * h, frame.x + box.x1 * w, frame.y + box.y1 * h] as Box }] : [],
  );
  if (!boxes.length || !strokes.length) return null;
  const owner = new Map<string, string>();
  for (const stroke of strokes) {
    const x = (stroke.box[0] + stroke.box[2]) / 2, y = (stroke.box[1] + stroke.box[3]) / 2;
    const distance = (b: Box) => Math.abs(y - (b[1] + b[3]) / 2) / Math.max(1, b[3] - b[1]);
    const [home] = boxes.filter(({ box: b }) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]).sort((a, b) => distance(a.box) - distance(b.box));
    if (home) owner.set(stroke.id, home.id);
  }
  if (owner.size < COVERED * strokes.length) return null;
  // Two steps on one line sit side by side. Interleaved, one box is on the wrong line.
  for (const row of groupRows(strokes)) {
    const runs = row.map((s) => owner.get(s.id)).filter((id, i, all) => id && id !== all[i - 1]);
    if (new Set(runs).size !== runs.length) return null;
  }
  const placed: Record<string, string[]> = {};
  for (const [stroke, id] of owner) (placed[id] ??= []).push(stroke);
  return placed;
}

export type MarkTone = StepStatus | "stale";

/** One thing to draw on a page and to open when tapped. */
export interface Mark {
  reviewId: string;
  pageId: string;
  /** The step it marks; null for the single badge of a review whose steps could not be placed. */
  stepId: string | null;
  strokeIds: string[];
  tone: MarkTone;
  /** For the badge: how many steps have an error. */
  errors: number;
}

/**
 * Everything to draw for a notebook's reviews.
 *
 * - The newest review of a piece of ink wins: an older one that shares a stroke
 *   with it is dropped entirely.
 * - A review whose ink has since been erased in part is stale: its marks turn
 *   grey instead of pretending the verdict still describes the page.
 * - Problem data gets no mark: nothing was checked, so there is nothing to say.
 */
export function marksFor(reviews: Review[], alive: (strokeId: string) => boolean): Mark[] {
  const claimed = new Set<string>();
  const marks: Mark[] = [];
  for (const review of [...reviews].sort((a, b) => b.created_at - a.created_at)) {
    const ink = review.stroke_ids;
    if (!ink?.length || ink.some((id) => claimed.has(id))) continue;
    ink.forEach((id) => claimed.add(id));
    const remaining = ink.filter(alive);
    if (!remaining.length) continue; // all of it erased: nothing left to mark
    const stale = remaining.length < ink.length;
    const status = new Map(review.verification.steps.map((v) => [v.step_id, v.status]));
    const errors = review.verification.steps.filter((v) => v.status === "error").length;
    const base = { reviewId: review.id, pageId: review.page_id, errors };

    if (!review.step_strokes) {
      const tone: MarkTone = stale ? "stale" : errors ? "error" : [...status.values()].includes("correct") ? "correct" : "unverifiable";
      marks.push({ ...base, stepId: null, strokeIds: remaining, tone });
      continue;
    }
    for (const step of review.recognition.steps) {
      const strokeIds = (review.step_strokes[step.id] ?? []).filter(alive);
      if (!strokeIds.length || step.relation === "given") continue;
      marks.push({ ...base, stepId: step.id, strokeIds, tone: stale ? "stale" : (status.get(step.id) ?? "unverifiable") });
    }
  }
  return marks;
}

export const MARK_RADIUS = 7; // page units

/**
 * Where a mark sits: in the margin left of its line, level with its middle.
 * When there is no room on the left it goes to the right end instead. A badge
 * sits on the top-right corner of the reviewed ink.
 */
export function markAnchor(box: Box, badge: boolean, pageWidth: number): [number, number] {
  if (badge) return [Math.min(pageWidth - MARK_RADIUS - 2, box[2] + MARK_RADIUS), Math.max(MARK_RADIUS + 2, box[1] - MARK_RADIUS)];
  const y = (box[1] + box[3]) / 2;
  const left = box[0] - MARK_RADIUS - 6;
  return left >= MARK_RADIUS + 2 ? [left, y] : [Math.min(pageWidth - MARK_RADIUS - 2, box[2] + MARK_RADIUS + 6), y];
}

/** The mark under a point, with a touch target wider than the drawing. */
export function markAt<T extends { anchor: [number, number] }>(placed: T[], x: number, y: number, reach: number): T | undefined {
  let found: T | undefined, nearest = reach;
  for (const mark of placed) {
    const d = Math.hypot(mark.anchor[0] - x, mark.anchor[1] - y);
    if (d <= nearest) [found, nearest] = [mark, d];
  }
  return found;
}



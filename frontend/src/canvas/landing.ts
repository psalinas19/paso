// Where something dragged over the notebook ends up: on which page, and where on
// it. A page only draws what is inside it, so whatever is left past its edge
// cannot be seen or picked up again. Pure functions; NotebookCanvas applies them.
import type { Stroke } from "../strokes/format";
import { boxOf, unionBox, type Box } from "../strokes/geometry";
import { PAGE_H, PAGE_W } from "./view";

export interface Landing {
  page: number;
  /** To add to the coordinates it had on the page it came from. */
  dx: number;
  dy: number;
}

/** How far to push what goes from `lo` to `hi` so that it stays within `room`. */
function push(lo: number, hi: number, room: number, whole: boolean): number {
  if (whole && hi - lo <= room) return lo < 0 ? -lo : hi > room ? room - hi : 0;
  const middle = (lo + hi) / 2; // it does not fit, or may hang over the edge: half of it stays in sight
  return middle < 0 ? -middle : middle > room ? room - middle : 0;
}

/**
 * A box dropped somewhere, in the coordinates of page `from`. It goes to the page
 * under its middle, or the nearest one. `whole` keeps all of it on the page, as
 * ink needs: half a line of an equation is worse than one that moved a little.
 */
export function landing(box: Box, from: number, pages: number, pitch: number, whole: boolean): Landing {
  const middle = from * pitch + (box[1] + box[3]) / 2;
  const page = Math.max(0, Math.min(pages - 1, Math.round((middle - PAGE_H / 2) / pitch)));
  const shift = (from - page) * pitch;
  return { page, dx: push(box[0], box[2], PAGE_W, whole), dy: shift + push(box[1] + shift, box[3] + shift, PAGE_H, whole) };
}

export const shifted = (s: Stroke, dx: number, dy: number, page_id = s.page_id): Stroke => ({ ...s, page_id, points: s.points.map(([x, y, p]) => [x + dx, y + dy, p]) });

/**
 * Ink that an earlier version left on its old page when it was moved to another
 * one, where it could not be seen. Only what lies over a page that exists: ink
 * begun in the margin was never moved, and nobody misses it. What fell in the
 * gap between the two pages belongs to the same move (it can be a minus sign).
 */
export function strayInk(strokes: Stroke[], from: number, pageIds: string[], pitch: number): { before: Stroke[]; after: Stroke[] } {
  const groups = new Map<number, Stroke[]>(), gap = new Map<number, Stroke[]>();
  for (const s of strokes) {
    const [, y0, , y1] = boxOf(s.points);
    if (y1 >= 0 && y0 <= PAGE_H) continue; // some of it is in sight
    const middle = (y0 + y1) / 2, page = from + Math.floor(middle / pitch);
    if (middle - Math.floor(middle / pitch) * pitch > PAGE_H) {
      const next = middle > 0 ? from + 1 : from - 1; // between two pages
      if (Math.abs(middle) < pitch + PAGE_H) gap.set(next, [...(gap.get(next) ?? []), s]);
    } else if (page >= 0 && page < pageIds.length) groups.set(page, [...(groups.get(page) ?? []), s]);
  }
  const before: Stroke[] = [], after: Stroke[] = [];
  for (const [page, found] of groups) {
    const all = [...found, ...(gap.get(page) ?? [])], shift = (from - page) * pitch;
    const box = unionBox(all.map((s) => boxOf(s.points)));
    // Together, so that what was written keeps its shape.
    const dx = push(box[0], box[2], PAGE_W, true), dy = shift + push(box[1] + shift, box[3] + shift, PAGE_H, true);
    before.push(...all);
    after.push(...all.map((s) => shifted(s, dx, dy, pageIds[page])));
  }
  return { before, after };
}

import type { Box } from "../strokes/geometry";

/** Clear of the handles of the selection, and of the knob that turns a photo. */
const GAP = 18, KNOB = 52, EDGE = 8;

/**
 * Where the bar of a selection goes, in points of the screen, or null when the
 * selection is out of sight. Above ink, where the hand that drew the lasso does
 * not cover it; under a photo, whose knob is above. On the other side when it
 * does not fit there, and over the selection when it fits nowhere.
 */
export function barPlace(box: Box, bar: { width: number; height: number }, room: { top: number; width: number; height: number }, photo: boolean): { x: number; y: number } | null {
  const [x0, y0, x1, y1] = box;
  if (y1 < room.top || y0 > room.height || x1 < 0 || x0 > room.width) return null;
  const lowest = room.height - bar.height - EDGE;
  const knobAbove = y0 - KNOB > 80;
  const above = y0 - GAP - bar.height - (photo && knobAbove ? KNOB : 0), below = y1 + GAP + (photo && !knobAbove ? KNOB : 0);
  const fits = (y: number) => y >= room.top && y <= lowest;
  const y = (photo ? [below, above] : [above, below]).find(fits) ?? Math.max(room.top, lowest - 24);
  const middle = (Math.max(0, x0) + Math.min(room.width, x1)) / 2;
  return { x: Math.round(Math.max(EDGE, Math.min(room.width - bar.width - EDGE, middle - bar.width / 2))), y: Math.round(y) };
}

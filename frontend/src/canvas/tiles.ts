import { PAGE_W, type View } from "./view";

/**
 * The notebook is drawn on tiles, like a map: each is drawn once, and moving
 * the page moves them all together without drawing anything again. Drawing on,
 * or copying, a canvas as big as the screen for each frame is what an iPad
 * cannot do in time.
 */

/** Size of a tile on screen, in CSS px. Wide and low: a notebook is read downwards. */
const WIDE = 512, HIGH = 256;

/** How many unused tiles are kept to be used again. */
export const SPARE_TILES = 12;

export interface TileAt {
  col: number;
  row: number;
}

export const tileKey = ({ col, row }: TileAt) => `${col}/${row}`;

/** Its size in points of the screen: always whole, so that tiles meet exactly. */
export const tileSize = (dpr: number): [number, number] => [Math.round(WIDE * dpr), Math.round(HIGH * dpr)];

/**
 * The tiles, of those drawn at scale `s`, that cover what `view` shows on a
 * surface of `width` × `height`, and `margin` more on each side. Only where
 * there is notebook: `docHeight` is how long it is, in page units.
 */
export function tilesAround(view: View, s: number, dpr: number, width: number, height: number, docHeight: number, margin: number): TileAt[] {
  const [w, h] = tileSize(dpr), k = (s / view.s) * dpr;
  const cols = Math.ceil((PAGE_W * s * dpr) / w), rows = Math.ceil((docHeight * s * dpr) / h);
  const span = (from: number, length: number, size: number, count: number) => [
    Math.max(0, Math.floor((-from * k) / size) - margin),
    Math.min(count - 1, Math.ceil(((length - from) * k) / size) - 1 + margin),
  ];
  const [c0, c1] = span(view.tx, width, w, cols), [r0, r1] = span(view.ty, height, h, rows);
  const found: TileAt[] = [];
  for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) found.push({ col, row });
  return found;
}

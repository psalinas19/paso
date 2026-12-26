// Photos on the page: where they are, and what moving, stretching, turning and
// cropping does to them. Pure geometry; NotebookCanvas draws and keeps them.
import type { Photo } from "../db";
import type { Point } from "../strokes/format";
import { boxOf, fractionInside, type Box, type XY } from "../strokes/geometry";
import { PAGE_H, PAGE_W } from "./view";

const RAD = Math.PI / 180;
/** Smaller than this it could not be grabbed again. */
export const MIN_SIDE = 16;
/** Turning by hand, it holds on to these while it is close. */
const SNAP = 45, SNAP_REACH = 3;

export const centreOf = (p: Photo): XY => [p.x + p.w / 2, p.y + p.picture.h / 2];

function turned([x, y]: XY, angle: number): XY {
  const cos = Math.cos(angle * RAD), sin = Math.sin(angle * RAD);
  return [x * cos - y * sin, x * sin + y * cos];
}

/** Its corners as they are on the page, clockwise from its own top left. */
export function cornersOf(p: Photo): XY[] {
  const [cx, cy] = centreOf(p), w = p.w / 2, h = p.picture.h / 2;
  return ([[-w, -h], [w, -h], [w, h], [-w, h]] as XY[]).map((c) => {
    const [x, y] = turned(c, p.picture.angle);
    return [cx + x, cy + y];
  });
}

export const photoBox = (p: Photo): Box => boxOf(cornersOf(p));

export function hitsPhoto(p: Photo, x: number, y: number): boolean {
  const [cx, cy] = centreOf(p), [dx, dy] = turned([x - cx, y - cy], -p.picture.angle);
  return Math.abs(dx) <= p.w / 2 && Math.abs(dy) <= p.picture.h / 2;
}

export const inOrder = (photos: Photo[]) => [...photos].sort((a, b) => a.picture.z - b.picture.z || a.id.localeCompare(b.id));

/** The one on top at a point of the page. */
export const photoAt = (photos: Photo[], x: number, y: number): Photo | undefined => inOrder(photos).reverse().find((p) => hitsPhoto(p, x, y));

/** Whether a lasso takes it: like a stroke, when at least half of it is inside. */
export function inLasso(p: Photo, loop: XY[]): boolean {
  const [a, b, , d] = cornersOf(p), points: Point[] = [];
  for (let i = 0.1; i < 1; i += 0.2) for (let j = 0.1; j < 1; j += 0.2) points.push([a[0] + (b[0] - a[0]) * i + (d[0] - a[0]) * j, a[1] + (b[1] - a[1]) * i + (d[1] - a[1]) * j, 0]);
  return fractionInside(points, loop) >= 0.5;
}

/**
 * The photo after its selection box is moved or stretched by `f`. Turned a
 * quarter, the page's width is the photo's height; in between, each side takes
 * its share. A stretch past the opposite edge does not mirror it.
 */
export function transformed(p: Photo, f: (x: number, y: number) => XY): Photo {
  const [cx, cy] = f(...centreOf(p)), o = f(0, 0);
  const sx = Math.abs(f(1, 0)[0] - o[0]), sy = Math.abs(f(0, 1)[1] - o[1]);
  const c = Math.cos(p.picture.angle * RAD) ** 2, s = 1 - c;
  let kw = sx * c + sy * s, kh = sx * s + sy * c;
  if (sx === sy) {
    // Kept in proportion, also when it hits the minimum.
    kw = kh = Math.max(sx, MIN_SIDE / Math.min(p.w, p.picture.h));
  }
  const w = Math.max(MIN_SIDE, p.w * kw), h = Math.max(MIN_SIDE, p.picture.h * kh);
  return { ...p, x: cx - w / 2, y: cy - h / 2, w, picture: { ...p.picture, h } };
}

/** Turned to an angle, around its centre. */
export const withAngle = (p: Photo, angle: number): Photo => ({ ...p, picture: { ...p.picture, angle: ((angle % 360) + 360) % 360 } });

/** The angle after dragging the knob from `start` to `now`, holding on to the straight ones. */
export function draggedAngle(p: Photo, start: XY, now: XY): number {
  const [cx, cy] = centreOf(p);
  const angle = p.picture.angle + (Math.atan2(now[1] - cy, now[0] - cx) - Math.atan2(start[1] - cy, start[0] - cx)) / RAD;
  const near = Math.round(angle / SNAP) * SNAP;
  return Math.abs(angle - near) <= SNAP_REACH ? near : angle;
}

/** Show another part of the picture: what was already in view stays where it was, at the size it was. */
export function cropped(p: Photo, crop: Photo["picture"]["crop"]): Photo {
  const [x0, y0, w0, h0] = p.picture.crop, [x1, y1, w1, h1] = crop;
  const fullW = p.w / w0, fullH = p.picture.h / h0;
  const w = fullW * w1, h = fullH * h1, [cx, cy] = centreOf(p);
  const [dx, dy] = turned([(x1 + w1 / 2 - x0 - w0 / 2) * fullW, (y1 + h1 / 2 - y0 - h0 / 2) * fullH], p.picture.angle);
  return { ...p, x: cx + dx - w / 2, y: cy + dy - h / 2, w, picture: { ...p.picture, h, crop } };
}

/** Where a new photo of `pw` x `ph` pixels goes: around a point, at a size that leaves room to write. */
export function placed(pw: number, ph: number, at: XY): { x: number; y: number; w: number; h: number } {
  const k = Math.min((PAGE_W * 0.6) / pw, (PAGE_H * 0.4) / ph), w = pw * k, h = ph * k;
  const keep = (t: number, side: number, room: number) => Math.max(12, Math.min(room - side - 12, t - side / 2));
  return { x: keep(at[0], w, PAGE_W), y: keep(at[1], h, PAGE_H), w, h };
}

/** Draw it on a canvas already in page coordinates. */
export function drawPhoto(ctx: CanvasRenderingContext2D, p: Photo, bitmap: ImageBitmap) {
  const [cx, cy] = centreOf(p), { crop: [x, y, w, h], angle, h: tall } = p.picture;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle * RAD);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, x * bitmap.width, y * bitmap.height, w * bitmap.width, h * bitmap.height, -p.w / 2, -tall / 2, p.w, tall);
  ctx.restore();
}

// A surface z = f(x, y): sampling it, turning it and putting it in drawing order.
// Pure, like evaluate.ts: the card only paints what comes out of here.
import { evaluate, type PlotTree } from "./evaluate";

export interface SurfaceView {
  /** Turn around the vertical axis and tilt towards the viewer, in radians. */
  yaw: number;
  pitch: number;
  /** The square of the plane that is drawn: both variables go from -half to half around the centre. */
  x: number;
  y: number;
  half: number;
}

export const START: SurfaceView = { yaw: -0.65, pitch: 0.5, x: 0, y: 0, half: 5 };

export interface Surface {
  /** Heights on an (n + 1) x (n + 1) grid, row by row along y. NaN where there is none to draw. */
  z: Float64Array;
  n: number;
  z0: number;
  z1: number;
}

export function sampleSurface(tree: PlotTree, view: SurfaceView, n = 44): Surface {
  const z = new Float64Array((n + 1) * (n + 1));
  const at = (centre: number, i: number) => centre - view.half + (2 * view.half * i) / n;
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    const value = evaluate(tree, at(view.x, i), at(view.y, j));
    z[j * (n + 1) + i] = Number.isFinite(value) ? value : NaN;
  }
  const sorted = [...z].filter((v) => !Number.isNaN(v)).sort((a, b) => a - b);
  if (!sorted.length) return { z, n, z0: -1, z1: 1 };
  let z0 = sorted[0], z1 = sorted[sorted.length - 1];
  // One spike (a pole) must not flatten everything else: then the range is that
  // of the bulk, and what goes beyond it is left out instead of cut flat, which
  // would draw a plateau that is not there.
  const lo = sorted[Math.floor(sorted.length * 0.04)], hi = sorted[Math.ceil(sorted.length * 0.96) - 1];
  if (z1 - z0 > 6 * (hi - lo) && hi > lo) {
    const pad = (hi - lo) * 0.15;
    z0 = lo - pad;
    z1 = hi + pad;
    for (let k = 0; k < z.length; k++) if (z[k] < z0 || z[k] > z1) z[k] = NaN;
  }
  if (z1 - z0 < 1e-9 * Math.max(1, Math.abs(z0))) {
    // Flat: give it room instead of a box with no height.
    z0 -= 1;
    z1 += 1;
  }
  return { z, n, z0, z1 };
}

/** How tall the box is next to its sides, both from -1 to 1. */
const TALL = 0.75;

/** A point of the box, each coordinate from -1 to 1, as seen: right, up, and depth (bigger is nearer). */
export function project(view: Pick<SurfaceView, "yaw" | "pitch">, x: number, y: number, z: number): [number, number, number] {
  const cos = Math.cos(view.yaw), sin = Math.sin(view.yaw), up = z * TALL;
  const right = x * cos - y * sin, away = x * sin + y * cos;
  return [right, up * Math.cos(view.pitch) + away * Math.sin(view.pitch), up * Math.sin(view.pitch) - away * Math.cos(view.pitch)];
}

export interface Face {
  /** Four corners, right and up. */
  at: [number, number][];
  depth: number;
  /** Height of its middle, 0 at the bottom of the box and 1 at the top. */
  level: number;
}

/** The pieces of the surface from the farthest to the nearest: painted in that order, the near ones cover. */
export function facesOf(surface: Surface, view: Pick<SurfaceView, "yaw" | "pitch">): Face[] {
  const { z, n, z0, z1 } = surface, faces: Face[] = [];
  const seen = Array.from(z, (value, k) => (Number.isNaN(value) ? null : project(view, ((k % (n + 1)) * 2) / n - 1, (Math.floor(k / (n + 1)) * 2) / n - 1, ((value - z0) * 2) / (z1 - z0) - 1)));
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const ids = [j * (n + 1) + i, j * (n + 1) + i + 1, (j + 1) * (n + 1) + i + 1, (j + 1) * (n + 1) + i];
    const corners = ids.map((id) => seen[id]);
    if (corners.some((c) => !c)) continue; // no value at a corner: a hole, not a guess
    faces.push({
      at: corners.map((c) => [c![0], c![1]]),
      depth: corners.reduce((sum, c) => sum + c![2], 0) / 4,
      level: (ids.reduce((sum, id) => sum + z[id], 0) / 4 - z0) / (z1 - z0),
    });
  }
  return faces.sort((a, b) => a.depth - b.depth);
}

/** Turn by a drag of (dx, dy), as parts of the width of the drawing. It never goes past looking straight down, or from below. */
export function turn(view: SurfaceView, dx: number, dy: number): SurfaceView {
  return { ...view, yaw: (view.yaw + dx * Math.PI) % (2 * Math.PI), pitch: Math.max(-0.2, Math.min(Math.PI / 2, view.pitch + dy * Math.PI)) };
}

export function widen(view: SurfaceView, factor: number): SurfaceView {
  const half = view.half * factor;
  return half < 1e-3 || half > 1e4 ? view : { ...view, half };
}

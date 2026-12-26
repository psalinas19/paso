import { expect, test } from "vitest";
import type { Point } from "./format";
import { cornersOf, outline, steady, svgPath, trusted, withoutBacktracks, type Loop } from "./outline";
import { shapePoints } from "./shapes";

const ink = (points: Point[], scale?: number, tool: "pen" | "highlighter" = "pen", size = 2) => outline({ points, size, tool, scale });

/** How many times the filled shape goes around a point: 0 is paper; below 0, or 0 inside the ink, would be a hole. */
function winding(loops: Loop[], x: number, y: number): number {
  let n = 0;
  for (const loop of loops) {
    // The drawn curve goes through the middle of each side.
    const at = loop.flatMap((a, i) => {
      const z = loop[(i + loop.length - 1) % loop.length], b = loop[(i + 1) % loop.length];
      const from = [(z[0] + a[0]) / 2, (z[1] + a[1]) / 2], to = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      return [0, 0.25, 0.5, 0.75].map((t) => [0, 1].map((k) => (1 - t) ** 2 * from[k] + 2 * t * (1 - t) * a[k] + t * t * to[k]));
    });
    at.forEach((a, i) => {
      const b = at[(i + 1) % at.length];
      if (a[1] <= y === b[1] <= y) return;
      if (a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]) > x) n += b[1] > a[1] ? 1 : -1;
    });
  }
  return n;
}
const inked = (loops: Loop[], x: number, y: number) => winding(loops, x, y) !== 0;
/** Thickness of a stroke that runs across, measured at `x`. */
function thickness(loops: Loop[], x: number, y: number) {
  let n = 0;
  for (let d = -5; d <= 5; d += 0.02) if (inked(loops, x, y + d)) n++;
  return n * 0.02;
}

const line: Point[] = Array.from({ length: 20 }, (_, i) => [100 + i * 5, 200, 0.5]);
/** An "o" of that radius as the pen gives it: rounded to whole pixels of the screen, at zoom `s`. */
const ring = (radius: number, s: number, n = 40): Point[] =>
  Array.from({ length: n + 1 }, (_, i) => [
    Math.round((50 + radius * Math.sin((i / n) * 2 * Math.PI)) * s) / s, Math.round((50 - radius * Math.cos((i / n) * 2 * Math.PI)) * s) / s, 0.3,
  ]);

test("a stroke is filled around its points, as thick as asked and with round ends", () => {
  const loops = ink(line);
  expect(loops).toHaveLength(1); // a steady line is one piece
  expect(thickness(loops, 150, 200)).toBeCloseTo(1.93, 1);
  expect(inked(loops, 99.6, 200)).toBe(true);
  expect(inked(loops, 98.8, 200)).toBe(false);
  const d = svgPath({ points: line, size: 2, tool: "pen" });
  expect(d).toMatch(/^M[^M]*Z$/);
  expect(d).not.toMatch(/NaN|Infinity/);
});

test("written up close, a small letter keeps its shape", () => {
  // An "o" 6 points tall at 6x. Measured on the page and not on the screen, the
  // smoothing used to eat its first and last three points and closed it into a blot.
  const loops = ink(ring(3, 6), 6);
  expect(inked(loops, 50, 50)).toBe(false); // still open
  for (let a = 0; a < 6.28; a += 0.1) {
    const at = (r: number) => inked(loops, 50 + r * Math.sin(a), 50 - r * Math.cos(a));
    expect([at(2), at(3), at(4)]).toEqual([false, true, false]); // and round, all around
  }
});

test("coordinates rounded to whole pixels do not show as steps", () => {
  // A gentle slope: up close, a staircase.
  const steps: Point[] = Array.from({ length: 80 }, (_, i) => [i * 0.9, Math.round(i * 0.23), 0.3]);
  const calm = steady(steps, 1, new Set());
  const off = (points: Point[]) => Math.max(...points.slice(4, -4).map((p) => Math.abs(p[1] - (p[0] / 0.9) * 0.23)));
  expect(off(steps)).toBeGreaterThan(0.45);
  expect(off(calm)).toBeLessThan(0.2);
});

test("taking the tremor out does not shrink a curve", () => {
  const exact: Point[] = Array.from({ length: 60 }, (_, i) => [50 + 6 * Math.sin(i / 8), 50 - 6 * Math.cos(i / 8), 0.3]);
  for (const p of steady(exact, 1, new Set())) expect(Math.abs(Math.hypot(p[0] - 50, p[1] - 50) - 6)).toBeLessThan(0.1);
});

test("a corner stays sharp, a curve is not taken for one", () => {
  const v: Point[] = Array.from({ length: 41 }, (_, i) => [i, 40 - 2 * Math.abs(i - 20), 0.5]);
  expect([...cornersOf(v, 4)]).toEqual([20]);
  expect(inked(ink(v, 1), 20, 40)).toBe(true);
  expect(cornersOf(ring(8, 1), 4).size).toBe(0);
  // The square a pause makes: its sides straight, its corners where they were.
  const square = shapePoints({ kind: "polygon", vertices: [[10, 10], [50, 10], [50, 40], [10, 40]] });
  const loops = ink(square);
  for (const [x, y] of [[50, 10], [50, 40], [10, 40]]) expect(inked(loops, x, y)).toBe(true);
  for (let x = 14; x < 48; x += 3) expect(thickness(loops, x, 10)).toBeCloseTo(1.93, 1);
});

test("no folds, holes or notches where the line turns tighter than it is thick", () => {
  const knots: Point[][] = [
    ring(0.5, 100), ring(0.9, 20), // loops smaller than the nib
    [[0, 0, 0.5], [20, 0, 0.5], [0, 0.4, 0.5], [20, 0.8, 0.5], [0, 1.2, 0.5]], // back over itself
    Array.from({ length: 60 }, (_, i): Point => [10 + Math.sin(i * 2.4) * 0.7, 10 + Math.cos(i * 1.7) * 0.7, i / 60]), // a pen leaning in place
  ];
  for (const points of knots) for (const scale of [1.3, 6]) {
    const loops = ink(points, scale), xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    for (let x = Math.min(...xs) - 2; x < Math.max(...xs) + 2; x += 0.23) for (let y = Math.min(...ys) - 2; y < Math.max(...ys) + 2; y += 0.19) expect(winding(loops, x, y)).toBeGreaterThanOrEqual(0);
    if (scale === 6) for (const p of points) expect(inked(loops, p[0], p[1])).toBe(true);
  }
});

test("a fast stroke with samples far apart reaches its corners and its end, and does not thin out", () => {
  const fast: Point[] = [[0, 0, 0.5], [60, 80, 0.5], [120, 0, 0.5], [180, 80, 0.5], [240, 0, 0.5]];
  const loops = ink(fast);
  expect(fast.map(([x, y]) => inked(loops, x, y))).toEqual(fast.map(() => true));
  for (const x of [30, 90, 150, 210]) expect(thickness(loops, x, 40)).toBeGreaterThan(1.3); // across a slope
});

test("leaning on the pen does not flood the page, and a stroke does not start with a blot", () => {
  const at = (pressure: number) => thickness(ink(line.map(([x, y]): Point => [x, y, pressure])), 150, 200);
  expect(at(0.5)).toBeGreaterThan(at(0.1)); // pressing is still seen
  expect(at(1) / at(0.3)).toBeLessThan(1.25);
  // 0.5 is what was written down when the pen landed without saying how hard.
  const landed = line.map(([x, y], i): Point => [x, y, i ? 0.1 : 0.5]);
  expect(thickness(ink(landed), 100, 200)).toBeCloseTo(at(0.1), 1);
  expect(thickness(ink(line, 1, "highlighter", 12).slice(), 150, 200)).toBeCloseTo(10, 0); // the marker does not feel it
});

test("a single tap draws a round dot", () => {
  const dot = ink([[50, 50, 0.5]]);
  for (let a = 0; a < 6.28; a += 0.3) expect([0.9, 1.1].map((r) => inked(dot, 50 + 0.966 * r * Math.cos(a), 50 + 0.966 * r * Math.sin(a)))).toEqual([true, false]);
  expect(ink([])).toEqual([]);
  expect(ink([[5, 5, 0.5], [5, 5, 0.6]])).toHaveLength(1);
});

test("a sample that steps back for an instant is dropped; a real turn is kept", () => {
  // Forward, a hair back, forward again: what a fast stroke looks like when a
  // batch of pen samples overlaps the one before. It used to draw as a notch.
  const fast: Point[] = [[0, 0, 0.5], [20, 0, 0.5], [40, 0.4, 0.5], [36, 0.6, 0.5], [60, 0.2, 0.5], [80, 0, 0.5]];
  expect(withoutBacktracks(fast).map((p) => p[0])).toEqual([0, 20, 40, 60, 80]);

  // A "v": the pen turns and keeps going the new way.
  const v: Point[] = [[0, 0, 0.5], [10, 20, 0.5], [20, 40, 0.5], [30, 20, 0.5], [40, 0, 0.5]];
  expect(withoutBacktracks(v)).toEqual(v);
  // Going back over the same line (the stem of a "t" retraced) is writing, not noise.
  const retrace: Point[] = [[0, 0, 0.5], [0, 20, 0.5], [0, 40, 0.5], [0, 30, 0.5], [0, 10, 0.5], [0, 0, 0.5]];
  expect(withoutBacktracks(retrace)).toEqual(retrace);
  // Every point of a fast zigzag is meant.
  const zigzag: Point[] = [[0, 0, 0.5], [60, 80, 0.5], [120, 0, 0.5], [180, 80, 0.5], [240, 0, 0.5]];
  expect(withoutBacktracks(zigzag)).toEqual(zigzag);
});

test("the browser's guess is drawn along a steady line and nowhere else", () => {
  const run: Point[] = Array.from({ length: 8 }, (_, i) => [i * 4, 0, 0.4]);
  expect(trusted(run, [[32, 0, 0], [36, 0.5, 0]], 1)).toEqual([[32, 0, 0.4], [36, 0.5, 0.4]]);
  expect(trusted(run, [[32, 0, 0], [70, 0, 0]], 1)).toHaveLength(1); // too far ahead
  expect(trusted(run, [[28, 9, 0]], 1)).toEqual([]); // off to one side
  const resting = [...run, ...Array.from({ length: 5 }, (_, i): Point => [28 + (i % 2) * 0.4, 0, 0.6])];
  expect(trusted(resting, [[33, 0, 0]], 1)).toEqual([]); // the pen stopped: it would smear
  const turning: Point[] = [[0, 0, 0.4], [4, 0, 0.4], [8, 0, 0.4], [8, 4, 0.4], [8, 8, 0.4]];
  expect(trusted(turning, [[8, 12, 0]], 1)).toEqual([]);
});

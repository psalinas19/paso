// From the samples of the pen to the shape that is filled. Screen, PDF, PNG and
// SVG all fill this same shape, so an exported page looks like the one on screen.
// Rendering only: the stored points stay as the pen gave them.
import type { Point, Stroke } from "./format";

/** What it takes to draw a stroke. `scale` is the zoom it was written at (see format.ts). */
export type Inked = Pick<Stroke, "points" | "size" | "tool" | "scale">;

/** A closed curve: it goes through the middle of each side, with the vertices as controls. */
export type Loop = [x: number, y: number][];

/** Zoom taken for strokes that do not say: a page as wide as an iPad held upright. */
const USUAL_SCALE = 1.3;

// The next four are in screen pixels *when it was written*. The unsteadiness of a
// hand and the rounding of the coordinates have a size on the glass, not on the
// page: written at 5x, a letter needs a fifth of the smoothing, or it is lost.
const REACH = 7; // how far the samples that steady one another may be
const MAX_SHIFT = 0.75; // how far that may move one: what rounding to whole pixels can have moved it
const ARM = 4; // length of the two arms that tell a corner from a curve
const CLOSE = 1; // samples nearer than this to the one before add nothing


const NEIGHBOURS = 8; // samples to each side, at most: a pen at rest gives hundreds in one spot
const CORNER = Math.cos((85 * Math.PI) / 180);
/** How far, in page units, the drawn line may be from the ideal curve. A tenth of a pixel at 5x. */
const TOLERANCE = 0.012;

/**
 * Half the thickness, as a part of the size. Pressing harder thickens the line,
 * less and less: a ballpoint, not a brush. It hardly grows past the usual pressure,
 * so leaning on the pen does not flood the page.
 */
const halfWidth = (pressure: number, tool: Stroke["tool"]) =>
  tool === "highlighter" ? 0.5 : 0.35 + 0.3 * pressure - 0.19 * Math.max(0, pressure - 0.3) ** 1.5;

/**
 * Drop the samples that make a stroke double back on itself for an instant.
 *
 * A pen moving fast sometimes reports a sample that lies *behind* the previous
 * one (browsers batch pen samples, and a batch can overlap the one before). The
 * stroke then goes forward, a hair back, and forward again, and the outline
 * shows it as a notch: the line looks fractured. A sample is dropped when it
 * retreats a little along the direction of travel and the next one carries on
 * forward; a real change of direction keeps going the new way, so it is left alone.
 */
export function withoutBacktracks(points: Point[]): Point[] {
  if (points.length < 3) return points;
  const out: Point[] = [points[0]];
  let before: Point | null = null; // the last sample somewhere else than the newest one
  for (let i = 1; i < points.length; i++) {
    const p = points[i], last = out[out.length - 1], next = points[i + 1];
    if (p[0] === last[0] && p[1] === last[1]) {
      out.push(p); // a pen that waits: how long it did is worth knowing
      continue;
    }
    if (before && next) {
      const dx = last[0] - before[0], dy = last[1] - before[1]; // direction of travel
      const back = (p[0] - last[0]) * dx + (p[1] - last[1]) * dy;
      const onward = (next[0] - p[0]) * dx + (next[1] - p[1]) * dy;
      // Went back a little, then on again past where it had been: a stray sample.
      // As far back as it had come is the pen's doing: the points of a fast zigzag.
      const little = gap(p, last) < 0.5 * gap(last, before);
      if (little && back < 0 && onward > 0 && (next[0] - last[0]) * dx + (next[1] - last[1]) * dy > 0) continue;
    }
    before = last;
    out.push(p);
  }
  return out;
}

const length = (x: number, y: number) => Math.sqrt(x * x + y * y); // Math.hypot is several times slower
const gap = (a: Point | Node, b: Point | Node) => length(a[0] - b[0], a[1] - b[1]);

/** The samples where the pen turned sharply: the tip of a "v", the corner of a rectangle. They stay put, and sharp. */
export function cornersOf(points: Point[], arm: number): Set<number> {
  const corners = new Set<number>();
  let best = -1, sharpest = CORNER;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    let a = i - 1, b = i + 1;
    while (a > 0 && gap(points[a], p) < arm) a--;
    while (b < points.length - 1 && gap(points[b], p) < arm) b++;
    const ux = p[0] - points[a][0], uy = p[1] - points[a][1], vx = points[b][0] - p[0], vy = points[b][1] - p[1];
    const u = length(ux, uy), v = length(vx, vy);
    // An arm cut short by the end of the stroke says nothing about direction.
    const cos = u < arm * 0.9 || v < arm * 0.9 ? 1 : (ux * vx + uy * vy) / (u * v);
    // One for each turn: the sharpest of the samples that belong to it.
    if (best >= 0 && (cos >= CORNER || gap(points[best], p) > arm)) {
      corners.add(best);
      best = -1;
      sharpest = CORNER;
    }
    if (cos < sharpest) {
      sharpest = cos;
      best = i;
    }
  }
  if (best >= 0) corners.add(best);
  return corners;
}

/**
 * Take the tremor out without rounding what was meant. Around each sample goes the
 * parabola that best fits its neighbours in time. Unlike an average, it follows a
 * curve instead of cutting it, and the line does not lag behind the pen. An end is
 * fitted with what comes before it, a corner from each of its two sides, so both
 * stay sharp. No sample moves further than `MAX_SHIFT`.
 */
export function steady(points: Point[], px: number, corners: Set<number>): Point[] {
  const reach2 = (REACH * px) ** 2, most = MAX_SHIFT * px, last = points.length - 1;
  /** Where the samples from `i - before` to `i + after` put sample `i`, as a step from where it is. */
  const fit = (i: number, before: number, after: number): [number, number] => {
    const p = points[i], side = !before || !after;
    let s0 = 1, s1 = 0, s2 = 0, s3 = 0, s4 = 0, x0 = 0, x1 = 0, x2 = 0, y0 = 0, y1 = 0, y2 = 0;
    for (const way of [-1, 1]) {
      const room = way < 0 ? before : after;
      for (let n = 1; n <= room; n++) {
        const q = points[i + way * n], x = q[0] - p[0], y = q[1] - p[1];
        const far = ((x * x + y * y) / reach2) * (side ? 3 : 1); // one side alone: only the nearest ones
        if (far >= 1) break;
        const k = way * n, kk = k * k, w = (1 - far) * (1 - kk / (NEIGHBOURS + 1) ** 2);
        s0 += w;
        s1 += w * k;
        s2 += w * kk;
        s3 += w * kk * k;
        s4 += w * kk * kk;
        x0 += w * x;
        x1 += w * k * x;
        x2 += w * kk * x;
        y0 += w * y;
        y1 += w * k * y;
        y2 += w * kk * y;
        if (corners.has(i + k)) break;
      }
    }
    // Normal equations: a straight line from one side, a parabola from both.
    const a = side ? s2 : s2 * s4 - s3 * s3, b = side ? -s1 : s2 * s3 - s1 * s4, c = side ? 0 : s1 * s3 - s2 * s2;
    const det = s0 * a + s1 * b + s2 * c;
    return det > 1e-9 ? [(x0 * a + x1 * b + x2 * c) / det, (y0 * a + y1 * b + y2 * c) / det] : [0, 0];
  };
  return points.map((p, i): Point => {
    const before = Math.min(NEIGHBOURS, i), after = Math.min(NEIGHBOURS, last - i);
    // Pressure is noisier than position, and every jump in it would be a bulge.
    let pressure = 0, count = 0;
    for (let k = -before; k <= after; k++) {
      const w = NEIGHBOURS + 1 - Math.abs(k);
      pressure += points[i + k][2] * w;
      count += w;
    }
    let [dx, dy] = fit(i, before, corners.has(i) ? 0 : after);
    if (corners.has(i)) {
      const [x, y] = fit(i, 0, after);
      dx = (dx + x) / 2;
      dy = (dy + y) / 2;
    }
    const moved = Math.sqrt(dx * dx + dy * dy), k = moved > most ? most / moved : 1;
    return [p[0] + dx * k, p[1] + dy * k, pressure / count];
  });
}

/** A point of the centre line with half the thickness there. */
type Node = [x: number, y: number, r: number];

/** A smooth curve through the samples, as close together as it takes to look round at any zoom. */
function centreLine(points: Point[], corners: Set<number>, size: number, tool: Stroke["tool"]): Node[] {
  const n = points.length, r = (i: number) => size * halfWidth(points[i][2], tool);
  const out: Node[] = [[points[0][0], points[0][1], r(0)]];
  // Direction of the curve at a sample, weighing each side by how near it is: with
  // samples unevenly spaced, a plain average swings wide and draws loops of its own.
  const tangent = (i: number): [number, number] | null => {
    if (i === 0 || i === n - 1 || corners.has(i)) return null;
    const a = points[i - 1], p = points[i], b = points[i + 1], da = gap(a, p), db = gap(p, b);
    const x = ((p[0] - a[0]) / da) * db + ((b[0] - p[0]) / db) * da, y = ((p[1] - a[1]) / da) * db + ((b[1] - p[1]) / db) * da;
    return [x / (da + db), y / (da + db)];
  };
  let from = tangent(0);
  for (let i = 0; i < n - 1; i++) {
    const p = points[i], q = points[i + 1], d = gap(p, q), to = tangent(i + 1), r0 = r(i), r1 = r(i + 1);
    const cx = (q[0] - p[0]) / d, cy = (q[1] - p[1]) / d;
    // An end or a corner leaves in the way that makes the simplest curve.
    const t0 = from ?? (to ? [1.5 * cx - 0.5 * to[0], 1.5 * cy - 0.5 * to[1]] : [cx, cy]);
    const t1 = to ?? (from ? [1.5 * cx - 0.5 * from[0], 1.5 * cy - 0.5 * from[1]] : [cx, cy]);
    const bend = length(t0[0] - cx, t0[1] - cy) + length(t1[0] - cx, t1[1] - cy);
    const steps = Math.min(24, Math.max(1, Math.ceil(Math.sqrt((d * bend) / (8 * TOLERANCE)))));
    for (let k = 1; k < steps; k++) {
      const t = k / steps, u = 1 - t, h0 = u * u * (1 + 2 * t), h1 = t * t * (3 - 2 * t), g0 = u * u * t * d, g1 = -t * t * u * d;
      out.push([p[0] * h0 + q[0] * h1 + t0[0] * g0 + t1[0] * g1, p[1] * h0 + q[1] * h1 + t0[1] * g0 + t1[1] * g1, r0 + (r1 - r0) * t]);
    }
    out.push([q[0], q[1], r1]);
    from = to;
  }
  return out;
}

const HALF_TURN = 8; // sides of a round end

/** Half a circle around `c`, turning from `angle` the same way as the rest of the outline. */
function roundEnd(loop: Loop, c: Node, angle: number) {
  // The curve runs through the middle of the sides: a hair further out, it is the circle.
  const r = c[2] / Math.cos(Math.PI / HALF_TURN / 2) ** 0.5;
  for (let k = 0; k <= HALF_TURN; k++) {
    const a = angle + (k * Math.PI) / HALF_TURN;
    loop.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
  }
}

/**
 * The ribbon around a stroke, as closed curves to fill together (non-zero rule).
 *
 * Where the line turns tighter than its own thickness, one ribbon would fold over
 * itself and leave notches or holes. There it is cut in two with round ends that
 * overlap: every piece turns the same way, so together they fill without a seam.
 */
export function outline({ points, size, tool, scale }: Inked): Loop[] {
  if (!points.length) return [];
  const px = 1 / (scale ?? USUAL_SCALE);
  const raw = withoutBacktracks(firstPressure(points)), corners = cornersOf(raw, ARM * px);
  const kept: Point[] = [], sharp = new Set<number>();
  steady(raw, px, corners).forEach((p, i) => {
    const near = kept.length && gap(p, kept[kept.length - 1]) < CLOSE * px;
    if (near && i === raw.length - 1 && kept.length > 1) kept.pop(); // it ends where the pen left
    else if (near && !corners.has(i)) return;
    if (kept.length && gap(p, kept[kept.length - 1]) < 1e-6) return;
    if (corners.has(i)) sharp.add(kept.length);
    kept.push(p);
  });
  const line = centreLine(kept, sharp, size, tool);
  if (line.length === 1) {
    const dot: Loop = [], c = line[0];
    // A tap: as thick as it was ever pressed.
    c[2] = size * halfWidth(Math.max(...points.map((p) => p[2])), tool);
    roundEnd(dot, c, 0);
    dot.pop();
    roundEnd(dot, c, Math.PI);
    dot.pop();
    return [dot];
  }
  const loops: Loop[] = [];
  let left: Loop = [], right: Loop = [], start = 0;
  const angle = (i: number) => Math.atan2(line[i + 1][1] - line[i][1], line[i + 1][0] - line[i][0]);
  const close = (end: number) => {
    const loop = left;
    roundEnd(loop, line[end], angle(end - 1) - Math.PI / 2);
    for (let i = right.length - 1; i >= 0; i--) loop.push(right[i]);
    roundEnd(loop, line[start], angle(start) + Math.PI / 2);
    loops.push(loop);
    left = [];
    right = [];
    start = end;
  };
  for (let i = 1; i < line.length - 1; i++) {
    const [x, y, r] = line[i], a = line[i - 1], b = line[i + 1];
    const da = length(x - a[0], y - a[1]), db = length(b[0] - x, b[1] - y);
    const ux = (x - a[0]) / da, uy = (y - a[1]) / da, vx = (b[0] - x) / db, vy = (b[1] - y) / db;
    const cos = ux * vx + uy * vy, half = Math.sqrt(Math.max(0, (1 - cos) / (1 + cos))); // tangent of half the turn
    if (cos < 0.8 || r * half * 2 > Math.min(da, db)) {
      close(i);
      continue;
    }
    // Square to the line, a little longer where it bends so both sides keep their distance.
    const m = r / (1 + cos), nx = (uy + vy) * m, ny = -(ux + vx) * m;
    left.push([x + nx, y + ny]);
    right.push([x - nx, y - ny]);
  }
  close(line.length - 1);
  return loops;
}

/** Safari says no pressure at the first touch, and older versions of this app wrote 0.5 for it: every stroke began with a blot. */
function firstPressure(points: Point[]): Point[] {
  const [a, b] = points;
  return b && a[2] === 0.5 && b[2] < 0.5 ? [[a[0], a[1], b[2]], ...points.slice(1)] : points;
}

/** What a Path2D, a canvas or anything that draws curves has in common. */
export interface Pencil {
  moveTo(x: number, y: number): void;
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void;
  closePath(): void;
}

/** Draw the outline of a stroke: smooth curves that pass through the middle of each side. */
export function trace(to: Pencil, loops: Loop[]) {
  for (const loop of loops) {
    let a = loop[loop.length - 1], b = loop[0];
    to.moveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    for (let i = 0; i < loop.length; i++) {
      a = loop[i];
      b = loop[i + 1] ?? loop[0];
      to.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    }
    to.closePath();
  }
}

export function inkPath(stroke: Inked): Path2D {
  const path = new Path2D();
  trace(path, outline(stroke));
  return path;
}

/** The same as SVG path data. */
export function svgPath(stroke: Inked): string {
  const f = (n: number) => String(Math.round(n * 1000) / 1000);
  let d = "";
  trace({
    moveTo: (x, y) => void (d += `M${f(x)} ${f(y)}`),
    quadraticCurveTo: (cx, cy, x, y) => void (d += `Q${f(cx)} ${f(cy)} ${f(x)} ${f(y)}`),
    closePath: () => void (d += "Z"),
  }, outline(stroke));
  return d;
}

/**
 * How much of what the browser guesses the pen will do next is worth drawing.
 * A guess is good along a steady line. When the pen slows, turns or rests, it
 * shoots past and is taken back on the next frame: up close, ink that smears.
 */
export function trusted(points: Point[], guess: Point[], px: number): Point[] {
  const n = points.length;
  if (n < 5 || !guess.length) return [];
  const last = points[n - 1], mid = points[n - 3], old = points[n - 5];
  const vx = last[0] - mid[0], vy = last[1] - mid[1], ux = mid[0] - old[0], uy = mid[1] - old[1];
  const v = length(vx, vy), u = length(ux, uy);
  if (v < 2 * px || v < 0.6 * u || ux * vx + uy * vy < 0.95 * u * v) return [];
  const out: Point[] = [];
  for (const p of guess) {
    const dx = p[0] - last[0], dy = p[1] - last[1], d = length(dx, dy);
    if (d > 2 * v || dx * vx + dy * vy < 0.9 * d * v) break;
    out.push([p[0], p[1], last[2]]);
  }
  return out;
}

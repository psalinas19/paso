import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import type { SavedPlot } from "../db";
import { CardFrame } from "./CardFrame";
import { evaluate, formatValue, niceTicks } from "./evaluate";
import { facesOf, project, sampleSurface, START, turn, widen, type Surface, type SurfaceView } from "./surface";

const W = 320;
const H = 280;
/** Pixels per unit of the box, whose corners reach 1.41 to each side: what is left is for the numbers. */
const SCALE = 88;
/** Its centre, a little to the right: the numbers of the height go on the left. */
const CX = W / 2 + 12;
const AXIS = "#98a2b3";
const INK = "#475467";
/** One hue, light at the bottom and dark at the top: the height, and nothing else. */
const LOW = [207, 224, 252], HIGH = [22, 53, 138];
const colour = (level: number, by = 1) => `rgb(${LOW.map((low, i) => Math.round((low + (HIGH[i] - low) * level) * by)).join(" ")})`;

function draw(canvas: HTMLCanvasElement, plot: SavedPlot, surface: Surface, view: SurfaceView) {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, H);
  ctx.font = "11px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  const put = (x: number, y: number, z: number): [number, number] => {
    const [right, up] = project(view, x, y, z);
    return [CX + right * SCALE, H / 2 - up * SCALE];
  };
  const line = (a: [number, number], b: [number, number], style: string) => {
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.lineTo(...b);
    ctx.strokeStyle = style;
    ctx.stroke();
  };
  ctx.lineWidth = 1;
  // The floor and the edge of the far corner, behind everything.
  const depth = (x: number, y: number) => project(view, x, y, 0)[2];
  const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  corners.forEach(([x, y], i) => line(put(x, y, -1), put(...corners[(i + 1) % 4], -1), "#d0d5dd"));
  const far = corners.reduce((a, b) => (depth(...b) < depth(...a) ? b : a));
  line(put(...far, -1), put(...far, 1), "#d0d5dd");

  for (const face of facesOf(surface, view)) {
    ctx.beginPath();
    face.at.forEach(([right, up], i) => (i ? ctx.lineTo(CX + right * SCALE, H / 2 - up * SCALE) : ctx.moveTo(CX + right * SCALE, H / 2 - up * SCALE)));
    ctx.closePath();
    ctx.fillStyle = colour(face.level);
    ctx.fill();
    // The mesh, a little darker than the face: without it the shape cannot be read.
    ctx.lineWidth = 0.5;
    ctx.strokeStyle = colour(face.level, 0.84);
    ctx.stroke();
  }

  // Ticks go on the two near edges of the floor and on the leftmost upright one.
  ctx.lineWidth = 1;
  const label = (text: string, at: [number, number], from: [number, number], away: number, style = INK) => {
    const d = Math.hypot(at[0] - from[0], at[1] - from[1]) || 1;
    ctx.fillStyle = style;
    ctx.fillText(text, at[0] + ((at[0] - from[0]) / d) * away, at[1] + ((at[1] - from[1]) / d) * away);
  };
  const middle = put(0, 0, -1);
  const nearY = depth(0, -1) > depth(0, 1) ? -1 : 1, nearX = depth(-1, 0) > depth(1, 0) ? -1 : 1;
  const along = (centre: number) => niceTicks(centre - view.half, centre + view.half, 6);
  line(put(-1, nearY, -1), put(1, nearY, -1), AXIS);
  line(put(nearX, -1, -1), put(nearX, 1, -1), AXIS);
  // Looked at along an edge, its numbers fall on top of each other: they are left out.
  const long = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]) > 90;
  if (long(put(-1, nearY, -1), put(1, nearY, -1))) for (const x of along(view.x)) {
    const t = (x - view.x) / view.half;
    if (Math.abs(t) < 0.95) label(formatValue(x), put(t, nearY, -1), put(t, 0, -1), 11);
  }
  if (long(put(nearX, -1, -1), put(nearX, 1, -1))) for (const y of along(view.y)) {
    const t = (y - view.y) / view.half;
    if (Math.abs(t) < 0.95) label(formatValue(y), put(nearX, t, -1), put(0, t, -1), 11);
  }
  const left = corners.reduce((a, b) => (put(...b, 0)[0] < put(...a, 0)[0] ? b : a));
  if (long(put(...left, -1), put(...left, 1))) {
    line(put(...left, -1), put(...left, 1), AXIS);
    ctx.textAlign = "right";
    ctx.fillStyle = INK;
    for (const z of niceTicks(surface.z0, surface.z1, 4)) {
      const [px, py] = put(...left, ((z - surface.z0) * 2) / (surface.z1 - surface.z0) - 1);
      ctx.fillText(formatValue(z), px - 5, py);
    }
    ctx.textAlign = "center";
  }
  ctx.font = "italic 600 13px system-ui, sans-serif";
  label(plot.variable, put(0, nearY, -1), middle, 27, "#1f2a44");
  label(plot.variable2 ?? "", put(nearX, 0, -1), middle, 27, "#1f2a44");
}

/**
 * The graph of z = f(x, y). One finger turns it, two make the square of the
 * plane bigger or smaller. Drawn from the saved tree: no connection needed.
 */
export function SurfaceCard({ plot, pinned, onPin, onView, onClose }: {
  plot: SavedPlot;
  pinned: boolean;
  onPin(): void;
  onView(view: SurfaceView): void;
  onClose(): void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState(plot.surface ?? START);
  const latest = useRef(view);
  latest.current = view;
  const touches = useRef(new Map<number, { x: number; y: number }>());
  // Turning it does not change its heights: only another square does.
  const surface = useMemo(() => sampleSurface(plot.tree, view), [plot.tree, view.x, view.y, view.half]);
  useEffect(() => {
    // One drawing per frame, however many times the finger moved.
    const frame = requestAnimationFrame(() => canvas.current && draw(canvas.current, plot, surface, view));
    return () => cancelAnimationFrame(frame);
  }, [plot, surface, view]);

  const settle = (next: SurfaceView) => {
    setView(next);
    onView(next);
  };
  const down = (e: PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  const move = (e: PointerEvent) => {
    const before = touches.current.get(e.pointerId);
    if (!before) return;
    const now = { x: e.clientX, y: e.clientY };
    touches.current.set(e.pointerId, now);
    const other = [...touches.current].find(([id]) => id !== e.pointerId)?.[1];
    if (!other) return setView((v) => turn(v, (now.x - before.x) / W, (now.y - before.y) / W));
    const was = Math.hypot(before.x - other.x, before.y - other.y), is = Math.hypot(now.x - other.x, now.y - other.y);
    if (was > 0 && is > 0) setView((v) => widen(v, was / is));
  };
  const up = (e: PointerEvent) => {
    if (touches.current.delete(e.pointerId) && !touches.current.size) onView(latest.current);
  };
  const second = plot.variable2 ?? "";
  const range = (centre: number) => `${formatValue(centre - view.half)} a ${formatValue(centre + view.half)}`;
  // Taken from the points of the mesh, not from the exact highest one: no more digits than that is worth.
  const about = (z: number) => formatValue(Number(z.toPrecision(3)));
  const steps = [-1, -0.5, 0, 0.5, 1];
  const empty = surface.z.every(Number.isNaN);

  return (
    <CardFrame latex={plot.latex} pinned={pinned} onPin={onPin} onClose={onClose}>
      <canvas
        ref={canvas}
        style={{ width: W, height: H }}
        role="img"
        aria-label={`Superficie de ${plot.label} según ${plot.variable} y ${second}`}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onWheel={(e) => settle(widen(view, e.deltaY > 0 ? 1.15 : 1 / 1.15))}
      />
      <p className="readout">
        {empty ? "No tiene valores en esta región." : `Gírala con el dedo. ${plot.variable}, ${second}: de ${range(view.x)}. Altura: de ${about(surface.z0)} a ${about(surface.z1)}, aproximadamente.`}
      </p>
      <div className="row">
        <button type="button" aria-label="Acercar" onClick={() => settle(widen(view, 1 / 1.5))}>＋</button>
        <button type="button" aria-label="Alejar" onClick={() => settle(widen(view, 1.5))}>－</button>
        <button type="button" onClick={() => settle({ ...view, yaw: 0, pitch: Math.PI / 2 })}>Desde arriba</button>
        <button type="button" onClick={() => settle(START)}>Restablecer</button>
      </div>
      <details>
        <summary>Tabla de valores</summary>
        <table className="surface-table">
          <thead>
            <tr><th>{second} \ {plot.variable}</th>{steps.map((s) => <th key={s}>{formatValue(view.x + s * view.half)}</th>)}</tr>
          </thead>
          <tbody>
            {steps.map((row) => {
              const y = view.y + row * view.half;
              return <tr key={row}><th>{formatValue(y)}</th>{steps.map((s) => <td key={s}>{formatValue(evaluate(plot.tree, view.x + s * view.half, y))}</td>)}</tr>;
            })}
          </tbody>
        </table>
      </details>
    </CardFrame>
  );
}

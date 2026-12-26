import { confirm } from "../ui/confirm";
import { useEffect, useImperativeHandle, useRef, useState, type PointerEvent as Press, type Ref } from "react";
import { markPending } from "../backup/sync";
import { PITCH } from "../canvas/NotebookCanvas";
import { PAGE_W, type View } from "../canvas/view";
import { db, type Cell } from "../db";
import { runCell, stopCell } from "./run";

/** What the canvas moves, without React: the cells travel with the paper. */
export interface CellLayerHandle { place(view: View): void }

/**
 * Python cells over the page (SPEC addendum, ADR 0017). They live in page
 * coordinates inside one layer, and the layer follows the pan and the zoom.
 */
export function CellLayer({ cells, pageIds, view, readOnly, ref }: {
  cells: Cell[];
  pageIds: string[];
  view(): View | undefined;
  readOnly: boolean;
  ref: Ref<CellLayerHandle>;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const place = (v: View) => {
    if (layer.current) layer.current.style.transform = `translate(${v.tx}px, ${v.ty}px) scale(${v.s})`;
  };
  useImperativeHandle(ref, () => ({ place }), []);
  useEffect(() => {
    const now = view();
    if (now) place(now);
  });
  return (
    <div ref={layer} className="cells">
      {cells.map((cell) => {
        const page = pageIds.indexOf(cell.page_id);
        return page < 0 ? null : <CellBox key={cell.id} cell={cell} page={page} pageIds={pageIds} scale={() => view()?.s ?? 1} readOnly={readOnly} />;
      })}
    </div>
  );
}

function CellBox({ cell, page, pageIds, scale, readOnly }: { cell: Cell; page: number; pageIds: string[]; scale(): number; readOnly: boolean }) {
  const top = page * PITCH;
  const [code, setCode] = useState(cell.code);
  const [status, setStatus] = useState("");
  const box = useRef<HTMLElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  /** The code as last written to or read from the database: anything else there came from another device. */
  const known = useRef(cell.code);
  const timer = useRef(0);
  const latest = useRef(code);
  latest.current = code;

  const save = (change: Partial<Cell>) => {
    void db.cells.update(cell.id, { ...change, updated_at: Date.now() }).then(() => markPending(cell.notebook_id));
  };
  const keep = () => {
    clearTimeout(timer.current);
    timer.current = 0;
    if (latest.current === known.current) return;
    known.current = latest.current;
    save({ code: latest.current });
  };
  useEffect(() => {
    if (cell.code === known.current || timer.current) return;
    known.current = cell.code;
    setCode(cell.code);
  }, [cell.code]);
  useEffect(() => () => keep(), []);
  useEffect(() => {
    const a = area.current!;
    a.style.height = "0";
    a.style.height = `${a.scrollHeight}px`; // as tall as its code
  }, [code, cell.w]);

  const run = async () => {
    keep();
    save({ output: await runCell(cell.id, cell.notebook_id, latest.current, setStatus) });
    setStatus("");
  };
  /** Drag to move, or to widen. The box follows the finger directly; the database hears about it at the end. */
  const drag = (kind: "move" | "width") => (e: Press<HTMLElement>) => {
    if (readOnly || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const handle = e.currentTarget, from = [e.clientX, e.clientY], s = scale();
    handle.setPointerCapture(e.pointerId);
    let next: Partial<Cell> = {};
    const move = (m: PointerEvent) => {
      const dx = (m.clientX - from[0]) / s, dy = (m.clientY - from[1]) / s, style = box.current!.style;
      if (kind === "width") {
        next = { w: Math.round(Math.max(150, Math.min(PAGE_W - cell.x, cell.w + dx))) };
        style.width = `${next.w}px`;
      } else {
        // Over the whole notebook: it belongs to the page its header is on.
        const down = Math.max(0, Math.min(pageIds.length * PITCH - 60, top + cell.y + dy)), index = Math.floor(down / PITCH);
        next = { page_id: pageIds[index], x: Math.round(Math.max(0, Math.min(PAGE_W - 60, cell.x + dx))), y: Math.round(Math.min(PITCH - 60, down - index * PITCH)) };
        style.left = `${next.x}px`;
        style.top = `${index * PITCH + next.y!}px`;
      }
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      if (Object.keys(next).length) save(next);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };

  return (
    <section ref={box} className="cell" style={{ left: cell.x, top: top + cell.y, width: cell.w }} aria-label="Celda de Python">
      <header onPointerDown={drag("move")}>
        <strong>Python</strong>
        <span className="muted" role="status">{status}</span>
        {!readOnly && (status
          ? <button type="button" onClick={() => stopCell(cell.id)}>Detener</button>
          : <button type="button" className="run" onClick={() => void run()}>▶ Ejecutar</button>)}
        {!readOnly && (
          <button type="button" aria-label="Borrar la celda" onClick={() => {
            void confirm({ title: "¿Borrar esta celda de código?", action: "Borrar", danger: true }).then((sure) => {
              if (!sure) return;
              stopCell(cell.id);
              void db.cells.delete(cell.id).then(() => markPending(cell.notebook_id));
            });
          }}>✕</button>
        )}
      </header>
      <textarea
        ref={area}
        value={code}
        readOnly={readOnly}
        aria-label="Código"
        placeholder={"import numpy as np\nimport matplotlib.pyplot as plt"}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        onChange={(e) => {
          setCode(e.target.value);
          clearTimeout(timer.current);
          timer.current = window.setTimeout(keep, 800);
        }}
        onBlur={keep}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.shiftKey || e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            if (!status) void run();
          } else if (e.key === "Tab" && !e.shiftKey) {
            e.preventDefault();
            const a = e.currentTarget;
            a.setRangeText("    ", a.selectionStart, a.selectionEnd, "end");
            setCode(a.value);
          }
        }}
      />
      {cell.output && (
        <div className={`output${cell.output.ok ? "" : " bad"}`}>
          {cell.output.text && <pre>{cell.output.text}</pre>}
          {cell.output.images.map((src, i) => <img key={i} src={src} alt="Gráfica que dibujó la celda" draggable={false} />)}
          {cell.output.ok && !cell.output.text && !cell.output.images.length && <p className="muted">Listo, sin nada que mostrar.</p>}
        </div>
      )}
      {!readOnly && <span className="widen" aria-hidden="true" onPointerDown={drag("width")} />}
    </section>
  );
}

export async function addCell(notebookId: string, at: { pageId: string; x: number; y: number }): Promise<void> {
  const w = 300;
  await db.cells.add({
    id: crypto.randomUUID(), notebook_id: notebookId, page_id: at.pageId, w,
    x: Math.round(Math.max(12, Math.min(PAGE_W - w - 12, at.x - w / 2))), y: Math.round(Math.max(12, Math.min(600, at.y - 60))),
    code: "", output: null, updated_at: Date.now(),
  });
  markPending(notebookId);
}

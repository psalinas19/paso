import { confirm } from "../ui/confirm";
import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useId, useRef } from "react";
import { db, isPhoto, loadPages, loadStrokes, type Page, type Photo } from "../db";
import { deletePage, movePage } from "../library/actions";
import { inkPath } from "../strokes/outline";
import { drawPhoto, layered } from "./photos";
import { loadPicture } from "./pictures";
import { BACKGROUND_COLOR, backgroundLines, PAGE_H, PAGE_W } from "./view";

const THUMB_W = 132; // CSS px

/** One page drawn small, from its strokes. Drawn only once it scrolls into view. */
export function Thumbnail({ page, width = THUMB_W }: { page: Page; width?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    let cancelled = false;
    const draw = async () => {
      const [strokes, picture] = await Promise.all([loadStrokes(page.id), page.asset_id ? loadPicture(page.asset_id) : null]);
      const photos = (await db.cells.where("page_id").equals(page.id).toArray()).filter(isPhoto);
      const bitmaps = await Promise.all(photos.map((p) => loadPicture(p.picture.asset_id)));
      if (cancelled) return;
      const dpr = window.devicePixelRatio || 1;
      const scale = (width / PAGE_W) * dpr;
      canvas.width = Math.round(PAGE_W * scale);
      canvas.height = Math.round(PAGE_H * scale);
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.beginPath();
      for (const [x1, y1, x2, y2] of backgroundLines(page.background)) {
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
      }
      ctx.strokeStyle = BACKGROUND_COLOR;
      ctx.lineWidth = 0.5;
      ctx.stroke();
      ctx.imageSmoothingQuality = "high"; // a page shrunk ten times over
      if (picture) ctx.drawImage(picture, 0, 0, PAGE_W, PAGE_H);
      const put = (photo: Photo) => {
        const bitmap = bitmaps[photos.indexOf(photo)];
        ctx.globalAlpha = 1;
        if (bitmap) drawPhoto(ctx, photo, bitmap);
      };
      const { under, over } = layered(photos, strokes, (s) => s.created_at);
      under.forEach(put);
      for (const item of over) {
        if ("photo" in item) {
          put(item.photo);
          continue;
        }
        const { stroke } = item;
        ctx.globalAlpha = stroke.tool === "highlighter" ? 0.35 : 1;
        ctx.fillStyle = stroke.color;
        // Thin handwriting vanishes at this size: draw it a little heavier than it is.
        ctx.fill(inkPath({ ...stroke, size: Math.max(stroke.size, 3) }));
      }
      ctx.globalAlpha = 1;
      canvas.dataset.drawn = "";
    };
    // A long notebook has dozens of pages: read and draw only the ones looked at.
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      void draw();
    });
    observer.observe(canvas);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [page.id, page.background, page.asset_id, width]);
  return <canvas ref={ref} className="thumbnail" style={{ width, height: (width * PAGE_H) / PAGE_W }} />;
}

/** Side panel with every page of the notebook small: tap one to go there. */
export function PagesPanel({ notebookId, current, readOnly, onGo, onError, onClose }: {
  notebookId: string;
  current: number;
  /** An archived notebook: its pages are looked at, not arranged. */
  readOnly: boolean;
  onGo: (index: number) => void;
  onError: (message: string) => void;
  onClose: () => void;
}) {
  const pages = useLiveQuery(() => loadPages(notebookId), [notebookId]) ?? [];
  const prefix = useId();
  const guard = (action: Promise<unknown>) => void action.catch(() => onError("No se pudo cambiar la página."));
  const here = useRef<HTMLLIElement>(null);
  // Open on the page you are on, not at the top of a long notebook.
  useEffect(() => {
    // In braces on purpose: newer browsers return a promise from scrollIntoView,
    // and an effect that returns anything but a clean-up function crashes on unmount.
    here.current?.scrollIntoView({ block: "center" });
  }, [pages.length > 0]);
  return (
    <aside className="pages" aria-label="Páginas">
      <header>
        <h2>Páginas</h2>
        <button type="button" className="close" onClick={onClose} aria-label="Cerrar páginas">✕</button>
      </header>
      <ol>
        {pages.map((page, index) => (
          <li key={page.id} ref={index === current ? here : undefined}>
            <button type="button" aria-current={index === current ? "page" : undefined} onClick={() => onGo(index)}>
              <Thumbnail page={page} />
              <span>{index + 1}</span>
            </button>
            {!readOnly && (
              <>
                <button type="button" className="more" aria-label={`Opciones de la página ${index + 1}`} popoverTarget={`${prefix}${page.id}`}>⋯</button>
                <div id={`${prefix}${page.id}`} popover="auto" className="menu sheet">
                  <p>Página {index + 1}</p>
                  <button type="button" disabled={index === 0} popoverTarget={`${prefix}${page.id}`} popoverTargetAction="hide" onClick={() => guard(movePage(page.id, -1))}>Mover antes</button>
                  <button type="button" disabled={index === pages.length - 1} popoverTarget={`${prefix}${page.id}`} popoverTargetAction="hide" onClick={() => guard(movePage(page.id, 1))}>Mover después</button>
                  <button
                    type="button"
                    className="danger"
                    popoverTarget={`${prefix}${page.id}`}
                    popoverTargetAction="hide"
                    onClick={async () => (await confirm({ title: `¿Borrar la página ${index + 1}?`, text: "Se borra con todo lo escrito y no se puede deshacer.", action: "Borrar", danger: true })) && guard(deletePage(page.id))}
                  >
                    Borrar página…
                  </button>
                </div>
              </>
            )}
          </li>
        ))}
      </ol>
    </aside>
  );
}

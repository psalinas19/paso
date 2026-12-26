import { useEffect, useRef, useState, type PointerEvent } from "react";
import { db, type Photo } from "../db";
import type { Box } from "../strokes/geometry";

type Crop = Photo["picture"]["crop"];
/** Least that can be left, as a share of the picture. */
const LEAST = 0.04;
/** Which sides each grip moves: left, top, right, bottom. */
const GRIPS: { name: string; sides: [number, number, number, number] }[] = [
  { name: "nw", sides: [1, 1, 0, 0] }, { name: "n", sides: [0, 1, 0, 0] }, { name: "ne", sides: [0, 1, 1, 0] }, { name: "e", sides: [0, 0, 1, 0] },
  { name: "se", sides: [0, 0, 1, 1] }, { name: "s", sides: [0, 0, 0, 1] }, { name: "sw", sides: [1, 0, 0, 1] }, { name: "w", sides: [1, 0, 0, 0] },
];
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Choose which part of a photo is shown. The rest is kept: opening this again brings it back. */
export function CropDialog({ photo, onDone, onClose }: { photo: Photo; onDone(crop: Crop): void; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null), frame = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState("");
  const [x, y, w, h] = photo.picture.crop;
  const [box, setBox] = useState<Box>([x, y, x + w, y + h]);
  useEffect(() => dialog.current?.showModal(), []);
  useEffect(() => {
    let url = "", gone = false;
    void db.assets.get(photo.picture.asset_id).then((asset) => {
      if (asset && !gone) setSrc((url = URL.createObjectURL(new Blob([asset.data], { type: asset.type }))));
    });
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [photo.picture.asset_id]);

  const drag = (sides: [number, number, number, number]) => (e: PointerEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const grip = e.currentTarget, size = frame.current!.getBoundingClientRect(), from = [e.clientX, e.clientY], was = box;
    grip.setPointerCapture(e.pointerId);
    const move = (m: globalThis.PointerEvent) => {
      if (m.pointerId !== e.pointerId) return;
      let dx = (m.clientX - from[0]) / size.width, dy = (m.clientY - from[1]) / size.height;
      if (sides.every(Boolean)) {
        // The whole frame: it slides without changing size.
        dx = clamp(dx, -was[0], 1 - was[2]);
        dy = clamp(dy, -was[1], 1 - was[3]);
        return setBox([was[0] + dx, was[1] + dy, was[2] + dx, was[3] + dy]);
      }
      setBox([
        sides[0] ? clamp(was[0] + dx, 0, was[2] - LEAST) : was[0], sides[1] ? clamp(was[1] + dy, 0, was[3] - LEAST) : was[1],
        sides[2] ? clamp(was[2] + dx, was[0] + LEAST, 1) : was[2], sides[3] ? clamp(was[3] + dy, was[1] + LEAST, 1) : was[3],
      ]);
    };
    const end = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", end);
      grip.removeEventListener("pointercancel", end);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
  };
  const percent = (v: number) => `${v * 100}%`;

  return (
    <dialog ref={dialog} className="sheet-dialog crop" onClose={onClose} aria-labelledby="crop-title">
      <h2 id="crop-title">Recortar foto</h2>
      <div ref={frame} className="crop-frame">
        {src && <img src={src} alt="La foto completa" draggable={false} />}
        {src && (
          <div className="crop-box" onPointerDown={drag([1, 1, 1, 1])} style={{ left: percent(box[0]), top: percent(box[1]), width: percent(box[2] - box[0]), height: percent(box[3] - box[1]) }}>
            {GRIPS.map((g) => <span key={g.name} className={`crop-grip ${g.name}`} onPointerDown={drag(g.sides)} />)}
          </div>
        )}
      </div>
      <p className="muted">Arrastra las esquinas o los lados. Lo que quede fuera no se pierde: puedes volver a recortar cuando quieras.</p>
      <div className="row">
        <button type="button" onClick={() => setBox([0, 0, 1, 1])}>Foto completa</button>
        <button type="button" onClick={() => dialog.current?.close()}>Cancelar</button>
        <button type="button" className="primary" onClick={() => {
          onDone([box[0], box[1], box[2] - box[0], box[3] - box[1]]);
          dialog.current?.close();
        }}>Recortar</button>
      </div>
    </dialog>
  );
}

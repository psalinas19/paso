import { useImperativeHandle, useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import { Price } from "../account/Price";
import { Icon } from "../icons";
import type { Box } from "../strokes/geometry";
import { barPlace } from "./barPlace";

export interface SelectionBarHandle {
  /** Where the selection is on screen now; null while it is being dragged. */
  place(box: Box | null, photo: boolean): void;
}

/**
 * What can be done with what is selected, beside it: the hand is already there,
 * and the toolbar stays still. It is moved by hand, not by React: it follows
 * the page while the page moves.
 */
export function SelectionBar({ ref, photo, room, onReview, onPlot, onCrop, onTurn, onStack, onDuplicate, onDelete, onDone }: {
  ref: Ref<SelectionBarHandle>;
  /** The selection is one photo. */
  photo: boolean;
  /** The part of the surface that nothing covers. */
  room(): { width: number; height: number };
  onReview(): void;
  onPlot(): void;
  onCrop(): void;
  onTurn(): void;
  onStack(direction: 1 | -1): void;
  onDuplicate(): void;
  onDelete(): void;
  onDone(): void;
}) {
  const bar = useRef<HTMLDivElement>(null), at = useRef<{ box: Box | null; photo: boolean }>({ box: null, photo: false });
  const put = () => {
    const el = bar.current;
    if (!el) return;
    const { box, photo } = at.current, pane = el.offsetParent, tools = pane?.querySelector(".toolbar");
    const top = pane && tools ? tools.getBoundingClientRect().bottom - pane.getBoundingClientRect().top + 8 : 64;
    const place = box && barPlace(box, { width: el.offsetWidth, height: el.offsetHeight }, { top, ...room() }, photo);
    el.toggleAttribute("data-away", !place);
    if (place) el.style.translate = `${place.x}px ${place.y}px`;
  };
  useImperativeHandle(ref, () => ({
    place: (box, photo) => {
      at.current = { box, photo };
      put();
    },
  }));
  useLayoutEffect(put);
  const icon = (label: string, drawing: ReactNode, run: () => void, danger = false) => (
    <button type="button" className={danger ? "icon danger" : "icon"} aria-label={label} title={label} onClick={run}><Icon>{drawing}</Icon></button>
  );
  return (
    <div ref={bar} className={photo ? "selection-bar photo-bar" : "selection-bar"} role="toolbar" aria-label={photo ? "Foto seleccionada" : "Selección"}>
      <button type="button" className="primary review-button" onClick={onReview}>Revisar<Price of="check" short /></button>
      <button type="button" className="plot-button" onClick={onPlot}>Graficar<Price of="plot" short /></button>
      <span className="sep" />
      {photo && (
        <>
          <button type="button" onClick={onCrop}>Recortar</button>
          <button type="button" onClick={onTurn}>Girar 90°</button>
          <button type="button" onClick={() => onStack(1)}>Al frente</button>
          <button type="button" onClick={() => onStack(-1)}>Al fondo</button>
        </>
      )}
      {icon("Duplicar la selección", <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2" /></>, onDuplicate)}
      {icon("Borrar la selección", <path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6" />, onDelete, true)}
      {photo && <button type="button" onClick={onDone}>Listo</button>}
    </div>
  );
}

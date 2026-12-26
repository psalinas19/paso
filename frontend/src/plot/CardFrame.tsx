import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Latex } from "../review/ReviewPanel";

/** The card a graph lives in: dragged by its header, pinned or closed. */
export function CardFrame({ latex, pinned, onPin, onClose, children }: { latex: string; pinned: boolean; onPin(): void; onClose(): void; children: ReactNode }) {
  const [place, setPlace] = useState({ right: 16, top: 76 });
  const grip = useRef<{ x: number; y: number; right: number; top: number } | null>(null);
  const start = (e: PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    grip.current = { x: e.clientX, y: e.clientY, ...place };
  };
  const move = (e: PointerEvent) => {
    const g = grip.current;
    if (g) setPlace({ right: Math.max(0, g.right - (e.clientX - g.x)), top: Math.max(0, g.top + (e.clientY - g.y)) });
  };
  return (
    <aside className="plot-card" style={place} aria-label="Gráfica">
      <header onPointerDown={start} onPointerMove={move} onPointerUp={() => (grip.current = null)}>
        <h3>Gráfica</h3>
        <button type="button" className="quiet" aria-pressed={pinned} onPointerDown={(e) => e.stopPropagation()} onClick={onPin}>{pinned ? "Fijada" : "Fijar"}</button>
        <button type="button" className="quiet" aria-label="Cerrar gráfica" onPointerDown={(e) => e.stopPropagation()} onClick={onClose}>✕</button>
      </header>
      <Latex source={latex} />
      {children}
      <p className="muted">Calculada a partir de la ecuación como se leyó. Si no es la tuya, la lectura falló: bórrala y grafica de nuevo.</p>
    </aside>
  );
}

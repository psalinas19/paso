import { useEffect, useRef, type ReactNode } from "react";

/** How much of the page a panel takes, at the right or at the bottom. */
export interface Cover {
  right: number;
  bottom: number;
}

/** A panel beside the page, or under it where there is no width for both. It says how much it takes, so that the page makes room. */
export function SidePanel({ title, name, close, onCover, onClose, children }: {
  title: string;
  /** What it is, for whoever cannot see it. */
  name: string;
  close: string;
  onCover(cover: Cover): void;
  onClose(): void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null), tell = useRef(onCover);
  tell.current = onCover;
  useEffect(() => {
    const el = panel.current!, pane = el.offsetParent as HTMLElement | null;
    if (!pane) return;
    const measure = () => {
      if (!el.isConnected || el.closest(".leaving")) return;
      tell.current(el.offsetWidth > pane.clientWidth * 0.9 ? { right: 0, bottom: el.offsetHeight } : { right: el.offsetWidth, bottom: 0 });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);
  return (
    <aside ref={panel} className="review" aria-label={name}>
      <header>
        <h2>{title}</h2>
        <button type="button" className="close" onClick={onClose} aria-label={close}>✕</button>
      </header>
      <div className="content">{children}</div>
    </aside>
  );
}

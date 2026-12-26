import type { ReactNode } from "react";
import { Icon } from "../icons";

/** The head of every screen reached from the library: the way back, and where one is. */
export function Head({ title, onBack, children }: { title: string; onBack(): void; children?: ReactNode }) {
  return (
    <header className="head">
      <button type="button" className="quiet back" onClick={onBack}><Icon><path d="M14.5 5l-7 7 7 7" /></Icon>Biblioteca</button>
      <h1>{title}</h1>
      {children}
    </header>
  );
}

/** A screen with nothing in it yet: what it will hold, and how to get there. */
export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="nothing">
      <Icon>{icon}</Icon>
      <h2>{title}</h2>
      {children && <p>{children}</p>}
    </div>
  );
}

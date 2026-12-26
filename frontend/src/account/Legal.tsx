import { useEffect, useId, useRef, useState, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { part } from "../ui/part";
import privacy from "./legal/privacidad.md?raw";
import terms from "./legal/terminos.md?raw";

const Markdown = part(() => import("../review/markdown").then((m) => m.Markdown));

/** The version of the texts this app shows: what they agree to is what they had in front of them. */
export const TEXTS_VERSION = /^Versión: (\S+)$/m.exec(privacy)?.[1] ?? "";

const TEXTS = { privacy: { name: "Aviso de privacidad", source: privacy }, terms: { name: "Términos de uso", source: terms } };
type Text = keyof typeof TEXTS;

function Reader({ text, onClose }: { text: Text; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => dialog.current?.showModal(), []);
  const closed = (e: SyntheticEvent) => {
    e.stopPropagation(); // React hands this to the window behind too, which would close with it
    onClose();
  };
  return (
    <dialog ref={dialog} className="legal" aria-labelledby={title} onClose={closed} onClick={(e) => e.target === dialog.current && dialog.current?.close()}>
      <div>
        <header>
          <h2 id={title}>{TEXTS[text].name}</h2>
          <button type="button" className="close" aria-label={`Cerrar ${TEXTS[text].name}`} onClick={() => dialog.current?.close()}>✕</button>
        </header>
        {/* The title is already in the header. */}
        <Markdown source={TEXTS[text].source.replace(/^# .*\n/, "")} />
      </div>
    </dialog>
  );
}

/** Both texts, one tap away. */
export function LegalLinks() {
  const [open, setOpen] = useState<Text | null>(null);
  return (
    <span className="legal-links">
      {(Object.keys(TEXTS) as Text[]).map((text) => (
        <button key={text} type="button" className="link" onClick={() => setOpen(text)}>{TEXTS[text].name}</button>
      ))}
      {/* Outside of whatever it was opened from: a paragraph, a form, another window. */}
      {open && createPortal(<Reader text={open} onClose={() => setOpen(null)} />, document.body)}
    </span>
  );
}

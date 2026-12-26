// "Are you sure?", in a window of the app. The browser's own names the address
// and speaks another language than the rest of the screen.
import { useEffect, useId, useRef, useState } from "react";
import { Leaving } from "./Leaving";

export interface Question {
  title: string;
  /** What it means to say yes. Paragraphs are separated by a blank line. */
  text?: string;
  /** What the button does, said as a verb: never "Aceptar". */
  action: string;
  danger?: boolean;
}

type Asked = Question & { answer(yes: boolean): void };
let show: ((asked: Asked) => void) | null = null;

export function confirm(question: Question): Promise<boolean> {
  return new Promise((answer) => {
    if (show) show({ ...question, answer });
    else answer(window.confirm([question.title, question.text].filter(Boolean).join("\n\n")));
  });
}

function Ask({ asked, onDone }: { asked: Asked; onDone(): void }) {
  const dialog = useRef<HTMLDialogElement>(null), yes = useRef(false), title = useId();
  useEffect(() => dialog.current?.showModal(), []);
  const close = (answer: boolean) => {
    yes.current = answer;
    dialog.current?.close();
  };
  return (
    <dialog
      ref={dialog}
      role="alertdialog"
      className="sheet-dialog confirm"
      aria-labelledby={title}
      onClose={(e) => {
        e.stopPropagation();
        asked.answer(yes.current);
        onDone();
      }}
    >
      <h2 id={title}>{asked.title}</h2>
      {asked.text?.split("\n\n").map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
      <div className="answers">
        <button type="button" autoFocus onClick={() => close(false)}>Cancelar</button>
        <button type="button" className={asked.danger ? "primary danger" : "primary"} onClick={() => close(true)}>{asked.action}</button>
      </div>
    </dialog>
  );
}

/** Where the questions are shown. Once, at the top of the app. */
export function Confirm() {
  const [asked, setAsked] = useState<Asked | null>(null);
  useEffect(() => {
    show = setAsked;
    return () => {
      show = null;
    };
  }, []);
  return <Leaving>{asked && <Ask key={asked.title + asked.text} asked={asked} onDone={() => setAsked(null)} />}</Leaving>;
}

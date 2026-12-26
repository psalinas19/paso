import { Thumbnail } from "../canvas/PagesPanel";
import type { Notebook, Page, Semester, Subject } from "../db";
import { Icon } from "../icons";
import { SubjectOptions } from "./Dialogs";
import { colorOf, SUBJECT_COLORS } from "./names";

/** Width of a notebook cover, in CSS px: big enough to recognise the first page and to hit with a finger. */
const COVER_W = 136;

export interface CoverActions {
  onOpen(notebook: Notebook): void;
  onRename(notebook: Notebook): void;
  onFile(notebook: Notebook, subjectId: string): void;
  onMove(notebook: Notebook, direction: -1 | 1): void;
  onExam(notebook: Notebook): void;
  onDelete(notebook: Notebook): void;
}

/** The notebooks of a subject as covers: tap one to open it. */
export function Shelf({ subject, notebooks, pagesOf, subjects, semesters, readOnly, actions }: {
  subject: Subject;
  notebooks: Notebook[];
  pagesOf: Map<string, Page[]>;
  /** Where a notebook can be moved to. */
  subjects: Subject[];
  semesters: Semester[];
  /** An archived semester: its notebooks are opened, not arranged. */
  readOnly?: boolean;
  actions: CoverActions;
}) {
  return (
    <ul className="shelf" style={{ "--spine": SUBJECT_COLORS[colorOf(subject)].value } as React.CSSProperties}>
      {notebooks.map((notebook, i) => {
        const pages = pagesOf.get(notebook.id) ?? [], menu = `notebook-${notebook.id}`;
        const item = (label: string, run: () => void, extra: { disabled?: boolean; className?: string } = {}) => (
          <button type="button" popoverTarget={menu} popoverTargetAction="hide" onClick={run} {...extra}>{label}</button>
        );
        return (
          <li key={notebook.id}>
            <button type="button" className="cover" aria-label={`Abrir el cuaderno ${notebook.title}`} onClick={() => actions.onOpen(notebook)}>
              <span className="book">
                {pages[0] && !notebook.evicted ? <Thumbnail page={pages[0]} width={COVER_W} /> : (
                  // Its pages are on the server: say so, rather than show an empty page.
                  <span className="blank">{notebook.evicted && <Icon><path d="M7 18a4 4 0 01-.6-7.95A5.5 5.5 0 0117 9a4.5 4.5 0 01.5 9z" /></Icon>}</span>
                )}
              </span>
              <strong>{notebook.title}</strong>
              <small>{notebook.evicted ? "En el servidor" : pages.length === 1 ? "1 página" : `${pages.length} páginas`}</small>
            </button>
            {!readOnly && (
              <>
                <button type="button" className="more" aria-label={`Opciones del cuaderno ${notebook.title}`} popoverTarget={menu}>⋯</button>
                <div id={menu} popover="auto" className="menu sheet">
                  <p>{notebook.title}</p>
                  {item("Cambiar nombre…", () => actions.onRename(notebook))}
                  {item("Examen de estos apuntes…", () => actions.onExam(notebook), { disabled: !!notebook.evicted })}
                  {subjects.length > 1 && (
                    <label>
                      Materia
                      <select value={subject.id} onChange={(e) => actions.onFile(notebook, e.target.value)}><SubjectOptions subjects={subjects} semesters={semesters} /></select>
                    </label>
                  )}
                  {notebooks.length > 1 && item("Mover antes", () => actions.onMove(notebook, -1), { disabled: i === 0 })}
                  {notebooks.length > 1 && item("Mover después", () => actions.onMove(notebook, 1), { disabled: i === notebooks.length - 1 })}
                  {item("Borrar cuaderno…", () => actions.onDelete(notebook), { className: "danger" })}
                </div>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

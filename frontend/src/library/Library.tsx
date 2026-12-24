import { useLiveQuery } from "dexie-react-hooks";
import { useState, type FormEvent } from "react";
import { Thumbnail } from "../canvas/PagesPanel";
import { archiveSemester, freeSemester, recoverable, recoverNotebook, unarchiveSemester } from "../backup/archive";
import { BackupLine } from "../backup/BackupLine";
import { db, type Notebook, type Page } from "../db";
import { deleteNotebookCopy, loadConfig, type NotebookCard } from "../review/api";
import { importFiles } from "../import/document";
import { PracticeDialog } from "../practice/PracticeDialog";
import { startExam } from "../practice/rounds";
import { ImportError } from "../export/notebook";
import {
  createNotebook, createSemester, createSubject, deleteNotebook, deleteSemester, deleteSubject,
  moveNotebook, rename, setTemplate, TEMPLATES,
} from "./actions";

/** Width of a notebook cover, in CSS px: big enough to recognise the first page and to hit with a finger. */
const COVER_W = 132;

interface Props {
  onOpen(notebookId: string, pageId?: string): void;
  /** Open the error bank. */
  onErrors(): void;
  /** Open the search over reviews. */
  onSearch(): void;
  /** Open the map of what the notes cover. */
  onMap(): void;
  onError(message: string): void;
}

/** One text field and a button; clears itself after a successful add. */
function AddForm({ label, placeholder, onAdd, children }: {
  label: string;
  placeholder: string;
  onAdd(name: string, form: HTMLFormElement): Promise<unknown>;
  children?: React.ReactNode;
}) {
  const [name, setName] = useState("");
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (name.trim()) void onAdd(name.trim(), form).then(() => setName(""));
  };
  return (
    <form className="add" onSubmit={submit}>
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        // Names, not prose: keep iOS autocorrect and its suggestion bubbles out of the way.
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
      />
      {children}
      <button type="submit" disabled={!name.trim()}>{label}</button>
    </form>
  );
}

export function Library({ onOpen, onErrors, onSearch, onMap, onError }: Props) {
  // Live queries: the screen follows the database, no manual refresh after each action.
  const data = useLiveQuery(async () => ({
    semesters: (await db.semesters.toArray()).sort((a, b) => b.name.localeCompare(a.name)),
    subjects: (await db.subjects.toArray()).sort((a, b) => a.name.localeCompare(b.name)),
    notebooks: (await db.notebooks.toArray()).sort((a, b) => a.position - b.position),
    pages: (await db.pages.toArray()).sort((a, b) => a.position - b.position),
    // Mistakes still pending in the error bank, as last fetched.
    pending: await db.errors.filter((e) => !e.resolved).count(),
  }));
  // What a long job is doing right now ("Archivando: 2 de 5"), and what the server holds that this iPad does not.
  const [working, setWorking] = useState("");
  const [examOf, setExamOf] = useState<Notebook | null>(null);
  const [lost, setLost] = useState<NotebookCard[] | null>(null);
  if (!data) return null;

  /** Run something that talks to the server, saying what it is doing and why it failed. */
  const job = async (label: string, run: (progress: (done: number, total: number) => void) => Promise<unknown>) => {
    setWorking(`${label}…`);
    try {
      await run((done, total) => setWorking(`${label}: ${done} de ${total}`));
    } catch (error) {
      onError(error instanceof ImportError || error instanceof Error ? error.message : "No se pudo completar.");
    }
    setWorking("");
  };
  const open = (notebook: Notebook) => {
    // While a semester is being archived its notebooks are on their way out: writing now would only stop it.
    if (!working) onOpen(notebook.id);
  };
  const archive = (id: string, name: string) => {
    const sure = window.confirm(
      `¿Archivar el semestre ${name}?\n\nSus cuadernos se suben al servidor y salen de este iPad para liberar espacio. Siguen en la biblioteca: se abren con conexión, solo para leer. Nada se borra del iPad hasta que el servidor confirme que los tiene.`,
    );
    if (sure) void job("Archivando", (progress) => archiveSemester(loadConfig(), id, progress));
  };
  const free = (id: string) =>
    void job("Liberando espacio", async () => {
      const { kept } = await freeSemester(loadConfig(), id);
      if (kept) onError(`${kept === 1 ? "Un cuaderno se quedó" : `${kept} cuadernos se quedaron`} en el iPad: el servidor no tiene una copia igual.`);
    });
  const active = data.semesters.filter((s) => !s.archived), archived = data.semesters.filter((s) => s.archived);

  const guard = (action: Promise<unknown>) => action.catch(() => onError("No se pudo guardar el cambio."));
  // shortcut: native prompt/confirm dialogs; replace with in-app dialogs if they feel out of place on the iPad.
  const askRename = (kind: "semester" | "subject" | "notebook", id: string, current: string) => {
    const name = window.prompt("Nuevo nombre", current)?.trim();
    if (name && name !== current) void guard(rename(kind, id, name));
  };
  /** Notes from elsewhere (PDF, pictures) or a `.paso.json` backup, as new notebooks of this subject. */
  const importInto = (subjectId: string, input: HTMLInputElement) => {
    const files = [...(input.files ?? [])];
    input.value = ""; // so picking the same file again fires the event
    if (!files.length) return;
    void job("Importando", (progress) =>
      importFiles(files, subjectId, progress).catch((error) => {
        throw error instanceof ImportError ? error : new Error("No se pudo importar. Si el archivo es muy grande, divídelo en partes.");
      }));
  };
  const askNew = (subjectId: string) => {
    const name = window.prompt("Nombre del cuaderno nuevo")?.trim();
    if (name) void guard(createNotebook(subjectId, name));
  };
  // Pages of each notebook, in order: the first is its cover.
  const pagesOf = new Map<string, Page[]>();
  for (const page of data.pages) pagesOf.set(page.notebook_id, [...(pagesOf.get(page.notebook_id) ?? []), page]);
  const askDelete = (what: string, action: () => Promise<unknown>) => {
    if (window.confirm(`¿Borrar ${what}? Se borran de este iPad todas sus notas, revisiones y gráficas, y no se puede deshacer.${loadConfig().url ? " Si el servidor tenía copia, ahí se queda." : ""}`)) void guard(action());
  };

  return (
    <main className="library">
      <header className="top">
        <h1>Write</h1>
        <button type="button" className="quiet" onClick={onMap}>Mapa</button>
        <button type="button" className="quiet" onClick={onSearch}>Buscar</button>
        <button type="button" onClick={onErrors}>{data.pending ? `Mis errores (${data.pending})` : "Mis errores"}</button>
      </header>
      <BackupLine onError={onError} />
      {working && <div className="banner" role="status">{working}</div>}
      {examOf && (
        <PracticeDialog
          key={examOf.id}
          subjectName={examOf.title}
          onStart={async (count, exam, requestId) => {
            const started = await startExam(loadConfig(), examOf.id, count, exam, requestId);
            onOpen(started.notebookId, started.pageId);
          }}
          onClose={() => setExamOf(null)}
        />
      )}
      {active.map((semester) => (
        <section key={semester.id}>
          <header>
            <h2>Semestre {semester.name}</h2>
            <button type="button" className="quiet" onClick={() => askRename("semester", semester.id, semester.name)}>Renombrar</button>
            <button type="button" className="quiet" disabled={!!working} onClick={() => archive(semester.id, semester.name)}>Archivar</button>
            <button type="button" className="quiet danger" onClick={() => askDelete(`el semestre ${semester.name}`, () => deleteSemester(semester.id))}>Borrar</button>
          </header>
          <div className="subjects">
            {data.subjects.filter((s) => s.semester_id === semester.id).map((subject) => {
              const notebooks = data.notebooks.filter((n) => n.subject_id === subject.id);
              return (
                <article key={subject.id} className="subject">
                  <header>
                    <h3>{subject.name}</h3>
                    <button type="button" className="quiet more" aria-label={`Opciones de la materia ${subject.name}`} popoverTarget={`subject-${subject.id}`}>⋯</button>
                    <div id={`subject-${subject.id}`} popover="auto" className="menu sheet">
                      <p>{subject.name}</p>
                      <button type="button" popoverTarget={`subject-${subject.id}`} popoverTargetAction="hide" onClick={() => askRename("subject", subject.id, subject.name)}>Cambiar nombre</button>
                      <label>
                        Se revisa como
                        <select value={subject.template} onChange={(e) => void guard(setTemplate(subject.id, e.target.value))}>
                          {TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                        </select>
                      </label>
                      <button type="button" className="danger" popoverTarget={`subject-${subject.id}`} popoverTargetAction="hide" onClick={() => askDelete(`la materia ${subject.name}`, () => deleteSubject(subject.id))}>Borrar materia</button>
                    </div>
                  </header>
                  {/* Each notebook is a cover you tap to open, showing its first page. */}
                  <ul className="shelf">
                    {notebooks.map((notebook, i) => {
                      const pages = pagesOf.get(notebook.id) ?? [];
                      const menu = `notebook-${notebook.id}`;
                      return (
                        <li key={notebook.id}>
                          <button type="button" className="cover" aria-label={`Abrir el cuaderno ${notebook.title}`} onClick={() => open(notebook)}>
                            {pages[0] ? <Thumbnail page={pages[0]} width={COVER_W} /> : <span className="blank" />}
                            <strong>{notebook.title}</strong>
                            <small>{notebook.evicted ? "En el servidor" : pages.length === 1 ? "1 página" : `${pages.length} páginas`}</small>
                          </button>
                          <button type="button" className="quiet more" aria-label={`Opciones del cuaderno ${notebook.title}`} popoverTarget={menu}>⋯</button>
                          <div id={menu} popover="auto" className="menu sheet">
                            <p>{notebook.title}</p>
                            <button type="button" popoverTarget={menu} popoverTargetAction="hide" onClick={() => open(notebook)}>Abrir</button>
                            <button type="button" popoverTarget={menu} popoverTargetAction="hide" disabled={!!notebook.evicted} onClick={() => setExamOf(notebook)}>Examen de estos apuntes…</button>
                            <button type="button" popoverTarget={menu} popoverTargetAction="hide" onClick={() => askRename("notebook", notebook.id, notebook.title)}>Cambiar nombre</button>
                            <button type="button" popoverTarget={menu} popoverTargetAction="hide" disabled={i === 0} onClick={() => void guard(moveNotebook(notebook.id, -1))}>Mover antes</button>
                            <button type="button" popoverTarget={menu} popoverTargetAction="hide" disabled={i === notebooks.length - 1} onClick={() => void guard(moveNotebook(notebook.id, 1))}>Mover después</button>
                            <button type="button" className="danger" popoverTarget={menu} popoverTargetAction="hide" onClick={() => askDelete(`el cuaderno ${notebook.title}`, () => deleteNotebook(notebook.id))}>Borrar cuaderno</button>
                          </div>
                        </li>
                      );
                    })}
                    <li>
                      <button type="button" className="cover new" onClick={() => askNew(subject.id)}>
                        <span className="blank">+</span>
                        <strong>Nuevo cuaderno</strong>
                      </button>
                    </li>
                  </ul>
                  <label className="import">
                    Importar apuntes (PDF, fotos) o un respaldo (.json)…
                    <input type="file" multiple disabled={!!working} accept="application/pdf,.pdf,image/*,.json,application/json" onChange={(e) => importInto(subject.id, e.currentTarget)} />
                  </label>
                  <details className="how">
                    <summary>¿Cómo traigo mis notas de otra app?</summary>
                    <p>
                      Expórtalas a PDF y elige ese PDF aquí: en GoodNotes y Notability con Compartir → PDF; en OneNote con Imprimir o Compartir → PDF; en
                      Samsung Notes con Guardar como archivo → PDF. Llegan como hojas para escribir encima; la tinta vieja ya no se puede editar trazo por trazo.
                    </p>
                  </details>
                </article>
              );
            })}
            <article className="subject new">
              <h3>Nueva materia</h3>
              <AddForm
                label="Agregar materia"
                placeholder="Nombre de la materia"
                onAdd={(name, form) => guard(createSubject(semester.id, name, new FormData(form).get("template") as string))}
              >
                <select name="template" aria-label="Plantilla de la materia" defaultValue="generic">
                  {TEMPLATES.map((t) => <option key={t.id} value={t.id}>Plantilla: {t.name}</option>)}
                </select>
              </AddForm>
            </article>
          </div>
        </section>
      ))}
      <section>
        <h2>Nuevo semestre</h2>
        <AddForm label="Agregar semestre" placeholder="Por ejemplo 2027-1" onAdd={(name) => guard(createSemester(name))} />
      </section>
      {archived.length > 0 && (
        <section className="archived">
          <h2>Semestres archivados</h2>
          <p className="muted">Sus cuadernos están en el servidor. Se abren con conexión y solo para leer.</p>
          <div className="subjects">
            {archived.map((semester) => {
              const subjects = data.subjects.filter((s) => s.semester_id === semester.id);
              const notebooks = data.notebooks.filter((n) => subjects.some((s) => s.id === n.subject_id));
              return (
                <article key={semester.id} className="subject">
                  <header>
                    <h3>Semestre {semester.name}</h3>
                    {notebooks.some((n) => !n.evicted) && (
                      <button type="button" className="quiet" disabled={!!working} onClick={() => free(semester.id)}>Liberar espacio</button>
                    )}
                    <button type="button" className="quiet" disabled={!!working} onClick={() => void job("Desarchivando", (progress) => unarchiveSemester(loadConfig(), semester.id, progress))}>
                      Desarchivar
                    </button>
                  </header>
                  <ul>
                    {notebooks.map((notebook) => (
                      <li key={notebook.id}>
                        <button type="button" className="open" disabled={!!working} onClick={() => open(notebook)}>
                          {subjects.find((s) => s.id === notebook.subject_id)?.name} · {notebook.title}
                        </button>
                        <small className="muted">{notebook.evicted ? "En el servidor" : "Descargado"}</small>
                      </li>
                    ))}
                  </ul>
                </article>
              );
            })}
          </div>
        </section>
      )}
      <section className="recover">
        <h2>Recuperar del servidor</h2>
        <p className="muted">Aquí aparecen los cuadernos que el servidor guarda y este equipo no tiene: los que borraste aquí, o los que Safari perdió.</p>
        <button type="button" disabled={!!working} onClick={() => void job("Buscando en el servidor", async () => setLost(await recoverable(loadConfig())))}>
          Buscar en el servidor
        </button>
        {lost && !lost.length && <p className="muted">El servidor no tiene ningún cuaderno que falte aquí.</p>}
        {lost && lost.length > 0 && (
          <ul className="lost">
            {lost.map((card) => (
              <li key={card.id}>
                <span>
                  <strong>{card.title}</strong> · {card.subject_name || "sin materia"} · {card.semester_name || "sin semestre"} ·{" "}
                  {card.pages === 1 ? "1 página" : `${card.pages} páginas`}
                </span>
                <button
                  type="button"
                  disabled={!!working}
                  onClick={() =>
                    void job("Recuperando", async () => {
                      const { reviews } = await recoverNotebook(loadConfig(), card);
                      if (reviews === null) onError("El cuaderno volvió, pero no pude traer sus revisiones. Siguen en el servidor: las encuentras con Buscar.");
                      setLost((now) => now?.filter((c) => c.id !== card.id) ?? null);
                    })
                  }
                >
                  Recuperar
                </button>
                <button
                  type="button"
                  className="quiet danger"
                  disabled={!!working}
                  onClick={() => {
                    if (!window.confirm(`¿Borrar del servidor la copia de «${card.title}»? Este iPad no la tiene: se pierde para siempre.`)) return;
                    void job("Borrando la copia", async () => {
                      await deleteNotebookCopy(loadConfig(), card.id);
                      setLost((now) => now?.filter((c) => c.id !== card.id) ?? null);
                    });
                  }}
                >
                  Borrar
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

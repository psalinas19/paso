import { Leaving } from "../ui/Leaving";
import { confirm } from "../ui/confirm";
import { useLiveQuery } from "dexie-react-hooks";
import { useState, type ReactNode } from "react";
import { own } from "../account/space";
import { archiveSemester, freeSemester, unarchiveSemester } from "../backup/archive";
import { BackupLine } from "../backup/BackupLine";
import { db, type Notebook, type Page, type Semester, type Subject } from "../db";
import { ImportError } from "../export/notebook";
import { GearIcon, Icon, PlusIcon } from "../icons";
import { importFiles } from "../import/document";
import { PracticeDialog } from "../practice/PracticeDialog";
import { startExam } from "../practice/rounds";
import { loadConfig } from "../review/api";
import { deleteNotebook, deleteSemester, deleteSubject, fileNotebook, moveNotebook, rename, setColor, setTemplate, TEMPLATES } from "./actions";
import { ImportDialog, NewNotebook, NewSubject, RenameDialog } from "./Dialogs";
import { colorOf, SUBJECT_COLORS } from "./names";
import { Shelf, type CoverActions } from "./Shelf";

interface Props {
  onOpen(notebookId: string, pageId?: string): void;
  /** Open the error bank. */
  onErrors(): void;
  /** Open the search over reviews. */
  onSearch(): void;
  /** Open the map of what the notes cover. */
  onMap(): void;
  onSettings(): void;
  onError(message: string): void;
}

/** What the right side shows: every notebook, a subject, or an archived semester. The id tells which. */
const ALL = "all", PLACE = own("shelf");

type Asking = { kind: "notebook" | "subject" | "import" } | { kind: "rename"; what: "semester" | "subject" | "notebook"; id: string; name: string };

const RENAME = { semester: "Cambiar el nombre del semestre", subject: "Cambiar el nombre de la materia", notebook: "Cambiar el nombre del cuaderno" };

export function Library({ onOpen, onErrors, onSearch, onMap, onSettings, onError }: Props) {
  // Live queries: the screen follows the database, no manual refresh after each action.
  const data = useLiveQuery(async () => ({
    semesters: (await db.semesters.toArray()).sort((a, b) => b.name.localeCompare(a.name)),
    subjects: (await db.subjects.toArray()).sort((a, b) => a.name.localeCompare(b.name)),
    notebooks: (await db.notebooks.toArray()).sort((a, b) => a.position - b.position),
    pages: (await db.pages.toArray()).sort((a, b) => a.position - b.position),
    // Mistakes still pending in the error bank, as last fetched.
    pending: await db.errors.filter((e) => !e.resolved).count(),
  }));
  const [place, setPlace] = useState(() => localStorage.getItem(PLACE) ?? ALL);
  // What a long job is doing right now ("Archivando: 2 de 5").
  const [working, setWorking] = useState("");
  const [examOf, setExamOf] = useState<Notebook | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  if (!data) return null;

  const go = (to: string) => {
    localStorage.setItem(PLACE, to);
    setPlace(to);
  };
  /** Run something that takes a while, saying what it is doing and why it failed. */
  const job = async (label: string, run: (progress: (done: number, total: number) => void) => Promise<unknown>) => {
    setWorking(`${label}…`);
    try {
      await run((done, total) => setWorking(`${label}: ${done} de ${total}`));
    } catch (error) {
      onError(error instanceof Error ? error.message : "No se pudo completar.");
    }
    setWorking("");
  };
  const guard = (action: Promise<unknown>) => action.catch(() => onError("No se pudo guardar el cambio."));
  const askDelete = async (what: string, action: () => Promise<unknown>) => {
    const text = `Se borran de este equipo todas sus notas, revisiones y gráficas, y no se puede deshacer.${loadConfig().url ? " Si el servidor tenía copia, ahí se queda." : ""}`;
    if (await confirm({ title: `¿Borrar ${what}?`, text, action: "Borrar", danger: true })) void guard(action());
  };
  const archive = async ({ id, name }: Semester) => {
    const sure = await confirm({
      title: `¿Archivar el semestre ${name}?`,
      action: "Archivar",
      text: `Sus cuadernos se suben al servidor y salen de este equipo para liberar espacio. Siguen en la biblioteca, en Archivados: se abren con conexión, solo para leer. Nada se borra de aquí hasta que el servidor confirme que los tiene.`,
    });
    if (sure) void job("Archivando", (progress) => archiveSemester(loadConfig(), id, progress));
  };
  const free = (id: string) =>
    void job("Liberando espacio", async () => {
      const { kept } = await freeSemester(loadConfig(), id);
      if (kept) onError(`${kept === 1 ? "Un cuaderno se quedó" : `${kept} cuadernos se quedaron`} en este equipo: el servidor no tiene una copia igual.`);
    });
  const importInto = (files: File[], subjectId: string) => {
    go(subjectId);
    void job("Importando", (progress) =>
      importFiles(files, subjectId, progress).catch((error) => {
        throw error instanceof ImportError ? error : new Error("No se pudo importar. Si el archivo es muy grande, divídelo en partes.");
      }));
  };

  const active = data.semesters.filter((s) => !s.archived), archived = data.semesters.filter((s) => s.archived);
  const subjectsOf = (semester: Semester) => data.subjects.filter((s) => s.semester_id === semester.id);
  const notebooksOf = (subject: Subject) => data.notebooks.filter((n) => n.subject_id === subject.id);
  const current = active.flatMap(subjectsOf);
  const subject = current.find((s) => s.id === place), old = archived.find((s) => s.id === place);
  // Where something new goes unless told otherwise: what is in view, or the first subject.
  const home = subject?.id ?? current[0]?.id;
  const pagesOf = new Map<string, Page[]>();
  for (const page of data.pages) pagesOf.set(page.notebook_id, [...(pagesOf.get(page.notebook_id) ?? []), page]);

  const covers: CoverActions = {
    // While a semester is being archived its notebooks are on their way out: writing now would only stop it.
    onOpen: (notebook) => !working && onOpen(notebook.id),
    onRename: (n) => setAsking({ kind: "rename", what: "notebook", id: n.id, name: n.title }),
    onFile: (n, to) => void guard(fileNotebook(n.id, to)),
    onMove: (n, direction) => void guard(moveNotebook(n.id, direction)),
    onExam: setExamOf,
    onDelete: (n) => askDelete(`el cuaderno ${n.title}`, () => deleteNotebook(n.id)),
  };
  const shelf = (of: Subject, readOnly = false) => (
    <Shelf subject={of} notebooks={notebooksOf(of)} pagesOf={pagesOf} subjects={current} semesters={active} readOnly={readOnly} actions={covers} />
  );
  /** The subjects of a view, each under its name. Those with nothing in them stay in the list at the side. */
  const shelves = (of: Subject[], readOnly = false) =>
    of.filter((s) => notebooksOf(s).length).map((s) => (
      <section key={s.id}>
        <h3>
          <i style={{ background: SUBJECT_COLORS[colorOf(s)].value }} />
          {readOnly ? s.name : <button type="button" onClick={() => go(s.id)}>{s.name} <span aria-hidden="true">›</span></button>}
        </h3>
        {shelf(s, readOnly)}
      </section>
    ));
  const entry = (id: string, name: ReactNode, count: number, color?: string) => (
    <button key={id} type="button" className="place" aria-current={(subject ?? old)?.id === id || (id === ALL && !subject && !old) ? "page" : undefined} onClick={() => go(id)}>
      {color ? <i style={{ background: color }} /> : <Icon><path d="M4 5h6v14H4zM10 5h4v14h-4zM14.5 6l3.8-1 3.2 13.4-3.8 1z" /></Icon>}
      <span>{name}</span>
      <small>{count}</small>
    </button>
  );

  return (
    <main className="home">
      <aside>
        <header>
          <h1>Write</h1>
          <button type="button" className="round" aria-label="Configuración" title="Configuración" onClick={onSettings}><GearIcon /></button>
        </header>
        <button type="button" className="place" onClick={onSearch}><Icon><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></Icon><span>Buscar</span></button>
        <button type="button" className="place" onClick={onErrors}>
          <Icon><path d="M12 4L3 20h18zM12 10v4.5M12 17.4v.1" /></Icon><span>Mis errores</span>{data.pending > 0 && <small>{data.pending}</small>}
        </button>
        <button type="button" className="place" onClick={onMap}>
          <Icon><circle cx="6" cy="7" r="2.5" /><circle cx="18" cy="6" r="2.5" /><circle cx="13" cy="18" r="2.5" /><path d="M8.5 7l7-.8M7 9.4l5 6.4M17 8.4l-3 7.2" /></Icon><span>Mapa de temas</span>
        </button>
        <nav aria-label="Materias">
          {entry(ALL, "Todos los cuadernos", current.reduce((n, s) => n + notebooksOf(s).length, 0))}
          {active.map((semester) => {
            const menu = `semester-${semester.id}`;
            return (
              <div key={semester.id}>
                <h2>
                  <span>Semestre {semester.name}</span>
                  <button type="button" className="more" aria-label={`Opciones del semestre ${semester.name}`} popoverTarget={menu}>⋯</button>
                </h2>
                <div id={menu} popover="auto" className="menu sheet">
                  <p>Semestre {semester.name}</p>
                  <button type="button" popoverTarget={menu} popoverTargetAction="hide" onClick={() => setAsking({ kind: "rename", what: "semester", id: semester.id, name: semester.name })}>Cambiar nombre…</button>
                  <button type="button" popoverTarget={menu} popoverTargetAction="hide" disabled={!!working} onClick={() => archive(semester)}>Archivar semestre…</button>
                  <button type="button" className="danger" popoverTarget={menu} popoverTargetAction="hide" onClick={() => askDelete(`el semestre ${semester.name}`, () => deleteSemester(semester.id))}>Borrar semestre…</button>
                </div>
                {subjectsOf(semester).map((s) => entry(s.id, s.name, notebooksOf(s).length, SUBJECT_COLORS[colorOf(s)].value))}
              </div>
            );
          })}
          {archived.length > 0 && (
            <details open={!!old}>
              <summary>Archivados</summary>
              {archived.map((s) => entry(s.id, `Semestre ${s.name}`, subjectsOf(s).reduce((n, of) => n + notebooksOf(of).length, 0)))}
            </details>
          )}
        </nav>
        <BackupLine onError={onError} />
      </aside>

      <div className="desk">
        <header>
          <h2>{subject?.name ?? (old ? `Semestre ${old.name}` : "Todos los cuadernos")}</h2>
          {subject && (
            <>
              <button type="button" className="more" aria-label={`Opciones de la materia ${subject.name}`} popoverTarget="subject-menu">⋯</button>
              <div id="subject-menu" popover="auto" className="menu sheet">
                <p>{subject.name}</p>
                <button type="button" popoverTarget="subject-menu" popoverTargetAction="hide" onClick={() => setAsking({ kind: "rename", what: "subject", id: subject.id, name: subject.name })}>Cambiar nombre…</button>
                <div className="colors" role="group" aria-label="Color">
                  {SUBJECT_COLORS.map((c, i) => (
                    <button key={c.value} type="button" aria-label={c.name} aria-pressed={colorOf(subject) === i} style={{ background: c.value }} onClick={() => void guard(setColor(subject.id, i))} />
                  ))}
                </div>
                <label>
                  Se revisa como
                  <select value={subject.template} onChange={(e) => void guard(setTemplate(subject.id, e.target.value))}>
                    {TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </label>
                <button type="button" className="danger" popoverTarget="subject-menu" popoverTargetAction="hide" onClick={() => askDelete(`la materia ${subject.name}`, () => deleteSubject(subject.id))}>Borrar materia…</button>
              </div>
            </>
          )}
          <span className="gap" />
          {old ? (
            <>
              {subjectsOf(old).flatMap(notebooksOf).some((n) => !n.evicted) && <button type="button" className="soft" disabled={!!working} onClick={() => free(old.id)}>Liberar espacio</button>}
              <button type="button" className="soft" disabled={!!working} onClick={() => void job("Desarchivando", (progress) => unarchiveSemester(loadConfig(), old.id, progress))}>Desarchivar</button>
            </>
          ) : (
            <>
              <button type="button" className="new" popoverTarget="new-menu"><PlusIcon />Nuevo</button>
              <div id="new-menu" popover="auto" className="menu corner">
                <button type="button" popoverTarget="new-menu" popoverTargetAction="hide" disabled={!home} onClick={() => setAsking({ kind: "notebook" })}>Cuaderno</button>
                <button type="button" popoverTarget="new-menu" popoverTargetAction="hide" onClick={() => setAsking({ kind: "subject" })}>Materia</button>
                <button type="button" popoverTarget="new-menu" popoverTargetAction="hide" disabled={!home || !!working} onClick={() => setAsking({ kind: "import" })}>Importar PDF o fotos</button>
              </div>
            </>
          )}
        </header>
        <Leaving>{working && <div className="banner" role="status">{working}</div>}</Leaving>
        {old && <p className="muted">Sus cuadernos están en el servidor. Se abren con conexión y solo para leer.</p>}
        {subject ? shelf(subject) : shelves(old ? subjectsOf(old) : current, !!old)}
        {!old && !(subject ? notebooksOf(subject) : current.flatMap(notebooksOf)).length && (
          <div className="empty">
            <p>{home ? "Aquí todavía no hay cuadernos." : "Empieza por tu primera materia: dentro van sus cuadernos."}</p>
            <button type="button" className="new" onClick={() => setAsking({ kind: home ? "notebook" : "subject" })}>{home ? "Crear un cuaderno" : "Crear una materia"}</button>
          </div>
        )}
      </div>

      <Leaving>{asking?.kind === "notebook" && home && <NewNotebook subjects={current} semesters={active} start={home} onMade={(id) => onOpen(id)} onClose={() => setAsking(null)} />}</Leaving>
      <Leaving>{asking?.kind === "subject" && <NewSubject semesters={active} start={subject?.semester_id} onMade={go} onClose={() => setAsking(null)} />}</Leaving>
      <Leaving>{asking?.kind === "import" && home && <ImportDialog subjects={current} semesters={active} start={home} onFiles={importInto} onClose={() => setAsking(null)} />}</Leaving>
      <Leaving>{asking?.kind === "rename" && (
        <RenameDialog key={asking.id} title={RENAME[asking.what]} name={asking.name} onRename={(name) => rename(asking.what, asking.id, name)} onClose={() => setAsking(null)} />
      )}</Leaving>
      <Leaving>{examOf && (
        <PracticeDialog
          key={examOf.id}
          subjectName={examOf.title}
          onStart={async (count, exam, requestId) => {
            const started = await startExam(loadConfig(), examOf.id, count, exam, requestId);
            onOpen(started.notebookId, started.pageId);
          }}
          onClose={() => setExamOf(null)}
        />
      )}</Leaving>
    </main>
  );
}

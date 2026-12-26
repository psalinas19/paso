// The small questions of the library: a name, and where things go.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Semester, Subject } from "../db";
import { createNotebook, createSemester, createSubject, TEMPLATES } from "./actions";
import { guessTemplate, termOf } from "./names";

const NEW = "new";

function Dialog({ title, action, busy, children, onSubmit, onClose }: {
  title: string;
  action: string;
  busy?: boolean;
  children: ReactNode;
  onSubmit(): Promise<unknown>;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => dialog.current?.showModal(), []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit().then(() => dialog.current?.close(), () => setFailed(true));
  };
  return (
    <dialog ref={dialog} className="sheet-dialog" onClose={onClose} aria-label={title}>
      <form onSubmit={submit}>
        <h2>{title}</h2>
        {children}
        {failed && <p className="bad" role="alert">No se pudo guardar. Revisa el espacio libre del equipo.</p>}
        <div className="answers">
          <button type="button" className="quiet" onClick={() => dialog.current?.close()}>Cancelar</button>
          <button type="submit" className="primary" disabled={busy}>{action}</button>
        </div>
      </form>
    </dialog>
  );
}

function NameField({ label, value, placeholder, onChange }: { label: string; value: string; placeholder?: string; onChange(name: string): void }) {
  return (
    <label>
      {label}
      <input
        autoFocus
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        // Names, not prose: keep iOS autocorrect and its suggestion bubbles out of the way.
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
      />
    </label>
  );
}

export function RenameDialog({ title, name, onRename, onClose }: { title: string; name: string; onRename(name: string): Promise<unknown>; onClose(): void }) {
  const [text, setText] = useState(name);
  const next = text.trim();
  return (
    <Dialog title={title} action="Guardar" busy={!next} onClose={onClose} onSubmit={async () => next !== name && onRename(next)}>
      <NameField label="Nombre" value={text} onChange={setText} />
    </Dialog>
  );
}

/** Where a notebook goes: the subjects in use, by semester when there is more than one. */
export function SubjectOptions({ subjects, semesters }: { subjects: Subject[]; semesters: Semester[] }) {
  if (semesters.length < 2) return subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>);
  return semesters.map((semester) => (
    <optgroup key={semester.id} label={`Semestre ${semester.name}`}>
      {subjects.filter((s) => s.semester_id === semester.id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
    </optgroup>
  ));
}

export function NewNotebook({ subjects, semesters, start, onMade, onClose }: {
  subjects: Subject[];
  semesters: Semester[];
  /** The subject in view. */
  start: string;
  onMade(id: string): void;
  onClose(): void;
}) {
  const [name, setName] = useState("");
  const [subject, setSubject] = useState(start);
  const blank = `Notas del ${new Date().toLocaleDateString("es-MX", { day: "numeric", month: "long" })}`;
  return (
    <Dialog title="Nuevo cuaderno" action="Crear" onClose={onClose} onSubmit={async () => onMade(await createNotebook(subject, name.trim() || blank))}>
      <NameField label="Nombre" value={name} placeholder={blank} onChange={setName} />
      <label>
        Materia
        <select value={subject} onChange={(e) => setSubject(e.target.value)}><SubjectOptions subjects={subjects} semesters={semesters} /></select>
      </label>
    </Dialog>
  );
}

export function NewSubject({ semesters, start, onMade, onClose }: {
  semesters: Semester[];
  /** The semester in view. */
  start?: string;
  onMade(id: string): void;
  onClose(): void;
}) {
  const [name, setName] = useState("");
  const [semester, setSemester] = useState(start ?? semesters[0]?.id ?? NEW);
  const [term, setTerm] = useState(semesters.length ? "" : termOf(new Date()));
  // Follows the name until it is chosen by hand.
  const [template, setTemplate] = useState<string | null>(null);
  const ready = !!name.trim() && (semester !== NEW || !!term.trim());
  const make = async () => {
    const id = semester === NEW ? await createSemester(term.trim()) : semester;
    onMade(await createSubject(id, name.trim(), template ?? guessTemplate(name)));
  };
  return (
    <Dialog title="Nueva materia" action="Crear" busy={!ready} onClose={onClose} onSubmit={make}>
      <NameField label="Nombre" value={name} placeholder="Por ejemplo, Circuitos I" onChange={setName} />
      <label>
        Semestre
        <select value={semester} onChange={(e) => setSemester(e.target.value)}>
          {semesters.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          <option value={NEW}>Nuevo semestre…</option>
        </select>
      </label>
      {semester === NEW && (
        <label>
          Nombre del semestre
          <input value={term} placeholder="Por ejemplo, 2027-1" onChange={(e) => setTerm(e.target.value)} autoComplete="off" autoCorrect="off" />
        </label>
      )}
      <label>
        Se revisa como
        <select value={template ?? guessTemplate(name)} onChange={(e) => setTemplate(e.target.value)}>
          {TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
    </Dialog>
  );
}

export function ImportDialog({ subjects, semesters, start, onFiles, onClose }: {
  subjects: Subject[];
  semesters: Semester[];
  start: string;
  onFiles(files: File[], subjectId: string): void;
  onClose(): void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [subject, setSubject] = useState(start);
  return (
    <Dialog title="Importar apuntes" action="Importar" busy={!files.length} onClose={onClose} onSubmit={async () => onFiles(files, subject)}>
      <label className="pick">
        <span>{files.length ? (files.length === 1 ? files[0].name : `${files.length} archivos elegidos`) : "Elegir archivos…"}</span>
        <input type="file" multiple accept="application/pdf,.pdf,image/*,.json,application/json" onChange={(e) => setFiles([...(e.currentTarget.files ?? [])])} />
      </label>
      <label>
        Materia
        <select value={subject} onChange={(e) => setSubject(e.target.value)}><SubjectOptions subjects={subjects} semesters={semesters} /></select>
      </label>
      <p className="muted">
        Sirven PDF, fotos y respaldos de Write (.json). Para traer notas de GoodNotes, Notability, OneNote o Samsung Notes, expórtalas
        allá a PDF: llegan como hojas para escribir encima, sin poder editar la tinta vieja.
      </p>
    </Dialog>
  );
}

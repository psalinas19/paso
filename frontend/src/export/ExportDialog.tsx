import { useEffect, useRef, useState } from "react";
import { backupFile, collectNotebook, safeName, shareFiles, toPdf, type ExportedPage, type NotebookExport } from "./notebook";
import { pagePng, pageSvgFile } from "./scene";

const worthy = (p: ExportedPage) => p.strokes.length > 0 || !!p.cells?.length || !!p.page.asset_id;

/** Choose which pages leave as PDF, PNG or SVG, or take the whole notebook as a JSON backup. */
export function ExportDialog({ notebookId, onClose, onError }: {
  notebookId: string;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<NotebookExport | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
    collectNotebook(notebookId).then(
      (d) => {
        setData(d);
        // Start with every page that has something written on it.
        setChosen(new Set(d.pages.filter(worthy).map((p) => p.page.id)));
      },
      () => {
        onError("No se pudo leer el cuaderno para exportarlo.");
        onClose();
      },
    );
  }, [notebookId, onClose, onError]);

  const toggle = (id: string) =>
    setChosen((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const run = async (make: (d: NotebookExport) => Promise<[Blob, string][]>) => {
    if (!data) return;
    setBusy(true);
    try {
      await shareFiles(await make(data));
    } catch {
      onError("No se pudo exportar.");
    }
    onClose();
  };
  const pdf = () =>
    run(async (d) => {
      const pages = d.pages.filter((p) => chosen.has(p.page.id));
      const title = safeName(d.notebook.title);
      // One page: say which one. Several: the notebook's name.
      const which = pages.length === 1 ? ` - página ${d.pages.indexOf(pages[0]) + 1}` : "";
      return [[await toPdf(pages), `${title}${which}.pdf`]];
    });
  /** One file per page: pictures have no pages. */
  const each = (extension: string, draw: (p: ExportedPage) => Promise<Blob>) => () =>
    run(async (d) => {
      const files: [Blob, string][] = [];
      for (const [i, p] of d.pages.entries()) {
        if (chosen.has(p.page.id)) files.push([await draw(p), `${safeName(d.notebook.title)} - página ${i + 1}.${extension}`]);
      }
      return files;
    });
  const png = each("png", pagePng);
  const svg = each("svg", pageSvgFile);
  const json = () =>
    run(async (d) => [[new Blob([JSON.stringify(await backupFile(notebookId))], { type: "application/json" }), `${safeName(d.notebook.title)}.paso.json`]]);

  return (
    <dialog ref={dialog} className="export" onClose={onClose} aria-labelledby="export-title">
      <h2 id="export-title">Exportar</h2>
      {!data ? (
        <p>Leyendo el cuaderno…</p>
      ) : (
        <>
          <div className="row choose">
            <span className="muted">{chosen.size} de {data.pages.length} {data.pages.length === 1 ? "página" : "páginas"}</span>
            <button type="button" className="quiet" onClick={() => setChosen(new Set(data.pages.map((p) => p.page.id)))}>Todas</button>
            <button type="button" className="quiet" onClick={() => setChosen(new Set())}>Ninguna</button>
          </div>
          <ul>
            {data.pages.map((p, i) => (
              <li key={p.page.id}>
                <label>
                  <input type="checkbox" checked={chosen.has(p.page.id)} onChange={() => toggle(p.page.id)} />
                  Página {i + 1}
                  {!worthy(p) && <span className="muted"> (vacía)</span>}
                </label>
              </li>
            ))}
          </ul>
          <button type="button" className="primary" disabled={busy || !chosen.size} onClick={() => void pdf()}>
            {busy ? "Preparando…" : `Exportar ${chosen.size} ${chosen.size === 1 ? "página" : "páginas"} a PDF`}
          </button>
          <div className="row halves">
            <button type="button" disabled={busy || !chosen.size} onClick={() => void png()}>Imagen PNG</button>
            <button type="button" disabled={busy || !chosen.size} onClick={() => void svg()}>Vectores SVG</button>
          </div>
          <p className="muted">PNG y SVG salen en un archivo por página. Para LaTeX, abre una revisión y toca «Exportar a LaTeX».</p>
          <button type="button" disabled={busy} onClick={() => void json()}>Respaldo del cuaderno completo (JSON)</button>
        </>
      )}
      <button type="button" className="quiet" onClick={onClose}>Cancelar</button>
    </dialog>
  );
}

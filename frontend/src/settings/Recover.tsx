import { confirm } from "../ui/confirm";
import { useState } from "react";
import { recoverable, recoverNotebook } from "../backup/archive";
import { deleteNotebookCopy, loadConfig, type NotebookCard } from "../review/api";

/** Notebooks the server keeps and this device does not: deleted here, or lost by Safari. */
export function Recover({ onError }: { onError(message: string): void }) {
  const [working, setWorking] = useState("");
  const [lost, setLost] = useState<NotebookCard[] | null>(null);
  const job = async (label: string, run: () => Promise<unknown>) => {
    setWorking(label);
    await run().catch((e: Error) => onError(e.message));
    setWorking("");
  };
  const drop = (id: string) => setLost((now) => now?.filter((c) => c.id !== id) ?? null);
  return (
    <div className="recover">
      <div className="row">
        <div>
          <strong>Buscar en el servidor</strong>
          <small>Lista los cuadernos que el servidor guarda y este equipo no tiene: los que borraste aquí, o los que Safari perdió.</small>
        </div>
        <button type="button" disabled={!!working} onClick={() => void job("Buscando…", async () => setLost(await recoverable(loadConfig())))}>
          {working || "Buscar"}
        </button>
      </div>
      {lost && !lost.length && <p className="muted" role="status">No falta ninguno: todo lo del servidor está aquí.</p>}
      {lost && lost.length > 0 && (
        <ul>
          {lost.map((card) => (
            <li key={card.id} className="row">
              <div>
                <strong>{card.title}</strong>
                <small>{[card.subject_name || "Sin materia", card.semester_name || "sin semestre", card.pages === 1 ? "1 página" : `${card.pages} páginas`].join(" · ")}</small>
              </div>
              <button
                type="button"
                disabled={!!working}
                onClick={() =>
                  void job("Recuperando…", async () => {
                    const { reviews } = await recoverNotebook(loadConfig(), card);
                    if (reviews === null) onError("El cuaderno volvió, pero no pude traer sus revisiones. Siguen en el servidor: las encuentras con Buscar.");
                    drop(card.id);
                  })
                }
              >
                Recuperar
              </button>
              <button
                type="button"
                className="danger"
                disabled={!!working}
                onClick={async () => {
                  if (!(await confirm({ title: `¿Borrar del servidor la copia de «${card.title}»?`, text: "Este equipo no la tiene: se pierde para siempre.", action: "Borrar", danger: true }))) return;
                  void job("Borrando…", async () => {
                    await deleteNotebookCopy(loadConfig(), card.id);
                    drop(card.id);
                  });
                }}
              >
                Borrar
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

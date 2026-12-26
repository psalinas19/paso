import { useLiveQuery } from "dexie-react-hooks";
import { db } from "../db";
import { Icon, PlusIcon } from "../icons";
import type { Workspace } from "./workspace";

/** The notebooks that are open. Only there when it has something to offer: several of them, or a split screen. */
export function Tabs({ workspace, onOpen, onClose, onAdd, onSplit }: {
  workspace: Workspace;
  onOpen(notebookId: string): void;
  onClose(notebookId: string): void;
  onAdd(): void;
  /** Turn the second page on or off. */
  onSplit(): void;
}) {
  const ids = workspace.tabs.map((t) => t.notebookId);
  const titles = useLiveQuery(async () => new Map((await db.notebooks.bulkGet(ids)).flatMap((n) => (n ? [[n.id, n.title]] : []))), [ids.join()]);
  const here = workspace.panes[workspace.focus]?.notebookId;
  const two = workspace.panes.length === 2;
  return (
    <nav className="tabs" aria-label="Cuadernos abiertos">
      <ul>
        {workspace.tabs.map(({ notebookId }) => {
          const title = titles?.get(notebookId) ?? "…";
          const shown = workspace.panes.some((p) => p.notebookId === notebookId);
          return (
            <li key={notebookId} className={shown ? "shown" : undefined}>
              <button type="button" aria-current={notebookId === here ? "page" : undefined} onClick={() => onOpen(notebookId)}>{title}</button>
              <button type="button" className="close" aria-label={`Cerrar la pestaña ${title}`} onClick={() => onClose(notebookId)}>✕</button>
            </li>
          );
        })}
      </ul>
      <button type="button" aria-label="Abrir otro cuaderno" title="Abrir otro cuaderno" onClick={onAdd}><PlusIcon /></button>
      <button type="button" aria-pressed={two} onClick={onSplit}><Icon><rect x="4" y="5" width="16" height="14" rx="2" />{!two && <path d="M12 5v14" />}</Icon>{two ? "Una hoja" : "Dos hojas"}</button>
    </nav>
  );
}

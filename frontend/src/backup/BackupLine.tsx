import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useState } from "react";
import { ACCOUNTS_URL } from "../account/server";
import { session, SESSION_EVENT } from "../account/space";
import { loadConfig } from "../review/api";
import { describeNotebookBackup } from "./describe";
import { BACKUP_EVENT, pendingNotebooks, uploadPending } from "./sync";

const PATIENCE = 20_000;

/** Whether the notes exist anywhere but on this iPad, and a way to fix it now. */
export function BackupLine({ onError }: { onError(message: string): void }) {
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const changed = () => setTick((t) => t + 1);
    for (const event of [BACKUP_EVENT, SESSION_EVENT]) window.addEventListener(event, changed);
    return () => {
      for (const event of [BACKUP_EVENT, SESSION_EVENT]) window.removeEventListener(event, changed);
    };
  }, []);
  const pending = useLiveQuery(() => pendingNotebooks(), [tick]);
  // What was just written goes up by itself in seconds: only what stays behind deserves a warning.
  const behind = !!pending?.length;
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    const timer = behind ? setTimeout(() => setLate(true), PATIENCE) : undefined;
    return () => clearTimeout(timer);
  }, [behind]);
  if (!pending) return null;
  const config = loadConfig();
  const configured = !!config.url && !!config.token;
  if (configured && behind && !late && !busy && navigator.onLine) return <p className="backup-line" role="status">Guardando la copia en el servidor…</p>;
  const { tone, text } = describeNotebookBackup(configured ? "on" : session ? "closed" : ACCOUNTS_URL ? "account" : "off", pending.length);
  const now = () => {
    setBusy(true);
    // "Now" means now: nothing is left for the next round.
    void uploadPending(config, Date.now() + 60_000).then(({ error }) => {
      if (error) onError(`No se pudo respaldar: ${error}`);
      setBusy(false);
    });
  };
  return (
    <p className={`backup-line ${tone}`} role="status">
      {text}{" "}
      {configured && pending.length > 0 && (
        <button type="button" className="quiet" disabled={busy} onClick={now}>{busy ? "Respaldando…" : "Respaldar ahora"}</button>
      )}
    </p>
  );
}

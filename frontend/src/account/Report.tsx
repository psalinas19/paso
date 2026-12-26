import { useState, type FormEvent } from "react";
import { credits } from "./credits";

/**
 * "This review is wrong" (phase 6): the student is believed and gets the credits
 * back. The exercise is only used to improve Write if they say so, here.
 */
export function Report({ done, onReport }: { done: boolean; onReport(note: string, share: boolean): Promise<number> }) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [share, setShare] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [back, setBack] = useState<number | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    onReport(note, share).then(setBack, (failure: Error) => setError(failure.message)).finally(() => setBusy(false));
  };
  if (back !== null) {
    return <p className="ok" role="status">Gracias por avisar. {back ? `Te devolvimos ${credits(back)}.` : "Este mes ya se te devolvió lo máximo, así que esta vez no hay créditos de vuelta."}</p>;
  }
  if (done) return <p className="muted cost">Avisaste que esta revisión está mal.</p>;
  if (!asking) return <button type="button" className="link" onClick={() => setAsking(true)}>Esta revisión está mal</button>;
  return (
    <form className="report" onSubmit={submit}>
      <h3>¿Qué está mal?</h3>
      <textarea value={note} rows={2} maxLength={500} aria-label="Qué está mal (opcional)" placeholder="Opcional: marcó mal el paso 2…" disabled={busy} onChange={(e) => setNote(e.target.value)} />
      <label className="attach">
        <input type="checkbox" checked={share} disabled={busy} onChange={(e) => setShare(e.target.checked)} />
        Write puede usar este ejercicio (la foto de mi letra y lo que se leyó) para revisar mejor
      </label>
      <p className="muted">Te devolvemos lo que costó, con un máximo al mes. Si solo leyó mal un renglón, también puedes usar «Corregir lectura».</p>
      {error && <p className="bad" role="alert">{error}</p>}
      <div className="row">
        <button type="submit" className="primary" disabled={busy}>{busy ? "Enviando…" : "Avisar y recuperar créditos"}</button>
        <button type="button" disabled={busy} onClick={() => setAsking(false)}>Cancelar</button>
      </div>
    </form>
  );
}

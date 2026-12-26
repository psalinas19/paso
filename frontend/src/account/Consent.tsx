import { useEffect, useRef, useState, type FormEvent } from "react";
import { loadConfig } from "../review/api";
import { giveConsent } from "./api";
import { onConsentNeeded } from "./permission";
import { LegalLinks, TEXTS_VERSION } from "./Legal";

/** Asked once, before the first thing they send to the AI (phase 6d). Mounted for as long as the app is open. */
export function Consent() {
  const [answer, setAnswer] = useState<((yes: boolean) => void) | null>(null);
  useEffect(() => onConsentNeeded(() => new Promise((resolve) => setAnswer(() => resolve))), []);
  if (!answer) return null;
  return (
    <Question
      onAnswer={(yes) => {
        setAnswer(null);
        answer(yes);
      }}
    />
  );
}

function Question({ onAnswer }: { onAnswer(yes: boolean): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const agreed = useRef(false);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => dialog.current?.showModal(), []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    giveConsent(loadConfig(), TEXTS_VERSION).then(() => {
      agreed.current = true;
      dialog.current?.close();
    }, (failure: Error) => {
      setError(failure.message);
      setBusy(false);
    });
  };
  return (
    <dialog ref={dialog} className="sheet-dialog consent" aria-labelledby="consent-title" onClose={() => onAnswer(agreed.current)}>
      <form onSubmit={submit}>
        <h2 id="consent-title">Antes de tu primera revisión</h2>
        <ul>
          <li>La parte de la hoja que selecciones se manda a <b>Anthropic</b>, la empresa de la inteligencia artificial, en Estados Unidos.</li>
          <li>Solo se manda cuando tocas un botón. No va tu correo, y no se usa para entrenar sus modelos.</li>
          <li>La revisión puede equivocarse. No escribas en ella datos personales, tuyos ni de otros.</li>
        </ul>
        <LegalLinks />
        <label>
          <input type="checkbox" checked={sure} disabled={busy} onChange={(e) => setSure(e.target.checked)} />
          <span>Tengo 18 años o más, y acepto los términos de uso y el aviso de privacidad.</span>
        </label>
        {error && <p className="bad" role="alert">{error}</p>}
        <button type="submit" className="primary" disabled={!sure || busy}>{busy ? "Un momento…" : "Aceptar y continuar"}</button>
        <button type="button" className="quiet" disabled={busy} onClick={() => dialog.current?.close()}>Ahora no</button>
      </form>
    </dialog>
  );
}

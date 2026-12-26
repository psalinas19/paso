import { useEffect, useState, type FormEvent } from "react";
import { db } from "../db";
import { listNotebooks, loadConfig } from "../review/api";
import { askCode, deviceName, openSession } from "./api";
import { LegalLinks } from "./Legal";
import { ACCOUNTS_URL } from "./server";
import { enter, readSpaces, session, type Session } from "./space";
import { skipExample } from "../library/example";

/** Notebooks written here without an account that could be somebody's: with something in them, and of no personal server. */
export async function orphans(): Promise<number> {
  if (session || loadConfig().url || (await db.bases.count())) return 0;
  const pages = await db.pages.toArray();
  const inked = new Set([...(await db.strokes.toArray()), ...(await db.cells.toArray())].map((s) => s.page_id));
  const written = new Set(pages.filter((p) => p.asset_id || inked.has(p.id)).map((p) => p.notebook_id));
  return (await db.notebooks.toArray()).filter((n) => !n.example && written.has(n.id)).length;
}

/** Come in: the address, the code that arrives there, and that is all (phase 6). */
export function SignIn({ email: fixed, onSkip }: {
  /** Coming back to an account whose notes are open: it cannot be a different one. */
  email?: string;
  /** Write without an account. Absent where that is already happening. */
  onSkip?(): void;
}) {
  const [step, setStep] = useState<"email" | "code" | "whose">("email");
  const [email, setEmail] = useState(fixed ?? "");
  const [code, setCode] = useState("");
  const [found, setFound] = useState<{ session: Session; notebooks: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");

  // The server sends one a minute at most: asked for sooner, none would arrive and nobody would say so.
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (!wait) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const run = (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    work().catch((e: Error) => setError(e.message)).finally(() => setBusy(false));
  };
  const ask = () => run(async () => {
    setSent("");
    await askCode(email.trim());
    setCode("");
    setSent(step === "code" ? "Mandé otro código. Solo sirve el último." : "");
    setStep("code");
    setWait(55);
  });
  const open = () => run(async () => {
    const answer = await openSession(email.trim(), code, deviceName());
    const next: Session = { id: answer.id, email: answer.email, token: answer.token, url: ACCOUNTS_URL };
    if (session && answer.id !== session.id) throw new Error("Esa es otra cuenta. Cierra primero la sesión de esta.");
    if (!readSpaces().accounts[next.id]) {
      // Someone with notebooks on the server already knows Write: no example for them.
      if ((await listNotebooks({ url: next.url, token: next.token }).catch(() => [])).length) skipExample(next.id);
      const notebooks = await orphans();
      if (notebooks) {
        setFound({ session: next, notebooks });
        return setStep("whose");
      }
    }
    enter(next);
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!busy) step === "email" ? ask() : open();
  };

  if (step === "whose" && found) {
    return (
      <div className="sign-in">
        <h3>¿De quién son estas notas?</h3>
        <p>En este equipo hay {found.notebooks === 1 ? "un cuaderno escrito" : `${found.notebooks} cuadernos escritos`} sin cuenta.</p>
        <button type="button" className="primary" onClick={() => enter(found.session, true)}>Son mías: pasarlas a mi cuenta</button>
        <button type="button" onClick={() => enter(found.session)}>No son mías: dejarlas aparte</button>
        <p className="muted">Si las dejas aparte no se borran: aparecen cuando nadie tiene la sesión abierta.</p>
      </div>
    );
  }
  return (
    <form className="sign-in" onSubmit={submit}>
      {step === "email" ? (
        <>
          <label>
            Tu correo
            <input
              type="email" name="email" autoComplete="email" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} required
              placeholder="nombre@correo.com" value={email} readOnly={!!fixed} onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <button type="submit" className="primary" disabled={busy || !email.trim()}>{busy ? "Mandando el código…" : "Mandarme un código"}</button>
          <p className="muted">Sin contraseña: te llega un código por correo. Por ahora se entra solo con invitación y siendo mayor de 18 años.</p>
          <p className="muted">Al entrar, tus notas se guardan también en el servidor. <LegalLinks /></p>
        </>
      ) : (
        <>
          <p>Si <strong>{email.trim()}</strong> tiene invitación, en un minuto llega un código de 6 números. Revisa también el correo no deseado.</p>
          <label>
            Código
            <input
              className="code" name="code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9 ]*" maxLength={7} required autoFocus
              placeholder="000000" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            />
          </label>
          <button type="submit" className="primary" disabled={busy || code.length !== 6}>{busy ? "Entrando…" : "Entrar"}</button>
          <div className="row">
            <button type="button" className="link" disabled={busy || wait > 0} onClick={ask}>{wait ? `Mandar otro código (en ${wait} s)` : "Mandar otro código"}</button>
            {!fixed && <button type="button" className="link" disabled={busy} onClick={() => setStep("email")}>Cambiar el correo</button>}
          </div>
          {sent && <p className="ok" role="status">{sent}</p>}
        </>
      )}
      {error && <p className="bad" role="alert">{error}</p>}
      {onSkip && step === "email" && <button type="button" className="link" disabled={busy} onClick={onSkip}>Escribir sin cuenta</button>}
    </form>
  );
}

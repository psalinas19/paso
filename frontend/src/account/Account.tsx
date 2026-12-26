import { confirm } from "../ui/confirm";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { uploadPending, pendingNotebooks } from "../backup/sync";
import { db } from "../db";
import { loadConfig } from "../review/api";
import { closeDevice, closeSession, deleteAccount, getAccount, type Credits, type Device } from "./api";
import { credits, describeMovement, refreshCredits } from "./credits";
import { SignIn } from "./SignIn";
import { forgetSpace, leave, session } from "./space";

const when = (iso: string) => new Date(iso).toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" });
/** A date without an hour: read as local, or it would show the day before. */
const day = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("es-MX", { day: "numeric", month: "long" });
const SHOWN = 6;

/** Settings → Mi cuenta: what is left, where it went, where it is open, and the way out. */
export function Account({ row: Row, onError }: { row: (p: { title: string; note?: ReactNode; children?: ReactNode }) => ReactNode; onError(message: string): void }) {
  const [purse, setPurse] = useState<Credits | null>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState("");
  const [closed, setClosed] = useState(!session?.token);
  const failed = useCallback((e: Error) => {
    if (!session?.token) setClosed(true);
    else onError(e.message);
  }, [onError]);

  useEffect(() => {
    if (!session?.token) return;
    let alive = true;
    const config = loadConfig();
    refreshCredits(config).then((c) => alive && setPurse(c), (e: Error) => alive && failed(e));
    getAccount(config).then((a) => alive && setDevices(a.devices), (e: Error) => alive && failed(e));
    return () => {
      alive = false;
    };
  }, [failed]);

  if (!session) {
    return (
      <>
        <h3>Entrar</h3>
        <div className="card fields">
          <SignIn />
        </div>
        <p className="muted aside">Con una cuenta puedes revisar tus ejercicios con IA y tus notas se guardan también en el servidor. Para escribir no la necesitas.</p>
      </>
    );
  }

  const close = (device: Device) => {
    setBusy(device.id);
    closeDevice(loadConfig(), device.id)
      .then(() => setDevices((now) => now?.filter((d) => d.id !== device.id) ?? null), failed)
      .finally(() => setBusy(""));
  };
  const signOut = async () => {
    setBusy("out");
    const config = loadConfig();
    // What was just written goes up first; without a connection it waits here for the next time.
    if (config.token && navigator.onLine) await uploadPending(config, Date.now() + 60_000).catch(() => {});
    const left = (await pendingNotebooks()).length;
    const warning = left ? `\n\n${left === 1 ? "Un cuaderno todavía no tiene" : `${left} cuadernos todavía no tienen`} copia en el servidor. No se pierde: vuelve al entrar en este equipo.` : "";
    if (!(await confirm({ title: "¿Cerrar la sesión en este equipo?", text: `${session!.email}\n\nTus notas dejan de verse aquí y vuelven cuando entres.${warning}`, action: "Cerrar sesión" }))) return setBusy("");
    if (config.token) await closeSession(config).catch(() => {}); // unreachable: the device can be closed from another one
    leave();
  };

  return (
    <>
      {closed && (
        <>
          <h3>Tu sesión se cerró</h3>
          <div className="card fields">
            <p className="muted">Tus notas siguen en este equipo. Para revisar y guardar copias, entra otra vez.</p>
            <SignIn email={session.email} />
          </div>
        </>
      )}
      {session.token && <h3>{session.email}</h3>}
      {!closed && (
        <div className="card">
          <Row
            title={purse ? `Te quedan ${credits(purse.total)}` : "Consultando…"}
            note={purse && <>
              {purse.monthly_credits > 0 && `Cada mes recibes ${credits(purse.monthly_credits)}; los que no uses se acaban el ${day(purse.renews_on)}, cuando llegan los nuevos. `}
              {purse.total > purse.month && `${credits(purse.total - purse.month)} no se vencen. `}
              {purse.prices.check !== undefined && `Una revisión cuesta ${credits(purse.prices.check)}. `}
              Nada se cobra solo: cada botón que gasta dice cuánto.
            </>}
          />
        </div>
      )}
      {!closed && purse && purse.movements.length > 0 && (
        <>
          <h3>En qué se fueron</h3>
          <ul className="card movements">
            {purse.movements.slice(0, all ? undefined : SHOWN).map((m, i) => (
              <li key={i}>
                <span>{describeMovement(m)}<small>{when(m.created_at)}</small></span>
                <b className={m.amount > 0 ? "ok" : undefined}>{m.amount > 0 ? `+${m.amount}` : `−${-m.amount}`}</b>
              </li>
            ))}
            {!all && purse.movements.length > SHOWN && <li><button type="button" className="link" onClick={() => setAll(true)}>Ver todos</button></li>}
          </ul>
        </>
      )}
      {!closed && devices && (
        <>
          <h3>Dónde tienes abierta tu cuenta</h3>
          <div className="card">
            {devices.map((d) => (
              <Row key={d.id} title={d.current ? `${d.name} (este)` : d.name} note={`Última vez: ${when(d.last_seen_at)}`}>
                {!d.current && <button type="button" disabled={!!busy} onClick={() => close(d)}>{busy === d.id ? "Cerrando…" : "Cerrar sesión ahí"}</button>}
              </Row>
            ))}
          </div>
        </>
      )}
      <h3>Salir</h3>
      <div className="card">
        <Row title="Cerrar sesión" note="Tus notas dejan de verse en este equipo y vuelven al entrar. Así otra persona puede usarlo con su cuenta.">
          <button type="button" disabled={!!busy} onClick={() => void signOut()}>{busy === "out" ? "Cerrando…" : "Cerrar sesión"}</button>
        </Row>
        {!closed && <Delete row={Row} />}
      </div>
    </>
  );
}

function Delete({ row: Row }: { row: Parameters<typeof Account>[0]["row"] }) {
  const [asking, setAsking] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { id, email: mine } = session!;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    deleteAccount(loadConfig(), email).then(async () => {
      // Gone on the server: what is here goes with it.
      db.close();
      await db.delete().catch(() => {});
      forgetSpace(id);
      leave();
    }, (failure: Error) => {
      setError(failure.message);
      setBusy(false);
    });
  };
  return (
    <>
      <Row title="Borrar mi cuenta" note="Se borran tus cuadernos, revisiones y créditos, del servidor y de este equipo. Los respaldos del servidor los conservan un tiempo más, hasta que vencen. No se puede deshacer.">
        {!asking && <button type="button" className="danger" onClick={() => setAsking(true)}>Borrar mi cuenta…</button>}
      </Row>
      {asking && (
        <form className="fields" onSubmit={submit}>
          <p className="muted">Si quieres conservar algo, expórtalo antes desde el menú ⋯ del cuaderno.</p>
          <label>
            Para confirmar, escribe tu correo
            <input type="email" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder={mine} value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          {error && <p className="bad" role="alert">{error}</p>}
          <div className="row">
            <button type="submit" className="danger" disabled={busy || email.trim().toLowerCase() !== mine.toLowerCase()}>{busy ? "Borrando…" : "Borrar todo para siempre"}</button>
            <button type="button" disabled={busy} onClick={() => setAsking(false)}>Cancelar</button>
          </div>
        </form>
      )}
    </>
  );
}

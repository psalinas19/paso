import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Account } from "../account/Account";
import { credits, usePurse } from "../account/credits";
import { ACCOUNTS_URL } from "../account/server";
import { LegalLinks } from "../account/Legal";
import { session } from "../account/space";
import { BackupLine } from "../backup/BackupLine";
import { describeServerBackup } from "../backup/describe";
import { changeWriting, PAPERS, useWritingPrefs } from "../canvas/prefs";
import { checkHealth, getBackupState, getUsage, loadConfig, saveConfig, type Speed, type UsageSummary } from "../review/api";
import { Icon } from "../icons";
import { Guide } from "./Guide";
import { Recover } from "./Recover";

declare const __BUILT__: string;

export type Section = "account" | "writing" | "guide" | "ai" | "server" | "about";

const SECTIONS: { id: Section; name: string }[] = [
  ...(ACCOUNTS_URL || session ? [{ id: "account" as const, name: "Mi cuenta" }] : []),
  { id: "writing", name: "Escritura y gestos" },
  { id: "guide", name: "Guía rápida" },
  { id: "ai", name: "Revisión con IA" },
  { id: "server", name: session ? "Copia de tus notas" : "Servidor y respaldo" },
  { id: "about", name: "Acerca de" },
];

const SECTION_ICONS: Record<Section, ReactNode> = {
  account: <><circle cx="12" cy="8" r="3.6" /><path d="M5 20c.6-4 3.4-6 7-6s6.4 2 7 6" /></>,
  writing: <path d="M4 20l1-4.5L16.5 4 20 7.5 8.5 19zM14 6.5l3.5 3.5" />,
  guide: <><circle cx="12" cy="12" r="8.5" /><path d="M9.7 9.5a2.4 2.4 0 114 1.9c-1 .8-1.7 1.3-1.7 2.4M12 16.6v.1" /></>,
  ai: <><path d="M5 12.5l4.5 4.5L19 7.5" /></>,
  server: <path d="M7 18a4 4 0 01-.6-7.95A5.5 5.5 0 0117 9a4.5 4.5 0 01.5 9z" />,
  about: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8v.1" /></>,
};

/** One setting: what it is, what it does, and its control. */
function Row({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="row">
      <div>
        <strong>{title}</strong>
        {note && <small>{note}</small>}
      </div>
      {children}
    </div>
  );
}

function Switch({ label, on, onChange }: { label: string; on: boolean; onChange(on: boolean): void }) {
  return <button type="button" role="switch" className="switch" aria-label={label} aria-checked={on} onClick={() => onChange(!on)} />;
}

/** Pick one of a few, all of them in sight. */
export function Choice<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: readonly { id: T; name: string }[];
  value: T | undefined;
  onChange(id: T): void;
}) {
  return (
    <div className="choice" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)}>{o.name}</button>
      ))}
    </div>
  );
}

function Writing() {
  const prefs = useWritingPrefs();
  return (
    <>
      <h3>Gestos</h3>
      <div className="card">
        <Row
          title="Deshacer con los dedos"
          note={<>Un toque rápido con <b>dos dedos</b> a la vez deshace lo último; con <b>tres dedos</b>, lo rehace. Apágalo si se dispara al apoyar la mano: las flechas de la barra hacen lo mismo.</>}
        >
          <Switch label="Deshacer con los dedos" on={prefs.gestures} onChange={(gestures) => changeWriting({ gestures })} />
        </Row>
        <Row
          title="Garabatear para borrar"
          note="Un zigzag apretado con la pluma encima de algo lo borra, sin cambiar de herramienta. Tachar con una sola raya no borra nada."
        >
          <Switch label="Garabatear para borrar" on={prefs.scribble} onChange={(scribble) => changeWriting({ scribble })} />
        </Row>
      </div>
      <h3>Hojas</h3>
      <div className="card">
        <Row title="Papel de los cuadernos nuevos" note="El de una hoja que ya existe se cambia en ⋯, dentro del cuaderno.">
          <Choice label="Papel de los cuadernos nuevos" options={PAPERS} value={prefs.background} onChange={(background) => changeWriting({ background })} />
        </Row>
      </div>
    </>
  );
}

const SPEED_NAMES: { id: Speed; name: string }[] = [
  { id: "fast", name: "Rápida" },
  { id: "balanced", name: "Equilibrada" },
  { id: "careful", name: "Cuidadosa" },
];

function Reviewing() {
  const [config, setConfig] = useState(loadConfig);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const purse = usePurse();
  const [problem, setProblem] = useState("");
  useEffect(() => {
    if (session) return; // credits are in "Mi cuenta"
    let alive = true;
    getUsage(loadConfig()).then((u) => alive && setUsage(u), (e: Error) => alive && setProblem(e.message));
    return () => {
      alive = false;
    };
  }, []);
  const speed = config.speed ?? "careful";
  return (
    <>
      <h3>{session ? "Créditos" : "Gasto de este mes"}</h3>
      <div className="card">
        {session ? (
          <Row title={purse ? `Te quedan ${credits(purse.total)}` : "Sin consultar"} note="En qué se fueron, y cuándo llegan los siguientes, está en Mi cuenta." />
        ) : usage ? (
          <Row
            title={`${usage.month_spend_usd.toFixed(2)} de ${usage.budget_usd.toFixed(2)} USD`}
            note={`${usage.checks_this_month === 1 ? "1 revisión" : `${usage.checks_this_month} revisiones`} este mes. Al llegar al límite, la app deja de revisar hasta el mes siguiente.`}
          >
            <progress max={Math.max(usage.budget_usd, 0.01)} value={usage.month_spend_usd} aria-label="Parte del límite que llevas gastada" />
          </Row>
        ) : (
          <Row title={problem ? "No pude consultarlo" : "Consultando…"} note={problem || undefined} />
        )}
      </div>
      <h3>Velocidad</h3>
      <div className="card">
        <Row
          title="Cuánto piensa antes de responder"
          note={`${session ? "Más rápida tarda menos, pero puede leer o explicar peor. Los créditos son los mismos." : "Más rápida tarda y cuesta menos, pero puede leer o explicar peor."} El panel de cada revisión dice cuánto tardó, para que compares.`}
        >
          <Choice
            label="Velocidad de respuesta"
            options={SPEED_NAMES}
            value={speed}
            onChange={(next) => {
              const changed = { ...loadConfig(), speed: next };
              saveConfig(changed);
              setConfig(changed);
            }}
          />
        </Row>
      </div>
    </>
  );
}

/** Where the server is and the shared token. Kept on this device only. */
function Server({ onError }: { onError(message: string): void }) {
  const [config, setConfig] = useState(loadConfig);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(config);
  latest.current = config;
  // The speed is chosen in another section: only what is edited here is written.
  const save = () => saveConfig({ ...loadConfig(), url: latest.current.url, token: latest.current.token });
  // Leaving without lifting the focus from a field must not lose what was typed.
  useEffect(() => save, []);

  const test = async () => {
    save();
    setBusy(true);
    setStatus(null);
    try {
      await checkHealth(loadConfig());
      // An older backend does not know the question: the connection is still fine.
      const backup = await getBackupState(loadConfig()).then(describeServerBackup, () => "");
      setStatus({ ok: true, text: `Conexión correcta. ${backup}`.trim() });
    } catch (error) {
      setStatus({ ok: false, text: (error as Error).message });
    }
    setBusy(false);
  };

  const copies = (
    <>
      <h3>Copia de tus cuadernos</h3>
      <div className="card">
        <BackupLine onError={onError} />
      </div>
      <h3>Recuperar cuadernos</h3>
      <div className="card">
        <Recover onError={onError} />
      </div>
    </>
  );
  // With an account there is no address to choose.
  if (session) return copies;
  return (
    <>
      <h3>Tu servidor</h3>
      <div className="card fields">
        {ACCOUNTS_URL && <p className="muted">Solo si tienes un servidor propio. Con una cuenta no hace falta.</p>}
        <label>
          Dirección
          <input
            type="url"
            inputMode="url"
            placeholder="https://…"
            value={config.url}
            onChange={(e) => setConfig({ ...config, url: e.target.value })}
            onBlur={save}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </label>
        <label>
          Token (el <code>APP_TOKEN</code> de tu servidor)
          <input type="password" value={config.token} onChange={(e) => setConfig({ ...config, token: e.target.value })} onBlur={save} autoComplete="off" />
        </label>
        <button type="button" className="primary" disabled={busy || !config.url || !config.token} onClick={() => void test()}>
          {busy ? "Probando…" : "Probar conexión"}
        </button>
        {status && <p className={status.ok ? "ok" : "bad"} role="status">{status.text}</p>}
      </div>
      {copies}
    </>
  );
}

function About() {
  return (
    <>
      <h3>Write</h3>
      <div className="card">
        <Row title="Versión" note={new Date(__BUILT__).toLocaleString("es-MX", { dateStyle: "long", timeStyle: "short" })} />
        <Row title="Actualizar" note="Una versión nueva se descarga sola al abrir la app con internet y empieza a usarse la siguiente vez. Ciérrala del todo desde el selector de apps y vuelve a abrirla." />
        <Row title="Tus notas" note="Viven en este equipo, con copia en el servidor cuando estás conectado. No borres el ícono de la pantalla de inicio: con él se van las que aún no tengan copia." />
        {(ACCOUNTS_URL || session) && <Row title="Tus datos" note="Qué se guarda, a quién se manda y cómo borrarlo."><LegalLinks /></Row>}
      </div>
    </>
  );
}

/** Everything that can be set, in one place and by subject. Changes apply at once: there is nothing to save. */
export function Settings({ start = "writing", onExample, onClose }: { start?: Section; onExample(): void; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [section, setSection] = useState(start);
  // Said in here: the app's own notices are behind this window.
  const [problem, setProblem] = useState("");
  const title = useId();
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} className="settings" aria-labelledby={title} onClose={onClose} onClick={(e) => e.target === dialog.current && dialog.current?.close()}>
      <div className="sheet">
        <nav aria-label="Secciones">
          <h2>Configuración</h2>
          {SECTIONS.map((s) => (
            <button key={s.id} type="button" aria-current={s.id === section ? "page" : undefined} onClick={() => {
              setSection(s.id);
              setProblem("");
            }}><Icon>{SECTION_ICONS[s.id]}</Icon>{s.name}</button>
          ))}
        </nav>
        <section>
          <header>
            <h2 id={title}>{SECTIONS.find((s) => s.id === section)?.name}</h2>
            <button type="button" className="close" aria-label="Cerrar configuración" onClick={() => dialog.current?.close()}>✕</button>
          </header>
          <div className="body" key={section}>
            {problem && <p className="bad" role="alert">{problem}</p>}
            {section === "writing" && <Writing />}
            {section === "account" && <Account row={Row} onError={setProblem} />}
            {section === "guide" && (
              <>
                <h3>Verlo funcionando</h3>
                <div className="card">
                  <Row title="Cuaderno de ejemplo" note="Un ejercicio ya revisado y explicado, para ver qué hace Write. No gasta nada.">
                    <button type="button" onClick={onExample}>Abrir el ejemplo</button>
                  </Row>
                </div>
                <Guide />
              </>
            )}
            {section === "ai" && <Reviewing />}
            {section === "server" && <Server onError={setProblem} />}
            {section === "about" && <About />}
          </div>
        </section>
      </div>
    </dialog>
  );
}

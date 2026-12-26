import katex from "katex";
import "katex/dist/katex.min.css";
import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useState } from "react";
import { credits, usePurse } from "../account/credits";
import { Price } from "../account/Price";
import { Report } from "../account/Report";
import { db, type QueuedReview, type Review } from "../db";
import { latexFilename, reviewToLatex } from "../export/latex";
import { shareFile } from "../export/notebook";
import { Markdown } from "./markdown";
import { useTaxonomy } from "../errors/useTaxonomy";
import { describeAttempt } from "../practice/rounds";
import { LOW_CONFIDENCE, type BankError, type Explanation, type Hint, type Solution, type Step, type StepStatus, type Taxonomy } from "./api";
import { describeTiming, splitMath, summarise, withMinus } from "./merge";
import { SidePanel, type Cover } from "../ui/SidePanel";

export type ReviewState =
  | { kind: "loading"; since: number }
  /** `connect`: it is a matter of coming in, and there is a button for that. */
  | { kind: "error"; message: string; connect?: boolean }
  /** Asked for without a connection: kept in the queue instead of sent. */
  | { kind: "queued"; reason: string; pending: number }
  | { kind: "result"; review: Review }
  | { kind: "history" }
  | { kind: "queue" };

export const MARK: Record<StepStatus, { symbol: string; label: string }> = {
  correct: { symbol: "✓", label: "Correcto" },
  error: { symbol: "✕", label: "Error" },
  unverifiable: { symbol: "⚠", label: "No verificable" },
};

export function Latex({ source }: { source: string }) {
  // KaTeX escapes its input and runs with trust off, so model text cannot inject markup.
  const html = katex.renderToString(source, { throwOnError: false, displayMode: true, strict: "ignore" });
  return <div className="latex" dangerouslySetInnerHTML={{ __html: html }} />;
}

function Elapsed({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{Math.round((Date.now() - since) / 1000)} s</>;
}

/** Tutor text: prose with `$...$` maths. */
export function Prose({ text }: { text: string }) {
  return (
    <p>
      {splitMath(text).map((part, i) =>
        part.math ? (
          <span key={i} dangerouslySetInnerHTML={{ __html: katex.renderToString(part.text, { throwOnError: false, strict: "ignore" }) }} />
        ) : (
          <span key={i}>{withMinus(part.text)}</span>
        ),
      )}
    </p>
  );
}

/** What the panel can ask the backend to do with a review. All reject with a message in Spanish. */
export interface ReviewActions {
  onCorrect(stepId: string, latex: string): Promise<void>;
  onHint(): Promise<void>;
  onExplain(): Promise<void>;
  onSolve(): Promise<void>;
  /** Ask the tutor; `onText` receives the answer so far as it arrives. `attach` sends the lasso selection along. */
  onChat(message: string, onText: (soFar: string) => void, attach: boolean): Promise<void>;
  /** The error bank: keep a step as a mistake of mine, reclassify it, take it back out. Free. */
  onSaveError(stepId: string): Promise<void>;
  onChangeError(id: number, change: { error_type?: string | null; topic?: string | null; resolved?: boolean }): Promise<void>;
  onRemoveError(id: number): Promise<void>;
  /** "This review is wrong": gives its credits back. Returns how many. */
  onReport(note: string, share: boolean): Promise<number>;
}

/** What the panel knows of the error bank: this review's entries and the subjects' pickers. */
export interface BankView {
  saved: BankError[];
  taxonomy: Taxonomy[];
}

/**
 * Keep a failing step in the error bank (SPEC 6.6). Always a tap, never on its
 * own: a misread line also looks like a mistake, and only the student knows
 * which one this was.
 */
function BankControl({ stepId, proved, entry, taxonomy, actions }: {
  stepId: string;
  proved: boolean;
  entry: BankError | undefined;
  taxonomy: Taxonomy[];
  actions: ReviewActions;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = (action: Promise<void>) => {
    setBusy(true);
    setError("");
    action.then(() => setBusy(false), (e: Error) => {
      setError(e.message);
      setBusy(false);
    });
  };
  if (!entry) {
    return (
      <div className="bank">
        <button type="button" className="link" disabled={busy} onClick={() => run(actions.onSaveError(stepId))}>
          {busy ? "Guardando…" : proved ? "Guardar en mi banco de errores" : "Sí fue un error mío: guardarlo en mi banco"}
        </button>
        {error && <p className="bad" role="alert">{error}</p>}
      </div>
    );
  }
  const types = taxonomy.find((t) => t.slug === entry.subject)?.error_types ?? [];
  return (
    <div className="bank saved">
      <p>En tu banco de errores{entry.resolved ? " (superado)" : ""}.</p>
      {types.length > 0 ? (
        <label>
          Tipo de error:{" "}
          <select value={entry.error_type ?? ""} disabled={busy} onChange={(e) => run(actions.onChangeError(entry.id, { error_type: e.target.value || null }))}>
            <option value="">Sin clasificar</option>
            {types.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </label>
      ) : (
        entry.error_label && <p>Tipo de error: {entry.error_label}</p>
      )}
      <button type="button" className="link" disabled={busy} onClick={() => run(actions.onRemoveError(entry.id))}>Quitar del banco</button>
      {error && <p className="bad" role="alert">{error}</p>}
    </div>
  );
}

/**
 * The review is an attempt at a practice exercise: how it went, what it did to
 * the streak, and the expected result once the backend releases it (only after
 * the attempt, and only if the verifier proved it).
 */
function PracticeNote({ practice }: { practice: NonNullable<Review["practice"]> }) {
  const { tone, text } = describeAttempt(practice.exercise, practice.progress);
  return (
    <section className={`practice ${tone}`} aria-label="Repaso">
      <p>{text}</p>
      {practice.exercise.answer_latex && (
        <div className="proved">
          <h4>Resultado esperado (comprobado con matemáticas)</h4>
          <Latex source={practice.exercise.answer_latex} />
        </div>
      )}
    </section>
  );
}

/** What to ask first, so the box is never a blank page (SPEC 6.4). */
function suggestions(review: Review): string[] {
  const failing = review.verification.steps.find((v) => v.status === "error");
  const number = failing ? review.recognition.steps.findIndex((s) => s.id === failing.step_id) + 1 : 0;
  const derived = review.recognition.steps.some((s) => s.relation !== "given");
  if (number) return [`¿Por qué está mal el paso ${number}?`, "¿Qué regla debí aplicar ahí?", "Dame un ejercicio parecido para practicar"];
  if (!derived) return ["¿Cómo empiezo este problema?", "¿Qué método se usa aquí y por qué?", "¿Qué necesito saber antes de resolverlo?"];
  return ["¿Hay una forma más corta de resolverlo?", "¿Cómo compruebo que mi resultado está bien?", "Dame un ejercicio parecido para practicar"];
}

/** The conversation about this review (SPEC 6.5). Everything the tutor says here is the model's word. */
function Chat({ review, onChat, hasSelection }: { review: Review; onChat: ReviewActions["onChat"]; hasSelection: boolean }) {
  const [attach, setAttach] = useState(false);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<{ question: string; answer: string } | null>(null);
  const [error, setError] = useState("");
  const messages = review.chat ?? [], charged = !!usePurse();
  const send = (question: string) => {
    const text = question.trim();
    if (!text || pending) return;
    setError("");
    setDraft("");
    setPending({ question: text, answer: "" });
    onChat(text, (answer) => setPending({ question: text, answer }), attach && hasSelection).then(
      () => {
        setPending(null);
        setAttach(false);
      },
      (e: Error) => {
        // The question goes back in the box: nothing was stored, nothing is lost.
        setError(e.message);
        setDraft(text);
        setPending(null);
      },
    );
  };
  return (
    <section className="chat" aria-label="Chat con el tutor">
      <h3>Pregúntale al tutor</h3>
      <p className="muted">Lo que responde es del modelo y puede equivocarse. Cada pregunta {charged ? <>cuesta<Price of="chat" plain />, también las de abajo</> : "cuesta unos centavos"}.</p>
      <ol className="talk">
        {messages.map((m, i) => (
          <li key={i} className={m.role}>{m.role === "user" ? <p>{m.content}{m.attached && <small>Con una selección de la hoja</small>}</p> : <Markdown source={m.content} />}</li>
        ))}
        {pending && <li className="user"><p>{pending.question}</p></li>}
        {pending && <li className="assistant">{pending.answer ? <Markdown source={pending.answer} /> : <p className="muted">Pensando…</p>}</li>}
      </ol>
      {!messages.length && !pending && (
        <div className="chips">
          {suggestions(review).map((s) => <button key={s} type="button" onClick={() => send(s)}>{s}</button>)}
        </div>
      )}
      {error && <p className="bad" role="alert">{error}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
      >
        <textarea value={draft} rows={2} placeholder="Escribe tu pregunta…" aria-label="Tu pregunta" disabled={!!pending} onChange={(e) => setDraft(e.target.value)} />
        {hasSelection ? (
          <label className="attach">
            <input type="checkbox" checked={attach} disabled={!!pending} onChange={(e) => setAttach(e.target.checked)} />
            Mostrarle lo que tengo seleccionado
          </label>
        ) : (
          <p className="muted">Para mostrarle otra parte de la hoja, selecciónala con el lazo.</p>
        )}
        <button type="submit" className="primary" disabled={!!pending || !draft.trim()}>Enviar<Price of="chat" /></button>
      </form>
    </section>
  );
}

/** Retype a step that was read wrong; the backend restructures it and verifies again. */
function StepEditor({ step, onSave, onCancel }: { step: Step; onSave: (latex: string) => Promise<void>; onCancel: () => void }) {
  const [latex, setLatex] = useState(step.latex);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = () => {
    setBusy(true);
    setError("");
    onSave(latex).then(onCancel, (e: Error) => {
      setError(e.message);
      setBusy(false);
    });
  };
  return (
    <div className="editor">
      <label>
        Escribe el paso como está en tu hoja (LaTeX):
        <textarea value={latex} rows={3} autoCapitalize="off" autoCorrect="off" spellCheck={false} disabled={busy} onChange={(e) => setLatex(e.target.value)} />
      </label>
      <Latex source={latex} />
      {error && <p className="bad" role="alert">{error}</p>}
      <div className="row">
        <button type="button" className="primary" disabled={busy || !latex.trim()} onClick={save}>
          {busy ? "Verificando de nuevo…" : <>Guardar y verificar<Price of="correct" /></>}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>Cancelar</button>
      </div>
    </div>
  );
}

/** Level 1. Two blocks that never mix (SPEC 9.4): what was proved, and what the model thinks. */
function HintSection({ hint }: { hint: Hint }) {
  return (
    <section className="hint" aria-label="Pista">
      <h3>Pista</h3>
      <div className="proved">
        <h4>Comprobado con matemáticas</h4>
        <p>{withMinus(hint.verified)}</p>
      </div>
      <div className="opinion">
        <h4>Opinión del modelo (puede equivocarse)</h4>
        {hint.basis === "model_opinion" && <p>Esto no se pudo comprobar con matemáticas; es solo lo que el modelo cree.</p>}
        {hint.error_label && <p>Tipo de error: <strong>{hint.error_label}</strong></p>}
        {hint.hint ? <Prose text={hint.hint} /> : <p className="muted">El modelo no señaló nada más.</p>}
      </div>
    </section>
  );
}

/**
 * Level 2. The model's words, except the verdict on its corrected step: that
 * one was put through the verifier, and the box says which way it went.
 */
function ExplanationSection({ explanation, numberOf }: { explanation: Explanation; numberOf: (stepId: string) => number }) {
  const fix = explanation.corrected;
  return (
    <section className="hint" aria-label="Explicación">
      <h3>Explicación</h3>
      <div className="opinion">
        <h4>Explicación del modelo (puede equivocarse)</h4>
        <Prose text={explanation.overview} />
        {explanation.basis === "model_opinion" && explanation.failing_step_id && (
          <p>El modelo duda del paso {numberOf(explanation.failing_step_id)}. Eso no se pudo comprobar con matemáticas.</p>
        )}
        <p className="muted">El comentario de cada paso está debajo, junto al paso.</p>
      </div>
      {fix && (
        <div className={fix.verified ? "proved" : "opinion"}>
          <h4>Cómo debió quedar el paso {numberOf(fix.step_id)}</h4>
          <Latex source={fix.latex} />
          <p>
            {fix.verified
              ? "Comprobado con matemáticas: así sí se sigue de los pasos anteriores."
              : "No se pudo comprobar con matemáticas: tómalo como una propuesta del modelo."}
          </p>
        </div>
      )}
      {explanation.correction_rejected && (
        <p className="muted">El modelo propuso una corrección, pero no pasó la comprobación con matemáticas, así que no te la muestro.</p>
      )}
      {explanation.next_step && (
        <div className="opinion">
          <h4>Siguiente paso</h4>
          <Prose text={explanation.next_step} />
        </div>
      )}
      {explanation.takeaway && (
        <div className="opinion">
          <h4>Para recordar</h4>
          <Prose text={explanation.takeaway} />
        </div>
      )}
    </section>
  );
}

/** Level 3. The badge is the verifier's; the steps and reasons are the model's. */
function SolutionSection({ solution }: { solution: Solution }) {
  const own = solution.steps.filter((s) => !s.given).length;
  return (
    <section className="hint" aria-label="Solución">
      <h3>Solución</h3>
      <div className={solution.verified ? "proved" : "warned"}>
        <h4>{solution.verified ? "Solución verificada simbólicamente" : "Solución no verificada: revísala con cuidado"}</h4>
        <p>
          {solution.verified
            ? `Los ${solution.checked_steps} pasos con fórmulas se comprobaron con matemáticas, partiendo de lo que escribiste.`
            : `Se comprobaron ${solution.checked_steps} de ${own} pasos.` +
              (solution.wrong_steps ? ` ${solution.wrong_steps === 1 ? "Uno tiene" : `${solution.wrong_steps} tienen`} un error que el modelo no corrigió.` : "") +
              (solution.unchecked_steps ? ` ${solution.unchecked_steps === 1 ? "Uno no se pudo" : `${solution.unchecked_steps} no se pudieron`} comprobar.` : "")}
        </p>
      </div>
      <div className="opinion">
        <h4>Planteamiento del modelo</h4>
        <Prose text={solution.goal} />
        <Prose text={solution.method} />
      </div>
      <ol className="steps">
        {solution.steps.map(({ step, why, status, detail, given }) => (
          <li key={step.id} className={`step ${given ? "given" : status}`}>
            <span className="mark" role="img" aria-label={given ? "Dato" : MARK[status].label}>{given ? "•" : MARK[status].symbol}</span>
            <div>
              <Latex source={step.latex} />
              {given ? <p className="muted">Dato de tu hoja.</p> : why && <Prose text={why} />}
              {!given && status === "error" && <p className="detail">{withMinus(detail)}</p>}
            </div>
          </li>
        ))}
      </ol>
      {solution.answer && (
        <div className={solution.verified ? "proved" : "opinion"}>
          <h4>Resultado</h4>
          <Prose text={solution.answer} />
        </div>
      )}
      {solution.check && (
        <div className="opinion">
          <h4>Cómo comprobarlo</h4>
          <Prose text={solution.check} />
        </div>
      )}
    </section>
  );
}

/** The three levels of help, one tap each (SPEC 2.5). Nothing is asked for, or paid for, on its own. */
function Help({ review, doubtful, actions }: { review: Review; doubtful: boolean; actions: ReviewActions }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const charged = !!usePurse();
  const ask = (what: string, run: () => Promise<void>) => () => {
    setBusy(what);
    setError("");
    run().then(() => setBusy(""), (e: Error) => {
      setError(e.message);
      setBusy("");
    });
  };
  const offers = [
    !review.hint && { id: "hint" as const, label: "Pista", waiting: "Pensando la pista…", run: actions.onHint },
    !review.explanation && { id: "explain" as const, label: "Explícame", waiting: "Preparando la explicación…", run: actions.onExplain },
    !review.solution && { id: "solve" as const, label: "Ver solución", waiting: "Resolviendo y comprobando…", run: actions.onSolve },
  ].filter((offer) => !!offer);
  if (!offers.length) return null;
  return (
    <section className="help">
      <div className="row">
        {/* The first one is the one to try first: it helps without giving the answer away. */}
        {offers.map((offer, i) => (
          <button key={offer.id} type="button" className={i ? "soft" : "primary"} disabled={!!busy} onClick={ask(offer.id, offer.run)}>
            {busy === offer.id ? offer.waiting : <>{offer.label}<Price of={offer.id} /></>}
          </button>
        ))}
      </div>
      <p className={doubtful ? "doubt" : "muted"}>
        {doubtful
          ? "Hay pasos de lectura dudosa. Corrígelos antes: la ayuda se escribe sobre lo que se leyó."
          : "La pista orienta sin dar la respuesta; la explicación dice por qué; la solución lo resuelve." + (charged ? "" : " Cada una cuesta unos centavos.")}
      </p>
      {error && <p className="bad" role="alert">{error}</p>}
    </section>
  );
}

export function Result({ review, actions, bank, hasSelection = false }: { review: Review; actions?: ReviewActions; bank?: BankView; hasSelection?: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const verdicts = new Map(review.verification.steps.map((v) => [v.step_id, v]));
  const corrected = new Set(review.corrected ?? []);
  const doubtful = review.recognition.steps.some((step) => step.confidence < LOW_CONFIDENCE);
  const summary = summarise(review);
  const purse = usePurse();
  const notes = new Map((review.explanation?.notes ?? []).map((n) => [n.step_id, n.note]));
  const numberOf = (stepId: string) => review.recognition.steps.findIndex((step) => step.id === stepId) + 1;
  const pointed = new Set([review.hint?.step_id, review.explanation?.failing_step_id].filter(Boolean));
  const banked = new Map((bank?.saved ?? []).map((entry) => [entry.step_id, entry]));
  // Exam mode: no help on an exercise before an attempt at it is handed in. The backend refuses too.
  const locked = !!review.practice?.exercise.exam && review.practice.exercise.status === "pending";
  return (
    <>
      {review.practice && <PracticeNote practice={review.practice} />}
      <div className={`verdict ${summary.tone}`}>
        <span aria-hidden="true">{summary.tone === "bad" ? "✕" : summary.tone === "ok" ? "✓" : "•"}</span>
        <p>{summary.text}</p>
      </div>
      {actions && !locked && <Help key={review.id} review={review} doubtful={doubtful} actions={actions} />}
      {review.hint && <HintSection hint={review.hint} />}
      {review.explanation && <ExplanationSection explanation={review.explanation} numberOf={numberOf} />}
      {review.solution && <SolutionSection solution={review.solution} />}
      <h3 className="yours">Tu desarrollo</h3>
      <ol className="steps">
        {review.recognition.steps.map((step, index) => {
          const verdict = verdicts.get(step.id);
          const status: StepStatus = verdict?.status ?? "unverifiable";
          // Problem data is not "correct": nothing was checked. It gets its own neutral mark.
          const given = step.relation === "given";
          const hinted = pointed.has(step.id);
          return (
            <li key={step.id} className={`step ${given ? "given" : status}${hinted ? " hinted" : ""}`}>
              <div className="which">
                <span className="mark" role="img" aria-label={given ? "Dato" : MARK[status].label}>{given ? "•" : MARK[status].symbol}</span>
                <small aria-label={`Paso ${index + 1}`}>{index + 1}</small>
              </div>
              <div>
                {editing === step.id && actions ? (
                  <StepEditor step={step} onSave={(latex) => actions.onCorrect(step.id, latex)} onCancel={() => setEditing(null)} />
                ) : (
                  <>
                    {step.legible ? <Latex source={step.latex} /> : <p className="muted">(ilegible)</p>}
                    {step.confidence < LOW_CONFIDENCE && (
                      <p className="doubt">
                        Lectura dudosa: confirma que esto es lo que escribiste.{" "}
                        {actions && (
                          <button type="button" className="link" onClick={() => void actions.onCorrect(step.id, step.latex).catch(() => {})}>
                            Sí, está bien leído
                          </button>
                        )}
                      </p>
                    )}
                    {corrected.has(step.id) && <p className="muted">Corregido por ti.</p>}
                    {hinted && <p className="muted">La ayuda habla de este paso.</p>}
                    {verdict?.detail && <p className="detail">{withMinus(verdict.detail)}</p>}
                    {notes.has(step.id) && (
                      <div className="note">
                        <span>El modelo explica:</span>
                        <Prose text={notes.get(step.id)!} />
                      </div>
                    )}
                    {step.notes && <p className="muted">{step.notes}</p>}
                    {/* A proved mistake, or one the help pointed at. Never a step that checked out. */}
                    {actions && !given && (status === "error" || (status === "unverifiable" && hinted) || banked.has(step.id)) && status !== "correct" && (
                      <BankControl stepId={step.id} proved={status === "error"} entry={banked.get(step.id)} taxonomy={bank?.taxonomy ?? []} actions={actions} />
                    )}
                    {actions && (
                      <button type="button" className="link faint" onClick={() => setEditing(step.id)}>
                        Corregir lectura
                      </button>
                    )}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {review.recognition.warnings.length > 0 && <p className="muted">{review.recognition.warnings.join(" ")}</p>}
      {/* A review read back from the backend carries no running cost: say nothing rather than "0". */}
      {purse && actions && <p className="muted cost">Te quedan {credits(purse.total)}.</p>}
      {purse && actions && !locked && <Report key={`report-${review.id}`} done={!!review.reported} onReport={actions.onReport} />}
      {!purse && review.budget_usd > 0 && (actions || review.cost_usd > 0) && (
        <p className="muted cost">
          {review.cost_usd > 0 && `Esta revisión: ${review.cost_usd.toFixed(3)} USD · `}Mes: {review.month_spend_usd.toFixed(2)} de{" "}
          {review.budget_usd.toFixed(2)} USD
        </p>
      )}
      {review.timing && <p className="muted cost">{describeTiming(review.timing)}</p>}
      {/* Built from the copy kept here: works offline, and for a review opened read-only. */}
      <button
        type="button"
        className="link"
        onClick={() => void shareFile(new Blob([reviewToLatex(review)], { type: "text/plain" }), latexFilename(review))}
      >
        Exportar a LaTeX
      </button>
      {actions && !locked ? (
        <Chat key={`chat-${review.id}`} review={review} onChat={actions.onChat} hasSelection={hasSelection} />
      ) : (
        !!review.chat?.length && (
          <section className="chat" aria-label="Chat con el tutor">
            <h3>{review.example ? "También puedes preguntarle al tutor" : "Lo que preguntaste"}</h3>
            <ol className="talk">
              {review.chat.map((m, i) => (
                <li key={i} className={m.role}>{m.role === "user" ? <p>{m.content}{m.attached && <small>Con una selección de la hoja</small>}</p> : <Markdown source={m.content} />}</li>
              ))}
            </ol>
          </section>
        )
      )}
    </>
  );
}

/** Reviews asked for without a connection. Sending them is the user's call: each one costs money. */
function Queue({ notebookId, onSend, onOpen }: { notebookId: string; onSend: (item: QueuedReview) => Promise<Review>; onOpen: (review: Review) => void }) {
  const items = useLiveQuery(() => db.queue.where("notebook_id").equals(notebookId).sortBy("created_at"), [notebookId]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const charged = !!usePurse();
  if (!items) return null;
  if (!items.length) return <p className="muted">No hay revisiones en espera.</p>;
  const send = async (list: QueuedReview[]) => {
    setError("");
    let last: Review | undefined;
    for (const item of list) {
      setBusy(item.id);
      try {
        last = await onSend(item);
      } catch (e) {
        // Stop at the first failure: the rest would most likely fail the same way.
        setError((e as Error).message);
        break;
      }
    }
    setBusy("");
    if (last && list.length === 1) onOpen(last);
  };
  return (
    <>
      <p className="muted">Se guardaron porque no había conexión. No se envían solas{charged ? ", porque cada una gasta créditos" : ": cada una cuesta unos centavos"}.</p>
      {items.length > 1 && <button type="button" className="primary" disabled={!!busy} onClick={() => void send(items)}>Enviar las {items.length}</button>}
      {error && <p className="bad" role="alert">{error}</p>}
      <ul className="history">
        {items.map((item) => (
          <li key={item.id} className="queued">
            <span>{new Date(item.created_at).toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" })}</span>
            <button type="button" disabled={!!busy} onClick={() => void send([item])}>{busy === item.id ? "Enviando…" : <>Enviar<Price of="check" /></>}</button>
            <button type="button" className="quiet" disabled={!!busy} aria-label="Quitar de la cola" onClick={() => void db.queue.delete(item.id)}>Quitar</button>
          </li>
        ))}
      </ul>
    </>
  );
}

function History({ notebookId, onOpen }: { notebookId: string; onOpen: (review: Review) => void }) {
  const reviews = useLiveQuery(
    () => db.reviews.where("notebook_id").equals(notebookId).reverse().sortBy("created_at"),
    [notebookId],
  );
  if (!reviews) return null;
  if (!reviews.length) return <p className="muted">Todavía no hay revisiones en este cuaderno.</p>;
  return (
    <ul className="history">
      {reviews.map((review) => {
        const errors = review.verification.steps.filter((v) => v.status === "error").length;
        return (
          <li key={review.id}>
            <button type="button" onClick={() => onOpen(review)}>
              {new Date(review.created_at).toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" })}
              <span className={errors ? "bad" : "ok"}>{errors ? `${errors} con error` : "sin errores"}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** A review with the backend at hand: adds what the error bank holds about it. */
function LiveResult({ review, actions, hasSelection }: { review: Review; actions: ReviewActions; hasSelection: boolean }) {
  const saved = useLiveQuery(() => db.errors.where("check_id").equals(review.id).toArray(), [review.id]) ?? [];
  const taxonomy = useTaxonomy();
  // The exercise as it stands now: another review of the same page may have decided it since.
  const attempted = review.practice?.exercise;
  const round = useLiveQuery(() => (attempted ? db.practice.get(attempted.session_id) : undefined), [attempted?.session_id]);
  const current = round?.exercises.find((e) => e.id === attempted?.id);
  const live = review.practice && current ? { ...review, practice: { ...review.practice, exercise: current } } : review;
  return <Result review={live} actions={actions} bank={{ saved, taxonomy }} hasSelection={hasSelection} />;
}

/** Side panel: what the model read, step by step, and what the verifier says about each. */
export function ReviewPanel({ state, hasSelection, notebookId, actions, onSendQueued, onOpen, onConnect, onStartOwn, onCover, onClose }: {
  state: ReviewState;
  /** Something is selected with the lasso: the chat can be shown it. */
  hasSelection: boolean;
  notebookId: string;
  actions: ReviewActions;
  onSendQueued: (item: QueuedReview) => Promise<Review>;
  onOpen: (review: Review) => void;
  /** Go and come in. */
  onConnect: () => void;
  /** Leave the example for a page of one's own. */
  onStartOwn: () => void;
  onCover: (cover: Cover) => void;
  onClose: () => void;
}) {
  return (
    <SidePanel
      title={state.kind === "history" ? "Revisiones guardadas" : state.kind === "queue" ? "Revisiones en espera" : "Revisión"}
      name="Revisión"
      close="Cerrar revisión"
      onCover={onCover}
      onClose={onClose}
    >
      {state.kind === "loading" && (
        <>
          <p role="status" className="reading">
            Leyendo tu desarrollo… <span className="muted"><Elapsed since={state.since} /></span>
          </p>
          <div className="skeleton" aria-hidden="true"><i /><i /><i /><i /></div>
        </>
      )}
      {state.kind === "error" && <p className={state.connect ? "idle" : "bad"} role="alert">{state.message}</p>}
      {state.kind === "error" && state.connect && <button type="button" className="primary" onClick={onConnect}>Entrar con mi correo</button>}
      {state.kind === "result" && state.review.example && (
        <div className="example">
          <p>Esto es un <strong>ejemplo</strong>: así se ve un ejercicio revisado. El error está en el renglón 2; el 3 lleva ✓ porque se sigue bien del anterior, aunque arrastre su error. Toca las marcas de la hoja para ver cada uno.</p>
          <button type="button" className="primary" onClick={onStartOwn}>Escribir el mío</button>
        </div>
      )}
      {state.kind === "result" && state.review.example && <Result review={state.review} />}
      {state.kind === "result" && !state.review.example && <LiveResult review={state.review} actions={actions} hasSelection={hasSelection} />}
      {state.kind === "queued" && (
        <p role="status">
          {state.reason} La guardé en la cola: {state.pending === 1 ? "hay una revisión en espera" : `hay ${state.pending} revisiones en espera`}.
          Cuando tengas conexión, envíala desde <strong>⋯ → Revisiones en espera</strong>.
        </p>
      )}
      {state.kind === "history" && <History notebookId={notebookId} onOpen={onOpen} />}
      {state.kind === "queue" && <Queue notebookId={notebookId} onSend={onSendQueued} onOpen={onOpen} />}
    </SidePanel>
  );
}

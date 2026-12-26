import { askConsent, CONSENT_NEEDED } from "../account/permission";
import { noteCredits } from "../account/credits";
import { ACCOUNTS_URL } from "../account/server";
import { expire, own, session } from "../account/space";

// Client for the review backend (SPEC 7). The backend holds the Anthropic key;
// this side only knows where the backend is and our own shared token.

export type StepStatus = "correct" | "error" | "unverifiable";

/** Mirrors backend/app/schemas.py. */
export interface Step {
  id: string;
  latex: string;
  sympy: string | null;
  kind: string;
  relation: string;
  derives_from: string[];
  confidence: number;
  legible: boolean;
  notes: string | null;
  /** Roughly where it is in the image, in proportions of it. Only when the backend asks for positions. */
  box?: { x0: number; y0: number; x1: number; y1: number } | null;
}

export interface StepVerification {
  step_id: string;
  status: StepStatus;
  detail: string;
  method_used: string;
  depends_on_error: string | null;
}

export interface UsageSummary {
  month_spend_usd: number;
  budget_usd: number;
  checks_this_month: number;
  /** What is left of them; null on a personal server, which charges nobody. */
  credits?: number | null;
}

/**
 * Level-1 help. The two sources never share a field: `verified` is what the
 * symbolic verifier established; `hint` and the error type are the model's words.
 */
export interface Hint {
  step_id: string | null;
  basis: "verified" | "model_opinion" | "none";
  verified: string;
  hint: string;
  error_type: string | null;
  error_label: string | null;
  /** Which of the subject's topics the mistake belongs to, when the model proposed one. */
  topic?: string | null;
}

/** One mistake saved in the error bank (SPEC 6.6). Mirrors backend/app/api/errors.py. */
export interface BankError {
  id: number;
  /** The review it came from, and which of its steps. */
  check_id: string;
  step_id: string;
  /** Slug of the subject configuration: decides which types and topics apply. */
  subject: string;
  /** The subject as named in the library; what the bank groups by. */
  subject_name: string;
  topic: string | null;
  error_type: string | null;
  error_label: string | null;
  latex: string;
  detail: string;
  /** True when the verifier proved the step wrong; false when it could not check it. */
  proved: boolean;
  resolved: boolean;
  /** ISO date, in UTC. */
  created_at: string;
}

/** One practice exercise (SPEC 6.6) and how the first attempt at it went. Mirrors backend/app/api/practice.py. */
export interface Exercise {
  id: string;
  session_id: string;
  position: number;
  /** Prose with `$...$` maths. */
  statement: string;
  /** The mistake it goes after. */
  error_type: string | null;
  error_label: string | null;
  topic: string | null;
  status: "pending" | "passed" | "failed" | "unchecked";
  /** Exam mode: no help until an attempt was handed in. */
  exam: boolean;
  /** The review that decided it. */
  check_id: string | null;
  /** The expected result: only once decided, and only if the verifier proved it. */
  answer_latex: string | null;
}

/** What an attempt did to the streak of the mistake its exercise targets. */
export interface PracticeProgress {
  error_type: string;
  error_label: string | null;
  streak: number;
  needed: number;
  /** The streak reached `needed`: the bank's entries of this type are now overcome. */
  overcome: boolean;
}

/** A round of practice as the backend made it. */
export interface PracticeResponse {
  id: string;
  subject: string;
  subject_name: string;
  exam: boolean;
  created_at: string;
  exercises: Exercise[];
  cost_usd: number;
  usage: UsageSummary;
}

/** A subject's topics and error types, for the pickers. */
export interface Taxonomy {
  slug: string;
  name: string;
  topics: string[];
  error_types: { id: string; label: string; description: string }[];
}

/**
 * Level-2 help: the model's commentary on each step, and how the failing step
 * should have read. `corrected.verified` is ours: the correction went through
 * the symbolic verifier before it was sent here.
 */
export interface Explanation {
  overview: string;
  notes: { step_id: string; note: string }[];
  failing_step_id: string | null;
  basis: "verified" | "model_opinion" | "none";
  corrected: { step_id: string; latex: string; sympy: string | null; verified: boolean; detail: string } | null;
  /** The model's correction was proved wrong by the verifier and withheld. */
  correction_rejected: boolean;
  next_step: string;
  takeaway: string;
}

/** Level-3 help: the worked solution, each step with the verifier's verdict. */
export interface Solution {
  goal: string;
  method: string;
  steps: { step: Step; why: string; status: StepStatus; detail: string; given: boolean }[];
  answer: string;
  check: string;
  verified: boolean;
  checked_steps: number;
  unchecked_steps: number;
  wrong_steps: number;
  attempts: number;
}

/** A review as it stands now. Every call that changes one returns this. */
export interface CheckResponse {
  id: string;
  /** The current steps: as read, with the student's corrections applied. */
  recognition: { steps: Step[]; model: string; warnings: string[] };
  verification: { steps: StepVerification[] };
  /** Ids of the steps the student retyped. */
  corrected?: string[];
  hint?: Hint | null;
  explanation?: Explanation | null;
  solution?: Solution | null;
  /** The steps of this review saved in the error bank. Absent from a backend older than the bank. */
  errors?: BankError[];
  /** The practice exercise this review attempts, and what the attempt did to its streak. */
  exercise?: Exercise | null;
  progress?: PracticeProgress | null;
  /** Cost of this call alone. */
  cost_usd: number;
  reported?: boolean;
  /** Seconds this call spent waiting for the model and checking the steps. */
  model_seconds?: number;
  verify_seconds?: number;
  usage: UsageSummary;
}

/** How long the model thinks before answering. Faster costs less and may read or explain worse. */
export type Speed = "fast" | "balanced" | "careful";

export const SPEEDS: { id: Speed; label: string; effort: string }[] = [
  { id: "fast", label: "Rápida", effort: "low" },
  { id: "balanced", label: "Equilibrada", effort: "medium" },
  { id: "careful", label: "Cuidadosa (la más lenta)", effort: "high" },
];

export interface BackendConfig {
  url: string;
  token: string;
  speed?: Speed;
}

const KEY = own("backend");

/**
 * Reduce whatever was pasted to the server's address alone. People paste the
 * link they just tested ("…/api/health"), leave a trailing slash, or drop the
 * "https://"; any of those used to end in a puzzling "Not Found".
 */
export function backendOrigin(input: string): string {
  const text = input.trim();
  if (!text) return "";
  try {
    return new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`).origin;
  } catch {
    return text;
  }
}

/** Tolerate a token pasted as the whole line of the .env file, or wrapped in quotes or spaces. */
export function cleanToken(input: string): string {
  return input.trim().replace(/^APP_TOKEN\s*=\s*/i, "").replace(/^["']|["']$/g, "").trim();
}

export function loadConfig(): BackendConfig {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    // Normalised on read too, so an address saved by an older version just works.
    const speed = SPEEDS.find((s) => s.id === saved.speed)?.id ?? "careful";
    if (session) return { url: session.url, token: session.token, speed };
    return { url: backendOrigin(String(saved.url ?? "")), token: cleanToken(String(saved.token ?? "")), speed };
  } catch {
    return { url: session?.url ?? "", token: session?.token ?? "", speed: "careful" };
  }
}

export function saveConfig(config: BackendConfig) {
  // With an account the address and the session are not chosen here: only how fast.
  if (session) return localStorage.setItem(KEY, JSON.stringify({ speed: config.speed ?? "careful" }));
  localStorage.setItem(KEY, JSON.stringify({ url: backendOrigin(config.url), token: cleanToken(config.token), speed: config.speed ?? "careful" }));
}

/** Below 0.7 the reading is doubtful and the panel says so (SPEC 6.2). */
export const LOW_CONFIDENCE = 0.7;

/** The backend answered with an error. `status` tells a conflict (409) from the rest. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Nobody answered: the request can be sent again as it is. */
export const isUnreachable = (message: string) => /^(No se pudo conectar|Sin conexión|El backend tardó)/.test(message);

/** Why no answer came. The first words matter: a review that could not be sent is kept in the queue (CanvasView). */
function unreachable(error: unknown): Error {
  if ((error as DOMException)?.name === "TimeoutError") return new Error("El backend tardó demasiado en responder.");
  return new Error("No se pudo conectar con el backend. ¿Hay internet?" + (session ? "" : " ¿Y es correcta la dirección en Configuración → Servidor?"));
}

/** There is nobody to ask: whoever writes has not come in, or was signed out. */
export class NotConnected extends Error {}

function requireServer(config: BackendConfig) {
  if (config.url && config.token) return;
  throw new NotConnected(
    session ? "Tu sesión se cerró. Vuelve a entrar en Configuración → Mi cuenta: tus notas siguen aquí."
      : ACCOUNTS_URL ? "Para usar la IA entra con tu correo en Configuración → Mi cuenta. Escribir no lo necesita."
        : "Falta conectar el servidor: pon su dirección y el token en Configuración → Servidor.",
  );
}

export async function call<T>(config: BackendConfig, path: string, init: RequestInit = {}): Promise<T> {
  requireServer(config);
  const headers: Record<string, string> = { Authorization: `Bearer ${config.token}` };
  if (typeof init.body === "string") {
    // The error bank takes JSON; it never reaches the model, so it carries no speed.
    headers["Content-Type"] = "application/json";
  } else if (init.method === "POST") {
    // Every request that reaches the model says how fast the user wants it.
    const body = init.body instanceof FormData ? init.body : new FormData();
    body.set("effort", SPEEDS.find((s) => s.id === config.speed)?.effort ?? "high");
    init = { ...init, body };
  }
  try {
    const answer = await request<T>(config.url + path, { ...init, headers });
    noteCredits((answer as { usage?: UsageSummary } | null)?.usage?.credits);
    return answer;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) closed(config);
    // Nothing was sent to the model yet. If they agree now, this same request goes out again.
    if (error instanceof ApiError && error.status === CONSENT_NEEDED && (await askConsent())) return call(config, path, init);
    throw error;
  }
}

/** The server does not take this session any more. Only the one in use: an answer can be about an older one. */
function closed(config: BackendConfig) {
  if (session && config.token === session.token) expire();
}

/** One request and its answer, or an error with a message in Spanish. */
export async function request<T>(url: string, init: RequestInit): Promise<T> {
  if (!navigator.onLine) throw new Error("Sin conexión: esto necesita internet.");
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      // A careful solution can take minutes; give up rather than spin forever.
      signal: AbortSignal.timeout(init.method === "POST" ? 660_000 : init.method === "PUT" ? 300_000 : 60_000),
    });
  } catch (error) {
    throw unreachable(error);
  }
  let status = response.status, body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    // Cut off half way through, or an error page that is not ours.
    if (response.ok) throw unreachable(error);
  }
  // An answer that took long opened early to keep the connection alive: its real status came inside.
  const late = body as { late_status?: unknown; body?: unknown } | null | undefined;
  if (typeof late?.late_status === "number") [status, body] = [late.late_status, late.body];
  if (status < 200 || status > 299) {
    // The backend explains itself in Spanish in `detail`.
    const detail = (body as { detail?: unknown } | null | undefined)?.detail;
    // A route the server has never heard of: it is running a version older than this app.
    if (status === 404 && detail === "Not Found") {
      throw new ApiError(ACCOUNTS_URL && url.startsWith(ACCOUNTS_URL) ? "El servidor todavía no conoce esta función. Vuelve a intentarlo más tarde." : "Tu servidor es de una versión anterior y no conoce esta función. Actualízalo.", status);
    }
    throw new ApiError(typeof detail === "string" ? detail : `El backend respondió con un error (${status}).`, status);
  }
  return body as T;
}

/** What the reviews have cost this month, and the limit the server was given. */
export const getUsage = (config: BackendConfig) => call<UsageSummary>(config, "/api/usage");

export const checkHealth = (config: BackendConfig) => call<{ ok: boolean }>(config, "/api/health");

export function postCheck(config: BackendConfig, image: Blob, subject: string, strokes: unknown, exerciseId?: string, requestId?: string): Promise<CheckResponse> {
  const body = new FormData();
  body.append("image", image, "selection.png");
  body.append("subject", subject);
  // As a file: a form field stops at 1 MB, and a full page of ink goes over that.
  body.append("strokes_file", new Blob([JSON.stringify(strokes)], { type: "application/json" }), "strokes.json");
  // Sent again with the same id after a lost connection, the backend returns the review it already made.
  if (requestId) body.append("request_id", requestId);
  // The page is an attempt at a practice exercise: the backend keeps score.
  if (exerciseId) body.append("exercise_id", exerciseId);
  return call<CheckResponse>(config, "/api/check", { method: "POST", body });
}

/** Fix a misread step: the backend restructures the retyped LaTeX and verifies everything again. */
export function postCorrection(config: BackendConfig, checkId: string, stepId: string, latex: string): Promise<CheckResponse> {
  const body = new FormData();
  body.append("latex", latex);
  return call<CheckResponse>(config, `/api/checks/${encodeURIComponent(checkId)}/steps/${encodeURIComponent(stepId)}`, { method: "POST", body });
}

/** Ask for the level-1 hint of a review. Asking twice does not pay twice. */
export function postHint(config: BackendConfig, checkId: string): Promise<CheckResponse> {
  return call<CheckResponse>(config, `/api/checks/${encodeURIComponent(checkId)}/hint`, { method: "POST" });
}

/** Ask for the level-2 explanation: why each step holds, what went wrong, the corrected step. */
export function postExplain(config: BackendConfig, checkId: string): Promise<CheckResponse> {
  return call<CheckResponse>(config, `/api/checks/${encodeURIComponent(checkId)}/level/2`, { method: "POST" });
}

/** Ask for the level-3 worked solution, verified by the backend before it arrives. */
export function postSolve(config: BackendConfig, checkId: string): Promise<CheckResponse> {
  return call<CheckResponse>(config, `/api/checks/${encodeURIComponent(checkId)}/solve`, { method: "POST" });
}

// --- the error bank (SPEC 6.6). None of this reaches the model: it is free. ---

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export const getErrors = (config: BackendConfig) => call<{ errors: BankError[] }>(config, "/api/errors").then((r) => r.errors);

export const getTaxonomy = (config: BackendConfig) => call<{ subjects: Taxonomy[] }>(config, "/api/taxonomy").then((r) => r.subjects);

/** Save one step of a review as a mistake. A field left out takes what the hint proposed. */
export function postError(
  config: BackendConfig,
  entry: { check_id: string; step_id: string; subject_name?: string; error_type?: string | null; topic?: string | null },
): Promise<BankError> {
  return call<BankError>(config, "/api/errors", json("POST", entry));
}

/** Change only the fields sent; `null` clears a type or a topic. */
export function patchError(
  config: BackendConfig,
  id: number,
  change: { error_type?: string | null; topic?: string | null; resolved?: boolean },
): Promise<BankError> {
  return call<BankError>(config, `/api/errors/${id}`, json("PATCH", change));
}

export const deleteError = (config: BackendConfig, id: number) => call<{ ok: boolean }>(config, `/api/errors/${id}`, { method: "DELETE" });

export interface PracticeRequest {
  subject_name: string;
  count: number;
  exam: boolean;
  /** Sent again with the same id after a lost connection, the same round comes back and is not paid twice. */
  request_id?: string;
  /** An exam from the notes instead of the bank: reviews made on them, the text of imported pages, and who reads them. */
  check_ids?: string[];
  notes?: string[];
  subject?: string;
}

/** Ask for a round of practice built on the pending mistakes of a subject. Costs like a review. */
export function postPractice(config: BackendConfig, request: PracticeRequest): Promise<PracticeResponse> {
  // A JSON body carries no speed of its own, and this call does reach the model.
  const effort = SPEEDS.find((s) => s.id === config.speed)?.effort ?? "high";
  return call<PracticeResponse>(config, "/api/review/generate", json("POST", { ...request, effort }));
}

// --- the server's copy of the notebooks, and the server's own backups (phase 5). Free. ---

/** What the server knows of a notebook it keeps. */
export interface NotebookCard {
  id: string;
  title: string;
  subject_name: string;
  semester_name: string;
  pages: number;
  strokes: number;
  size_bytes: number;
  /** Goes up with every upload. Absent on a backend from before several devices. */
  rev?: number;
  updated_at: string;
}

/**
 * Upload a notebook as the `.paso.json` the app exports. It replaces the
 * server's copy, unless that one is no longer revision `base`: then it is
 * refused with a 409, because another device has written since.
 */
export function putNotebook(config: BackendConfig, id: string, semester: string, exported: unknown, base: number): Promise<NotebookCard> {
  return call<NotebookCard>(config, `/api/notebooks/${encodeURIComponent(id)}?semester=${encodeURIComponent(semester)}&base=${base}`, json("PUT", exported));
}

/** The picture a page is written on. */
export function putAsset(config: BackendConfig, id: string, data: ArrayBuffer, type: string): Promise<{ ok: boolean }> {
  const body = new FormData();
  body.append("image", new Blob([data], { type }), "page");
  return call(config, `/api/assets/${encodeURIComponent(id)}`, { method: "POST", body });
}

export async function getAsset(config: BackendConfig, id: string): Promise<{ data: ArrayBuffer; type: string }> {
  const response = await fetch(`${config.url}/api/assets/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new ApiError("El servidor no tiene la imagen de una página.", response.status);
  return { data: await response.arrayBuffer(), type: response.headers.get("Content-Type") ?? "image/jpeg" };
}

/** The conversation about a review as the server keeps it: an answer cut off on the way is there. */
export const getChat = (config: BackendConfig, id: string) =>
  call<{ messages: ChatMessage[] }>(config, `/api/checks/${encodeURIComponent(id)}/chat`).then((r) => r.messages);

export const listNotebooks = (config: BackendConfig) => call<{ notebooks: NotebookCard[] }>(config, "/api/notebooks").then((r) => r.notebooks);

export const getNotebook = (config: BackendConfig, id: string) => call<unknown>(config, `/api/notebooks/${encodeURIComponent(id)}`);

/** A review as the server keeps it, with what is needed to put it back on its page. */
export interface StoredCheck {
  check: CheckResponse;
  page_id: string;
  strokes: import("../strokes/format").Stroke[];
  created_at: string;
  chat: ChatMessage[];
}

/** The reviews made on the pages of a notebook the server keeps. */
export const getNotebookChecks = (config: BackendConfig, id: string) =>
  call<{ checks: StoredCheck[] }>(config, `/api/notebooks/${encodeURIComponent(id)}/checks`).then((r) => r.checks);

export const deleteNotebookCopy = (config: BackendConfig, id: string) =>
  call<{ ok: boolean }>(config, `/api/notebooks/${encodeURIComponent(id)}`, { method: "DELETE" });

/** Whether the server backs itself up, and how the last run went. */
export interface BackupState {
  enabled: boolean;
  /** Archives are also copied somewhere that is not the server. */
  offsite: boolean;
  ok: boolean | null;
  at: string | null;
  detail: string;
}

export const getBackupState = (config: BackendConfig) => call<BackupState>(config, "/api/backup/status");

// --- search (SPEC 7). Free: it never reaches the model. ---

/** A review that matched a search, with the passage where it matched. */
export interface SearchHit {
  check_id: string;
  subject: string;
  created_at: string;
  /** Where it was found. */
  kinds: ("steps" | "hint" | "explanation" | "solution" | "chat")[];
  /** The passage, in runs; `hit` marks the words that matched. */
  snippet: { text: string; hit: boolean }[];
}

export const searchReviews = (config: BackendConfig, query: string) =>
  call<{ hits: SearchHit[] }>(config, `/api/search?q=${encodeURIComponent(query)}`).then((r) => r.hits);

/** A review as the backend holds it, for one that is not kept on this device. */
export const getCheck = (config: BackendConfig, checkId: string) => call<CheckResponse>(config, `/api/checks/${encodeURIComponent(checkId)}`);

// --- graphing (SPEC 6.10) ---

/** What "Graficar" gives back: how to draw the equation, or why it cannot be drawn. */
export interface PlotResponse {
  plottable: boolean;
  reason: string;
  /** The equation as it was read. */
  latex: string;
  /** LaTeX of what the curve gives (the "y"), and the name of its variable. */
  label: string;
  variable: string;
  /** The second variable, when it is a surface. */
  variable2?: string | null;
  tree: import("../plot/evaluate").PlotTree | null;
  cost_usd: number;
  usage: UsageSummary;
}

/** Read the selected equation so it can be drawn. Reading costs like a review. */
export function postPlot(config: BackendConfig, image: Blob, subject: string): Promise<PlotResponse> {
  const body = new FormData();
  body.append("image", image, "selection.png");
  body.append("subject", subject);
  body.append("surfaces", "true"); // this version draws them; the server asks because older ones do not
  return call<PlotResponse>(config, "/api/plot", { method: "POST", body });
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  /** The question came with another selection of the page. */
  attached?: boolean;
}

/** One server-sent event of the chat: a piece of the answer, the closing summary, or a failure. */
export type ChatEvent =
  | { event: "delta"; data: { text: string } }
  | { event: "done"; data: { cost_usd: number; usage: UsageSummary } }
  | { event: "error"; data: { detail: string } };

/**
 * Split what has arrived of an event stream into whole events and the
 * unfinished remainder. Events end with a blank line; the network may cut the
 * text anywhere, so the remainder is kept and parsed again with the next chunk.
 */
export function parseSse(buffer: string): { events: ChatEvent[]; rest: string } {
  const blocks = buffer.split("\n\n");
  const rest = blocks.pop() ?? "";
  const events: ChatEvent[] = [];
  for (const block of blocks) {
    let event = "", data = "";
    for (const line of block.split("\n")) {
      if (line.startsWith("event: ")) event = line.slice(7);
      else if (line.startsWith("data: ")) data += line.slice(6);
    }
    if (!event || !data) continue;
    try {
      events.push({ event, data: JSON.parse(data) } as ChatEvent);
    } catch {
      // A malformed event is skipped rather than breaking the whole answer.
    }
  }
  return { events, rest };
}

/**
 * Ask the tutor about a review. `onText` is called with the answer so far each
 * time more of it arrives; the promise resolves with the whole answer and what
 * it cost once it is complete.
 */
export async function streamChat(
  config: BackendConfig,
  checkId: string,
  message: string,
  onText: (soFar: string) => void,
  /** Another selection of the page, for the tutor to look at with this question. */
  image?: Blob,
): Promise<{ answer: string; cost_usd: number; usage: UsageSummary }> {
  requireServer(config);
  if (!navigator.onLine) throw new Error("Sin conexión: el chat necesita internet.");
  const body = new FormData();
  body.append("message", message);
  if (image) body.append("image", image, "selection.png");
  body.append("effort", SPEEDS.find((s) => s.id === config.speed)?.effort ?? "high");
  let response: Response;
  try {
    response = await fetch(`${config.url}/api/checks/${encodeURIComponent(checkId)}/chat`, {
      method: "POST",
      body,
      headers: { Authorization: `Bearer ${config.token}` },
    });
  } catch {
    throw unreachable(null);
  }
  if (!response.ok || !response.body) {
    const detail = await response.json().then((b) => b.detail, () => null);
    if (response.status === 401) closed(config);
    if (response.status === CONSENT_NEEDED && (await askConsent())) return streamChat(config, checkId, message, onText, image);
    throw new Error(typeof detail === "string" ? detail : `El backend respondió con un error (${response.status}).`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", answer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const parsed = parseSse(done ? buffer + "\n\n" : buffer);
    buffer = parsed.rest;
    for (const item of parsed.events) {
      if (item.event === "delta") onText((answer += item.data.text));
      else if (item.event === "error") throw new Error(item.data.detail);
      else {
        noteCredits(item.data.usage?.credits);
        return { answer, ...item.data };
      }
    }
    if (done) throw new Error("La respuesta se interrumpió antes de terminar. Pregunta de nuevo.");
  }
}

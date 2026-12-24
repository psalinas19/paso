// "Write on one device, it's on the rest" (ADR 0016). While the app is on
// screen and there is a connection, it keeps asking: what changed here goes up
// a couple of seconds after the pen rests, what changed elsewhere comes down.
import { db } from "../db";
import { listNotebooks, loadConfig, type BackendConfig, type NotebookCard } from "../review/api";
import { shelve } from "./archive";
import { ignore, ignored, pullNotebook, syncedAt, uploadPending } from "./sync";

const EVERY = 2500;
/** With nothing happening on any device for a while, asking this often is enough. */
const IDLE_EVERY = 20_000;
const IDLE_AFTER = 5 * 60_000;
const RETRY = [15_000, 60_000, 5 * 60_000];

/** What the server has that is newer than here: notebooks to merge, and ones to list. */
export async function behind(cards: NotebookCard[]): Promise<{ newer: string[]; unknown: NotebookCard[] }> {
  const [notebooks, bases, subjects, semesters] = await Promise.all([db.notebooks.toArray(), db.bases.toArray(), db.subjects.toArray(), db.semesters.toArray()]);
  const archived = new Set(semesters.filter((s) => s.archived).map((s) => s.id));
  const still = new Set(subjects.filter((s) => archived.has(s.semester_id)).map((s) => s.id));
  const local = new Map(notebooks.map((n) => [n.id, n])), agreed = new Map(bases.map((b) => [b.notebook_id, b.rev]));
  const skip = new Set(ignored() ?? []);
  return {
    // One whose pages are not here is fetched whole when it is opened. An archived one is not written on.
    newer: cards.filter(({ id, rev = 0 }) => {
      const n = local.get(id);
      return n && !n.evicted && !still.has(n.subject_id) && rev !== (agreed.get(id) ?? 0);
    }).map((c) => c.id),
    unknown: cards.filter((c) => !local.has(c.id) && !skip.has(c.id)),
  };
}

/** One exchange both ways. Returns whether anything moved; throws if the server cannot be reached. */
export async function syncOnce(config: BackendConfig): Promise<boolean> {
  const { uploaded, error } = await uploadPending(config);
  const cards = await listNotebooks(config);
  if (!ignored()) {
    // First time on a device that already kept notebooks: what it lacks today it
    // deleted, or never had. Those stay under "Recuperar" instead of appearing.
    const known = new Set((await db.notebooks.toArray()).map((n) => n.id));
    ignore(Object.keys(syncedAt()).length ? cards.filter((c) => !known.has(c.id)).map((c) => c.id) : [], true);
  }
  const { newer, unknown } = await behind(cards);
  for (const card of unknown) await shelve(card);
  let problem = error;
  for (const id of newer) await pullNotebook(config, id).catch((e: Error) => (problem ||= e.message));
  if (problem) throw new Error(problem);
  return uploaded + newer.length + unknown.length > 0;
}

/** Keep going for as long as the app runs. Returns how to stop. */
export function startSync(): () => void {
  let timer = 0, running = false, failures = 0, active = Date.now(), stopped = false;
  const plan = (wait: number) => {
    clearTimeout(timer);
    if (!stopped) timer = window.setTimeout(run, wait);
  };
  const run = async () => {
    if (running) return;
    const config = loadConfig();
    // Off screen nothing is asked for: coming back starts it again.
    if (document.visibilityState === "hidden") return;
    if (!config.url || !config.token || !navigator.onLine) return plan(IDLE_EVERY);
    running = true;
    try {
      if (await syncOnce(config)) active = Date.now();
      failures = 0;
    } catch {
      failures += 1;
    }
    running = false;
    plan(failures ? RETRY[Math.min(failures, RETRY.length) - 1] : Date.now() - active > IDLE_AFTER ? IDLE_EVERY : EVERY);
  };
  const again = () => {
    failures = 0;
    active = Date.now();
    plan(0);
  };
  const visible = () => {
    if (document.visibilityState !== "hidden") return again();
    // Put away: what is written goes up now, there may be no later.
    void uploadPending(loadConfig(), Date.now() + 60_000);
  };
  const touched = () => (active = Date.now());
  document.addEventListener("visibilitychange", visible);
  document.addEventListener("pointerdown", touched, { capture: true, passive: true });
  window.addEventListener("online", again);
  plan(0);
  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", visible);
    document.removeEventListener("pointerdown", touched, { capture: true });
    window.removeEventListener("online", again);
  };
}

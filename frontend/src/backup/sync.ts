// Keeping every device and the server on the same notebook (SPEC 5, ADR 0016).
// In the background, and free: it never reaches the model. A notebook is
// "pending" from its first change here until the server has answered with the
// copy it now holds; it is "behind" when the server's revision is newer than
// the one this device last agreed on.
import Dexie from "dexie";
import { own } from "../account/space";
import { db, loadPages, type Notebook } from "../db";
import { collectNotebook, picturesOf, readCopy, type NotebookExport } from "../export/notebook";
import { ApiError, getAsset, getNotebook, putAsset, putNotebook, type BackendConfig, type NotebookCard } from "../review/api";
import { announce } from "./live";
import { baseOf, difference, matches, merge, type Copy } from "./merge";

const PENDING = own("backup-pending");
const SYNCED = own("backup-synced");
/** Fired on `window` whenever the backup state changes, so the library can show it. */
export const BACKUP_EVENT = "paso:backup";
/** Ink reaches IndexedDB a moment after the pen lifts; a notebook this fresh waits for the next round. */
const SETTLE_MS = 2000;

type Times = Record<string, number>;

function read(key: string): Times {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}

function write(key: string, value: Times) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the next change marks it again.
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(BACKUP_EVENT));
}

/** The notebook changed: its copy on the server is now behind. Cheap enough to call on every stroke. */
export function markPending(notebookId: string, now = Date.now()) {
  const pending = read(PENDING);
  pending[notebookId] = now;
  write(PENDING, pending);
}

/** When each notebook last reached the server, by id. */
export const syncedAt = (): Times => read(SYNCED);

/** The semester a notebook belongs to, by name: the server files it under that. */
async function semesterOf(notebook: Notebook): Promise<string> {
  const subject = await db.subjects.get(notebook.subject_id);
  const semester = subject && (await db.semesters.get(subject.semester_id));
  return semester?.name ?? "";
}

// One exchange with the server at a time. An upload, a merge and an archive that
// overlap would each see half of what the other is doing.
let last: Promise<unknown> = Promise.resolve();
export function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = last.then(work, work);
  last = mine.catch(() => {});
  return mine;
}

/**
 * Upload one notebook and check the server kept all of it, merging first if
 * another device wrote on it. Throws with a message in Spanish if it could
 * not; the notebook then stays pending.
 */
export const uploadNotebook = (config: BackendConfig, notebookId: string): Promise<NotebookCard> => inTurn(() => upload(config, notebookId));

async function upload(config: BackendConfig, notebookId: string): Promise<NotebookCard> {
  // Each round that loses the race to another device merges and tries again.
  for (let round = 0; ; round++) {
    const marked = read(PENDING)[notebookId];
    const exported = await collectNotebook(notebookId).catch(() => {
      throw new Error("Ese cuaderno ya no existe.");
    });
    // Its pages are on the server, not here: uploading now would replace them with nothing.
    if (exported.notebook.evicted) throw new Error("Ese cuaderno está archivado: su copia buena es la del servidor.");
    // The pictures first: the server never holds a page whose picture it lacks.
    for (const id of picturesOf(exported.pages)) await uploadAsset(config, id);
    const strokes = exported.pages.reduce((sum, page) => sum + page.strokes.length, 0);
    let card: NotebookCard;
    try {
      card = await putNotebook(config, notebookId, await semesterOf(exported.notebook), exported, (await db.bases.get(notebookId))?.rev ?? 0);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409) || round >= 4) throw error;
      await pull(config, notebookId);
      continue;
    }
    if (card.pages !== exported.pages.length || card.strokes !== strokes) {
      throw new Error("El servidor no guardó el cuaderno completo. Inténtalo de nuevo.");
    }
    await db.bases.put(baseOf(notebookId, card.rev ?? 0, copyOf(exported)));
    const pending = read(PENDING);
    // Changed again while it was on its way: still pending, for the next round.
    if (pending[notebookId] === marked) {
      delete pending[notebookId];
      write(PENDING, pending);
    }
    write(SYNCED, { ...read(SYNCED), [notebookId]: Date.now() });
    return card;
  }
}

const copyOf = (data: NotebookExport): Copy => ({ title: data.notebook.title, pages: data.pages });

async function uploadAsset(config: BackendConfig, id: string) {
  const asset = await db.assets.get(id);
  if (!asset || asset.uploaded) return;
  await putAsset(config, asset.id, asset.data, asset.type);
  await db.assets.update(asset.id, { uploaded: true });
}

/** Bring the pictures of a notebook, of its pages and its photos, that are not here yet. One that fails is asked for again next time. */
export async function fetchAssets(config: BackendConfig, notebookId: string) {
  for (const asset_id of picturesOf((await collectNotebook(notebookId)).pages)) {
    if (await db.assets.get(asset_id)) continue;
    try {
      await db.assets.put({ id: asset_id, ...(await getAsset(config, asset_id)), uploaded: true });
      announce(notebookId, { assets: [asset_id] });
    } catch {
      // The page shows its ink meanwhile.
    }
  }
}

/** Bring what other devices did to a notebook and put it together with what was done here. */
export const pullNotebook = (config: BackendConfig, notebookId: string) => inTurn(() => pull(config, notebookId));

async function pull(config: BackendConfig, notebookId: string): Promise<void> {
  const there = readCopy(await getNotebook(config, notebookId), notebookId);
  const change = await db.transaction("rw", [db.notebooks, db.subjects, db.pages, db.strokes, db.cells, db.bases], async () => {
    // Read inside the transaction: a stroke finished during the download counts.
    const here = await collectNotebook(notebookId);
    if (here.notebook.evicted) return null;
    const now = copyOf(here), base = await db.bases.get(notebookId);
    // An older revision than the one agreed on: the server was restored from a
    // backup. What it lacks was not deleted by anyone, so nothing is taken away.
    const merged = merge(base && base.rev <= there.rev ? base : undefined, now, there);
    const change = difference(now, merged);
    await db.strokes.bulkDelete(change.goneStrokes);
    await db.cells.bulkDelete(change.goneCells);
    await db.pages.bulkDelete(change.gonePages);
    if (change.pages) await db.pages.bulkPut(change.pages);
    await db.strokes.bulkPut(change.strokes);
    await db.cells.bulkPut(change.cells);
    if (merged.title !== now.title) await db.notebooks.update(notebookId, { title: merged.title });
    const agreed = baseOf(notebookId, there.rev, there);
    await db.bases.put(agreed);
    return { ...change, ahead: !matches(agreed, merged) };
  });
  if (!change) return;
  announce(notebookId, change);
  // What only this device had still has to go up.
  if (change.ahead) markPending(notebookId);
  else write(SYNCED, { ...read(SYNCED), [notebookId]: Date.now() });
  await fetchAssets(config, notebookId);
}

/** Notebooks whose copy on the server is missing or behind. Archived ones are never among them. */
export async function pendingNotebooks(): Promise<Notebook[]> {
  const pending = read(PENDING), synced = read(SYNCED);
  const found: Notebook[] = [];
  for (const n of await db.notebooks.toArray()) {
    if (n.evicted) continue;
    // One never written on has nothing worth keeping yet, and neither does the example.
    if (n.id in pending || (!(n.id in synced) && !n.example && (await hasInk(n.id)))) found.push(n);
  }
  return found;
}

/**
 * Upload everything that is pending. A notebook the server refuses does not
 * keep the others waiting; with no server at all it stops, since the rest
 * would fail the same way. Returns how many went up and the first problem.
 */
export async function uploadPending(config: BackendConfig, now = Date.now()): Promise<{ uploaded: number; error: string }> {
  const pending = read(PENDING);
  let uploaded = 0, error = "";
  for (const notebook of await pendingNotebooks()) {
    if (now - (pending[notebook.id] ?? 0) < SETTLE_MS) continue;
    try {
      await uploadNotebook(config, notebook.id);
      uploaded += 1;
    } catch (failure) {
      error ||= (failure as Error).message;
      if (!(failure instanceof ApiError) || failure.status === 401) break;
    }
  }
  return { uploaded, error };
}

async function hasInk(notebookId: string): Promise<boolean> {
  for (const page of await loadPages(notebookId)) {
    if (page.asset_id) return true;
    if (await db.strokes.where("[page_id+created_at]").between([page.id, Dexie.minKey], [page.id, Dexie.maxKey]).first()) return true;
  }
  return false;
}

/** Forget a notebook that no longer exists here. */
export function forget(notebookId: string) {
  ignore([notebookId], true);
  for (const key of [PENDING, SYNCED]) {
    const times = read(key);
    if (notebookId in times) {
      delete times[notebookId];
      write(key, times);
    }
  }
}

const IGNORED = own("sync-ignored");

/** Notebooks of the server this device does not want: deleted here, or there from before it kept up with other devices. */
export const ignored = (): string[] | null => {
  try {
    const saved = JSON.parse(localStorage.getItem(IGNORED) ?? "null");
    return Array.isArray(saved) ? saved : null;
  } catch {
    return null;
  }
};

export function ignore(ids: string[], on: boolean) {
  const now = new Set(ignored() ?? []);
  for (const id of ids) on ? now.add(id) : now.delete(id);
  try {
    localStorage.setItem(IGNORED, JSON.stringify([...now]));
  } catch {
    // Storage blocked: at worst a deleted notebook is listed again, still on the server.
  }
}

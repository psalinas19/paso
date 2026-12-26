// Everything that creates, renames, reorders or deletes library data.
// Deletes cascade inside one transaction: either all of it goes or none.
import Dexie from "dexie";
import { announce } from "../backup/live";
import { forget, markPending } from "../backup/sync";
import { db, loadPages, type Cell, type Notebook, type Page } from "../db";
import { writingPrefs } from "../canvas/prefs";
import { freeColor, slugify } from "./names";

export const TEMPLATES = [
  { id: "generic", name: "Genérica" },
  { id: "ed", name: "Ecuaciones Diferenciales" },
  { id: "circuitos1", name: "Circuitos Eléctricos I" },
  { id: "dinamica", name: "Dinámica" },
  { id: "metodos", name: "Métodos Numéricos" },
];

const strokesOf = (pageId: string) =>
  db.strokes.where("[page_id+created_at]").between([pageId, Dexie.minKey], [pageId, Dexie.maxKey]);

const notebooksOf = (subjectId: string) =>
  db.notebooks.where("[subject_id+position]").between([subjectId, Dexie.minKey], [subjectId, Dexie.maxKey]);

export async function createSemester(name: string): Promise<string> {
  const id = crypto.randomUUID();
  await db.semesters.add({ id, name, archived: false });
  return id;
}

/** A new notebook starts with one page, so it can be written on at once. */
export function createNotebook(subjectId: string, title: string): Promise<string> {
  return db.transaction("rw", db.notebooks, db.pages, async () => {
    const last = await notebooksOf(subjectId).last();
    const notebook: Notebook = { id: crypto.randomUUID(), subject_id: subjectId, title, position: (last?.position ?? -1) + 1 };
    await db.notebooks.add(notebook);
    await db.pages.add({ id: crypto.randomUUID(), notebook_id: notebook.id, position: 0, background: writingPrefs().background });
    return notebook.id;
  });
}

/** A new subject starts with a "General" notebook. */
export function createSubject(semesterId: string, name: string, template: string): Promise<string> {
  return db.transaction("rw", db.subjects, db.notebooks, db.pages, async () => {
    const id = crypto.randomUUID();
    const color = freeColor(await db.subjects.where("semester_id").equals(semesterId).toArray());
    await db.subjects.add({ id, semester_id: semesterId, name, slug: slugify(name), template, tags: [], color });
    await createNotebook(id, "General");
    return id;
  });
}

export async function rename(kind: "semester" | "subject" | "notebook", id: string, name: string) {
  if (kind === "semester") await db.semesters.update(id, { name });
  else if (kind === "subject") await db.subjects.update(id, { name, slug: slugify(name) });
  else await db.notebooks.update(id, { title: name });
  // The server files each notebook under these three names.
  const subjects = kind === "semester" ? await db.subjects.where("semester_id").equals(id).primaryKeys() : [id];
  const notebooks = kind === "notebook" ? [id] : await db.notebooks.filter((n) => subjects.includes(n.subject_id)).primaryKeys();
  for (const notebook of notebooks) markPending(notebook);
}

/** Change how the notebooks of a subject are read and checked from now on. Saved reviews stay as they are. */
export function setTemplate(subjectId: string, template: string) {
  return db.subjects.update(subjectId, { template });
}

export function setColor(subjectId: string, color: number) {
  return db.subjects.update(subjectId, { color });
}

/** File a notebook under another subject, after the ones it has. */
export async function fileNotebook(id: string, subjectId: string) {
  await db.transaction("rw", db.notebooks, async () => {
    const last = await notebooksOf(subjectId).last();
    await db.notebooks.update(id, { subject_id: subjectId, position: (last?.position ?? -1) + 1 });
  });
  markPending(id); // the server files it by the name of its subject
}

/** Everything that belongs to a notebook and means nothing without it. */
const NOTEBOOK_TABLES = [db.notebooks, db.pages, db.strokes, db.reviews, db.queue, db.plots, db.practice, db.cells, db.assets, db.bases];

const dropPictures = async (cells: Cell[]) => db.assets.bulkDelete(cells.flatMap((c) => c.picture?.asset_id ?? []));

async function removeNotebook(id: string) {
  await dropPictures(await db.cells.where("notebook_id").equals(id).toArray());
  for (const page of await loadPages(id)) {
    await strokesOf(page.id).delete();
    if (page.asset_id) await db.assets.delete(page.asset_id);
    await db.pages.delete(page.id);
  }
  // This iPad's copies: the reviews themselves stay on the server, where the search still finds them.
  for (const table of [db.reviews, db.queue, db.plots, db.practice, db.cells, db.bases]) await table.where("notebook_id").equals(id).delete();
  await db.notebooks.delete(id);
  forget(id);
}

async function removeSubject(id: string) {
  for (const notebook of await notebooksOf(id).toArray()) await removeNotebook(notebook.id);
  await db.subjects.delete(id);
}

export function deleteNotebook(id: string) {
  return db.transaction("rw", NOTEBOOK_TABLES, () => removeNotebook(id));
}

export function deleteSubject(id: string) {
  return db.transaction("rw", [db.subjects, ...NOTEBOOK_TABLES], () => removeSubject(id));
}

export function deleteSemester(id: string) {
  return db.transaction("rw", [db.semesters, db.subjects, ...NOTEBOOK_TABLES], async () => {
    for (const subject of await db.subjects.where("semester_id").equals(id).toArray()) await removeSubject(subject.id);
    await db.semesters.delete(id);
  });
}

/** Swap a notebook with its neighbour above (-1) or below (+1). */
export function moveNotebook(id: string, direction: -1 | 1) {
  return db.transaction("rw", db.notebooks, async () => {
    const notebook = await db.notebooks.get(id);
    if (!notebook) return;
    const all = await notebooksOf(notebook.subject_id).toArray();
    const other = all[all.findIndex((n) => n.id === id) + direction];
    if (!other) return;
    await db.notebooks.update(id, { position: other.position });
    await db.notebooks.update(other.id, { position: notebook.position });
  });
}

/** Tell every surface showing the notebook which pages it has now. */
async function announcePages(notebookId: string, gonePages: string[] = []) {
  announce(notebookId, { pages: await loadPages(notebookId), gonePages });
  markPending(notebookId);
}

/** Swap a page with its neighbour above (-1) or below (+1). */
export async function movePage(id: string, direction: -1 | 1) {
  const moved = await db.transaction("rw", db.pages, async () => {
    const page = await db.pages.get(id);
    if (!page) return;
    const all = await loadPages(page.notebook_id);
    const other = all[all.findIndex((p) => p.id === id) + direction];
    if (!other) return;
    await db.pages.update(id, { position: other.position });
    await db.pages.update(other.id, { position: page.position });
    return page.notebook_id;
  });
  if (moved) await announcePages(moved);
}

/**
 * Delete a page with everything on it. A notebook never ends up with no
 * pages: the last one is replaced by a blank one.
 */
export async function deletePage(id: string) {
  const from = await db.transaction("rw", db.pages, db.strokes, db.cells, db.assets, async () => {
    const page: Page | undefined = await db.pages.get(id);
    if (!page) return;
    if ((await loadPages(page.notebook_id)).length === 1) {
      await db.pages.add({ id: crypto.randomUUID(), notebook_id: page.notebook_id, position: page.position, background: page.background });
    }
    await strokesOf(id).delete();
    await dropPictures(await db.cells.where("page_id").equals(id).toArray());
    await db.cells.where("page_id").equals(id).delete();
    if (page.asset_id) await db.assets.delete(page.asset_id);
    await db.pages.delete(id);
    return page.notebook_id;
  });
  if (from) await announcePages(from, [id]);
}

/**
 * Pictures no page and no photo uses any more: those of photos that were
 * deleted. Not done when a photo goes, because undoing brings it back; only when
 * the app starts, when there is nothing to undo.
 */
export function sweepPictures(): Promise<void> {
  return db.transaction("rw", db.pages, db.cells, db.assets, async () => {
    const used = new Set<unknown>();
    await db.pages.each((p) => void used.add(p.asset_id));
    await db.cells.each((c) => void used.add(c.picture?.asset_id));
    await db.assets.bulkDelete((await db.assets.toCollection().primaryKeys()).filter((id) => !used.has(id)));
  });
}

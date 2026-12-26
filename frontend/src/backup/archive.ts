// Archiving a semester (SPEC 5): its notebooks are confirmed on the server and
// then leave the iPad. They stay in the library, open on demand and read-only.
// The rule everything here follows: nothing is deleted from the iPad until the
// server has answered that it holds all of it.
import Dexie from "dexie";
import { db, type Notebook } from "../db";
import { collectNotebook, picturesOf, restoreNotebook } from "../export/notebook";
import { slugify } from "../library/names";
import { toReview } from "../review/queue";
import { boxOf, unionBox } from "../strokes/geometry";
import { getNotebook, getNotebookChecks, listNotebooks, type BackendConfig, type NotebookCard } from "../review/api";
import { matches } from "./merge";
import { fetchAssets, ignore, inTurn, uploadNotebook } from "./sync";

async function notebooksOf(semesterId: string): Promise<Notebook[]> {
  const subjects = await db.subjects.where("semester_id").equals(semesterId).toArray();
  const ids = new Set(subjects.map((s) => s.id));
  return (await db.notebooks.toArray()).filter((n) => ids.has(n.subject_id));
}

/**
 * Remove a notebook's pages and ink from this iPad. The notebook stays listed,
 * marked as on the server. Checked again in the same step that deletes: if
 * something was written after the server confirmed its copy, nothing goes.
 */
async function evict(notebookIds: string[], also?: () => Promise<unknown>): Promise<void> {
  await db.transaction("rw", [db.semesters, db.subjects, db.notebooks, db.pages, db.strokes, db.cells, db.assets, db.bases], async () => {
    for (const id of notebookIds) {
      const { notebook, pages } = await collectNotebook(id);
      const base = await db.bases.get(id);
      if (!base || !matches(base, { title: base.title, pages })) {
        throw new Error(`Escribiste en «${notebook.title}» mientras se guardaba, así que no quité nada de este equipo. Inténtalo de nuevo.`);
      }
      for (const { page } of pages) {
        await db.strokes.where("[page_id+created_at]").between([page.id, Dexie.minKey], [page.id, Dexie.maxKey]).delete();
        await db.pages.delete(page.id);
      }
      for (const picture of picturesOf(pages)) if ((await db.assets.get(picture))?.uploaded) await db.assets.delete(picture);
      await db.cells.where("notebook_id").equals(id).delete();
      await db.bases.delete(id);
      await db.notebooks.update(id, { evicted: true });
    }
    await also?.();
  });
}

/**
 * Archive a semester: upload every notebook, and only when all of them are
 * confirmed, take them off the iPad. If one upload fails, nothing is removed.
 * `onProgress` hears "2 de 5" as it goes.
 */
export async function archiveSemester(config: BackendConfig, semesterId: string, onProgress?: (done: number, total: number) => void): Promise<number> {
  const here = (await notebooksOf(semesterId)).filter((n) => !n.evicted);
  let done = 0;
  for (const notebook of here) {
    await uploadNotebook(config, notebook.id); // throws unless the server kept all of it
    onProgress?.(++done, here.length);
  }
  await inTurn(() => evict(here.map((n) => n.id), () => db.semesters.update(semesterId, { archived: true })));
  return here.length;
}

/** Bring an archived notebook's pages back from the server, exactly as they were. */
export async function downloadNotebook(config: BackendConfig, notebookId: string): Promise<void> {
  await inTurn(async () => restoreNotebook(await getNotebook(config, notebookId), notebookId));
  await fetchAssets(config, notebookId);
}

/** Make a semester current again: every notebook comes back and can be written on. */
export async function unarchiveSemester(config: BackendConfig, semesterId: string, onProgress?: (done: number, total: number) => void): Promise<void> {
  const away = (await notebooksOf(semesterId)).filter((n) => n.evicted);
  let done = 0;
  for (const notebook of away) {
    await downloadNotebook(config, notebook.id);
    onProgress?.(++done, away.length);
  }
  await db.semesters.update(semesterId, { archived: false });
}

/**
 * Free the space of archived notebooks that were downloaded to read. They are
 * read-only, so the server's copy is current; still, each one is checked
 * against the server's list before it goes, and one that is not there stays.
 */
export async function freeSemester(config: BackendConfig, semesterId: string): Promise<{ freed: number; kept: number }> {
  const downloaded = (await notebooksOf(semesterId)).filter((n) => !n.evicted);
  const onServer = new Map((await listNotebooks(config)).map((card) => [card.id, card]));
  let freed = 0;
  for (const { id } of downloaded) {
    const card = onServer.get(id), base = await db.bases.get(id);
    // Same revision there as here, and nothing changed here since.
    if (!card || (card.rev ?? 0) !== base?.rev) continue;
    await inTurn(() => evict([id])).then(() => (freed += 1), () => {});
  }
  return { freed, kept: downloaded.length - freed };
}

/** Notebooks the server holds that this iPad does not know: what a new or wiped iPad can recover. */
export async function recoverable(config: BackendConfig): Promise<NotebookCard[]> {
  const known = new Set((await db.notebooks.toArray()).map((n) => n.id));
  return (await listNotebooks(config)).filter((card) => !known.has(card.id));
}

/**
 * List a notebook the server holds and this device does not, in a semester and
 * a subject with the names the server filed it under (created if missing).
 * Its pages stay on the server until it is opened.
 */
export async function shelve(card: NotebookCard): Promise<void> {
  const semesterName = card.semester_name || "Recuperado", subjectName = card.subject_name || "Recuperado";
  await db.transaction("rw", db.semesters, db.subjects, db.notebooks, async () => {
    if (await db.notebooks.get(card.id)) return;
    let semester = (await db.semesters.toArray()).find((s) => s.name === semesterName && !s.archived);
    if (!semester) {
      semester = { id: crypto.randomUUID(), name: semesterName, archived: false };
      await db.semesters.add(semester);
    }
    let subject = (await db.subjects.where("semester_id").equals(semester.id).toArray()).find((s) => s.name === subjectName);
    if (!subject) {
      subject = { id: crypto.randomUUID(), semester_id: semester.id, name: subjectName, slug: slugify(subjectName), template: "generic", tags: [] };
      await db.subjects.add(subject);
    }
    const siblings = await db.notebooks.where("[subject_id+position]").between([subject.id, Dexie.minKey], [subject.id, Dexie.maxKey]).toArray();
    // Listed as "on the server" until its pages land, so a failed download leaves no empty notebook that could be uploaded.
    await db.notebooks.put({ id: card.id, subject_id: subject.id, title: card.title, position: (siblings.at(-1)?.position ?? -1) + 1, evicted: true });
  });
}

/**
 * Bring a notebook that is only on the server to this device: its pages with
 * the same ids they always had, and its reviews, marks and chats included.
 * `reviews` is null when the notebook came but they could not.
 */
export async function recoverNotebook(config: BackendConfig, card: Pick<NotebookCard, "id"> & Partial<NotebookCard>): Promise<{ id: string; reviews: number | null }> {
  ignore([card.id], false); // wanted again, if it had been deleted here
  if (card.title !== undefined) await shelve(card as NotebookCard);
  const data = (await getNotebook(config, card.id)) as { subject?: { template?: string } | null } | null;
  await inTurn(() => restoreNotebook(data, card.id));
  // How its subject is read travels in the notebook, not in the list it was shelved from.
  const notebook = await db.notebooks.get(card.id), subject = notebook && (await db.subjects.get(notebook.subject_id));
  if (subject?.template === "generic" && typeof data?.subject?.template === "string") await db.subjects.update(subject.id, { template: data.subject.template });
  await fetchAssets(config, card.id);
  return { id: card.id, reviews: await recoverReviews(config, card.id).catch(() => null) };
}

/** Bring back the reviews made on a notebook's pages. One already here is newer than the server's: it stays. */
export async function recoverReviews(config: BackendConfig, notebookId: string): Promise<number> {
  const stored = await getNotebookChecks(config, notebookId);
  let brought = 0;
  for (const { check, page_id, strokes, created_at, chat } of stored) {
    if (await db.reviews.get(check.id)) continue;
    const box = unionBox(strokes.map((s) => boxOf(s.points, s.size / 2)));
    await db.reviews.put({
      ...toReview(check, { notebookId, pageId: page_id, box, strokes }),
      created_at: Date.parse(created_at) || Date.now(),
      corrected: check.corrected ?? [],
      hint: check.hint ?? null,
      explanation: check.explanation ?? null,
      solution: check.solution ?? null,
      chat,
    });
    brought += 1;
  }
  return brought;
}

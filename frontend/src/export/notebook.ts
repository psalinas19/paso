// Export a notebook (or some of its pages) to open formats: JSON and vector PDF.
// Both work offline: everything comes from IndexedDB and the PDF library is part
// of the precached app.
import Dexie from "dexie";
import { db, isPhoto, loadPages, loadStrokes, type Asset, type Cell, type Notebook, type Page, type Photo, type Picture, type Subject } from "../db";
import { BACKGROUND_COLOR, BACKGROUND_LINE_WIDTH, backgroundLines, PAGE_H, PAGE_W } from "../canvas/view";
import { layered } from "../canvas/photos";
import { baseOf } from "../backup/merge";
import { STROKE_FORMAT_VERSION, type Point, type Stroke } from "../strokes/format";
import { outlinePoints, quadSegments } from "../strokes/outline";

export const EXPORT_FORMAT_VERSION = 1;

export interface ExportedPage {
  page: Page;
  strokes: Stroke[];
  /** Python cells and photos on the page. Left out when there are none. */
  cells?: Cell[];
}

export interface NotebookExport {
  format: "paso-notebook";
  format_version: typeof EXPORT_FORMAT_VERSION;
  exported_at: string;
  subject: Pick<Subject, "name" | "slug" | "template" | "tags"> | null;
  notebook: Notebook;
  pages: ExportedPage[];
  /** Revision on the server this copy is. Only in what the server returns. */
  rev?: number;
  /** Pictures of imported pages and photos, as data URLs. Only in a file saved by hand: the server keeps them apart. */
  assets?: Record<string, string>;
}

/** The notebook as it is right now, all read at one moment: never half of one state and half of the next. */
export function collectNotebook(notebookId: string): Promise<NotebookExport> {
  return db.transaction("r", [db.notebooks, db.subjects, db.pages, db.strokes, db.cells], async () => {
    const notebook = await db.notebooks.get(notebookId);
    if (!notebook) throw new Error("notebook not found");
    const subject = await db.subjects.get(notebook.subject_id);
    const pages = await loadPages(notebookId);
    const cells = await db.cells.where("notebook_id").equals(notebookId).toArray();
    return {
      format: "paso-notebook",
      format_version: EXPORT_FORMAT_VERSION,
      exported_at: new Date().toISOString(),
      subject: subject ? { name: subject.name, slug: subject.slug, template: subject.template, tags: subject.tags } : null,
      notebook,
      pages: await Promise.all(pages.map(async (page) => {
        const here = cells.filter((c) => c.page_id === page.id).sort((a, b) => a.id.localeCompare(b.id));
        return { page, strokes: await loadStrokes(page.id), ...(here.length ? { cells: here } : {}) };
      })),
    } satisfies NotebookExport;
  });
}

/** Every picture some pages use, once each: what they are written on and the photos put on them. */
export const picturesOf = (pages: ExportedPage[]): string[] => [
  ...new Set(pages.flatMap(({ page, cells = [] }) => [page.asset_id, ...cells.map((c) => c.picture?.asset_id)]).filter((id) => id !== undefined)),
];

/** The same with the pictures of its imported pages and its photos inside, so the file stands on its own. */
export async function backupFile(notebookId: string): Promise<NotebookExport> {
  const data = await collectNotebook(notebookId);
  const assets: Record<string, string> = {};
  for (const id of picturesOf(data.pages)) {
    const asset = await db.assets.get(id);
    if (asset) assets[asset.id] = toDataUrl(asset);
  }
  return Object.keys(assets).length ? { ...data, assets } : data;
}

export function toDataUrl(asset: Pick<Asset, "type" | "data">): string {
  const bytes = new Uint8Array(asset.data);
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${asset.type};base64,${btoa(text)}`;
}

function fromDataUrl(url: unknown): Pick<Asset, "type" | "data"> | null {
  const found = typeof url === "string" ? /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(url) : null;
  if (!found) return null;
  return { type: found[1], data: Uint8Array.from(atob(found[2]), (c) => c.charCodeAt(0)).buffer };
}

/** What a page of a file says beyond its background, if it is sound. */
function extrasOf(raw: Page): Partial<Page> {
  return {
    ...(typeof raw.asset_id === "string" && raw.asset_id ? { asset_id: raw.asset_id } : {}),
    ...(typeof raw.text === "string" && raw.text ? { text: raw.text } : {}),
  };
}

function readPicture(raw: Partial<Picture> | undefined): Picture | null {
  if (!raw || typeof raw.asset_id !== "string" || !raw.asset_id || !isNumber(raw.h) || raw.h <= 0) return null;
  const crop = Array.isArray(raw.crop) && raw.crop.length === 4 && raw.crop.every(isNumber) && raw.crop[2] > 0 && raw.crop[3] > 0 ? raw.crop : null;
  return { asset_id: raw.asset_id, h: raw.h, crop: crop ?? [0, 0, 1, 1], angle: isNumber(raw.angle) ? raw.angle : 0, z: isNumber(raw.z) ? raw.z : 0, ...(isNumber(raw.over) ? { over: raw.over } : {}) };
}

/** The cells of a page of a file. One that cannot be read is left out: it is not ink. */
export function readCells(raw: unknown, notebookId: string, pageId: string, keepId = false): Cell[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c: Partial<Cell> | null) => {
    if (!c || typeof c.code !== "string" || ![c.x, c.y, c.w].every(isNumber)) return [];
    const picture = c.picture === undefined ? undefined : readPicture(c.picture);
    if (picture === null || c.w! <= 0) return [];
    const images = Array.isArray(c.output?.images) ? c.output.images.filter((i) => typeof i === "string" && i.startsWith("data:image/png;base64,")) : [];
    return [{
      id: keepId && typeof c.id === "string" && c.id ? c.id : crypto.randomUUID(),
      notebook_id: notebookId, page_id: pageId, x: c.x!, y: c.y!, w: c.w!, code: c.code,
      output: c.output && typeof c.output.text === "string" ? { ok: !!c.output.ok, text: c.output.text, images } : null,
      updated_at: isNumber(c.updated_at) ? c.updated_at : 0,
      ...(picture ? { picture } : {}),
    }];
  });
}

/** Why a file could not be imported. The message is shown to the user, in Spanish. */
export class ImportError extends Error {}

const BACKGROUNDS: Page["background"][] = ["grid", "ruled", "blank"];
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function readStroke(raw: unknown, pageId: string, where: string, keepId = false): Stroke {
  const s = raw as Partial<Stroke> | null;
  if (!s || typeof s !== "object") throw new ImportError(`${where}: hay un trazo que no se puede leer.`);
  if (s.format_version !== STROKE_FORMAT_VERSION) {
    throw new ImportError(`${where}: los trazos son de un formato (versión ${String(s.format_version)}) que esta versión de la app no conoce.`);
  }
  const points = Array.isArray(s.points) ? s.points : [];
  const valid =
    (s.tool === "pen" || s.tool === "highlighter") && typeof s.color === "string" && isNumber(s.size) && isNumber(s.created_at) &&
    points.length > 0 && points.every((p) => Array.isArray(p) && p.length === 3 && p.every(isNumber));
  if (!valid) throw new ImportError(`${where}: hay un trazo dañado.`);
  return {
    format_version: STROKE_FORMAT_VERSION,
    // A restore keeps the id: the marks of a review point at strokes by id.
    id: keepId && typeof s.id === "string" && s.id ? s.id : crypto.randomUUID(),
    page_id: pageId,
    tool: s.tool!,
    color: s.color!,
    size: s.size!,
    points: points.map((p): Point => [p[0], p[1], p[2]]),
    created_at: s.created_at!,
  };
}

/**
 * Restore a `.paso.json` backup as a **new** notebook inside `subjectId`.
 *
 * Every id is minted fresh, so importing never overwrites anything: bringing
 * the same file in twice gives two notebooks. The whole file is checked before
 * the first write, and the write is one transaction: all of it lands or none.
 */
export async function importNotebook(data: unknown, subjectId: string): Promise<string> {
  const file = data as Partial<NotebookExport> | null;
  if (!file || typeof file !== "object" || file.format !== "paso-notebook") {
    throw new ImportError("Ese archivo no es un respaldo de cuaderno de Write.");
  }
  if (file.format_version !== EXPORT_FORMAT_VERSION) {
    throw new ImportError(`El respaldo es de un formato (versión ${String(file.format_version)}) que esta versión de la app no conoce.`);
  }
  if (!Array.isArray(file.pages)) throw new ImportError("El respaldo no trae páginas.");

  const notebookId = crypto.randomUUID();
  const pages: Page[] = [];
  const strokes: Stroke[] = [];
  const cells: Cell[] = [];
  const assets: Asset[] = [];
  const renamed = new Map<string, string | undefined>();
  /** A picture of the file under an id of its own here; undefined if the file does not bring it. */
  const adopt = (id: string) => {
    if (!renamed.has(id)) {
      const picture = fromDataUrl(file.assets?.[id]), fresh = crypto.randomUUID();
      if (picture) assets.push({ id: fresh, ...picture });
      renamed.set(id, picture ? fresh : undefined);
    }
    return renamed.get(id);
  };
  file.pages.forEach((entry, index) => {
    const where = `Página ${index + 1}`;
    const background = entry?.page?.background;
    if (!entry || !Array.isArray(entry.strokes) || !BACKGROUNDS.includes(background)) {
      throw new ImportError(`${where}: no se puede leer.`);
    }
    // The order of the file is the order of the notebook, whatever positions it carried.
    const { asset_id, ...extras } = extrasOf(entry.page);
    const page: Page = { id: crypto.randomUUID(), notebook_id: notebookId, position: index, background, ...extras };
    const picture = asset_id && adopt(asset_id);
    if (picture) page.asset_id = picture;
    pages.push(page);
    for (const cell of readCells(entry.cells, notebookId, page.id)) {
      if (!cell.picture) cells.push(cell);
      else {
        const own = adopt(cell.picture.asset_id);
        if (own) cells.push({ ...cell, picture: { ...cell.picture, asset_id: own } }); // a photo with no picture is nothing
      }
    }
    for (const raw of entry.strokes) strokes.push(readStroke(raw, page.id, where));
  });
  if (!pages.length) pages.push({ id: crypto.randomUUID(), notebook_id: notebookId, position: 0, background: "grid" });

  const wanted = typeof file.notebook?.title === "string" && file.notebook.title.trim() ? file.notebook.title.trim() : "Cuaderno importado";
  await addNotebook(subjectId, { id: notebookId, title: wanted }, { pages, strokes, cells, assets });
  return notebookId;
}

/** File a new notebook under a subject, with a title none of its neighbours has. All of it lands or none. */
export function addNotebook(
  subjectId: string,
  notebook: { id: string; title: string },
  content: { pages: Page[]; strokes?: Stroke[]; cells?: Cell[]; assets?: Asset[] },
) {
  return db.transaction("rw", [db.subjects, db.notebooks, db.pages, db.strokes, db.cells, db.assets], async () => {
    if (!(await db.subjects.get(subjectId))) throw new ImportError("La materia donde ibas a importar ya no existe.");
    const siblings = await db.notebooks.where("[subject_id+position]").between([subjectId, Dexie.minKey], [subjectId, Dexie.maxKey]).toArray();
    const taken = new Set(siblings.map((n) => n.title));
    let title = notebook.title;
    for (let n = 2; taken.has(title); n++) title = `${notebook.title} (importado${n > 2 ? ` ${n - 1}` : ""})`;
    const position = siblings.length ? siblings[siblings.length - 1].position + 1 : 0;
    await db.notebooks.add({ id: notebook.id, subject_id: subjectId, title, position });
    await db.pages.bulkAdd(content.pages);
    await db.strokes.bulkAdd(content.strokes ?? []);
    await db.cells.bulkAdd(content.cells ?? []);
    await db.assets.bulkAdd(content.assets ?? []);
  });
}

/** A copy the server returned, checked whole: every id it carries is kept. Throws in Spanish if it is not sound. */
export function readCopy(data: unknown, notebookId: string): { title: string; rev: number; pages: ExportedPage[] } {
  const file = data as Partial<NotebookExport> | null;
  if (!file || typeof file !== "object" || file.format !== "paso-notebook" || !Array.isArray(file.pages)) {
    throw new ImportError("Lo que devolvió el servidor no es un respaldo de cuaderno de Write.");
  }
  if (file.format_version !== EXPORT_FORMAT_VERSION) {
    throw new ImportError(`El respaldo es de un formato (versión ${String(file.format_version)}) que esta versión de la app no conoce.`);
  }
  if (file.notebook?.id !== notebookId) throw new ImportError("El respaldo del servidor es de otro cuaderno.");
  const pages = file.pages.map((entry, index): ExportedPage => {
    const where = `Página ${index + 1}`;
    const id = entry?.page?.id, background = entry?.page?.background;
    if (!entry || typeof id !== "string" || !id || !Array.isArray(entry.strokes) || !BACKGROUNDS.includes(background)) {
      throw new ImportError(`${where}: no se puede leer.`);
    }
    const cells = readCells(entry.cells, notebookId, id, true);
    return {
      page: { id, notebook_id: notebookId, position: isNumber(entry.page.position) ? entry.page.position : index, background, ...extrasOf(entry.page) },
      strokes: entry.strokes.map((raw) => readStroke(raw, id, where, true)),
      ...(cells.length ? { cells } : {}),
    };
  });
  // The order of the file is the order of the notebook, whatever positions it carried.
  if (pages.some((p, i) => i > 0 && p.page.position <= pages[i - 1].page.position)) pages.forEach((p, i) => (p.page.position = i));
  if (!pages.length) pages.push({ page: { id: crypto.randomUUID(), notebook_id: notebookId, position: 0, background: "grid" }, strokes: [] });
  return { title: typeof file.notebook.title === "string" ? file.notebook.title : "", rev: isNumber(file.rev) ? file.rev : 0, pages };
}

/**
 * Put the pages of an existing notebook back exactly as a server copy has
 * them: same page ids, same stroke ids, so reviews, marks, graphs and practice
 * exercises that point at them still do. Whatever pages the notebook had here
 * are replaced. Checked whole before the first write; one transaction.
 */
export async function restoreNotebook(data: unknown, notebookId: string): Promise<void> {
  const copy = readCopy(data, notebookId);
  await db.transaction("rw", [db.notebooks, db.pages, db.strokes, db.cells, db.bases], async () => {
    const notebook = await db.notebooks.get(notebookId);
    if (!notebook) throw new ImportError("Ese cuaderno ya no está en la biblioteca.");
    for (const page of await loadPages(notebookId)) {
      await db.strokes.where("[page_id+created_at]").between([page.id, Dexie.minKey], [page.id, Dexie.maxKey]).delete();
      await db.pages.delete(page.id);
    }
    await db.cells.where("notebook_id").equals(notebookId).delete();
    await db.pages.bulkAdd(copy.pages.map((p) => p.page));
    await db.strokes.bulkPut(copy.pages.flatMap((p) => p.strokes));
    await db.cells.bulkPut(copy.pages.flatMap((p) => p.cells ?? []));
    await db.notebooks.update(notebookId, { evicted: false });
    // From here on both sides agree; the name is this device's until the server's changes.
    await db.bases.put(baseOf(notebookId, copy.rev, { ...copy, title: notebook.title }));
  });
}

/** Read a file the user picked and import it. */
export async function importNotebookFile(file: Blob, subjectId: string): Promise<string> {
  let data: unknown;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new ImportError("Ese archivo no es un respaldo de cuaderno de Write.");
  }
  return importNotebook(data, subjectId);
}

/**
 * Vector PDF: each stroke is the same filled outline the screen draws, so the
 * page looks identical and stays sharp at any zoom. Page units are PDF points,
 * so coordinates go in unchanged.
 */
export async function toPdf(pages: ExportedPage[], compress = true): Promise<Blob> {
  const { jsPDF, GState } = await import("jspdf"); // loaded on first export only
  const doc = new jsPDF({ unit: "pt", format: [PAGE_W, PAGE_H], compress });
  const { assetOf, cellItems, flatPhoto } = await import("./scene");
  const pictures = await Promise.all(pages.map((p) => assetOf(p.page.asset_id)));
  const photos = new Map<string, Awaited<ReturnType<typeof flatPhoto>>>();
  // One at a time: each is a canvas, and Safari has room for few.
  for (const { cells = [] } of pages) for (const photo of cells.filter(isPhoto)) photos.set(photo.id, await flatPhoto(photo));
  pages.forEach(({ page, strokes, cells = [] }, index) => {
    if (index) doc.addPage([PAGE_W, PAGE_H]);
    const picture = pictures[index];
    if (picture) doc.addImage(new Uint8Array(picture.data), picture.type === "image/png" ? "PNG" : "JPEG", 0, 0, PAGE_W, PAGE_H, picture.id, "FAST");
    doc.setDrawColor(BACKGROUND_COLOR);
    doc.setLineWidth(BACKGROUND_LINE_WIDTH);
    for (const [x1, y1, x2, y2] of backgroundLines(page.background)) doc.line(x1, y1, x2, y2);
    const put = ({ id }: Photo) => {
      const photo = photos.get(id);
      if (!photo) return;
      doc.setGState(new GState({ opacity: 1 }));
      doc.addImage(photo.data, photo.type, photo.x, photo.y, photo.w, photo.h, undefined, "FAST");
    };
    const { under, over } = layered(cells.filter(isPhoto), strokes, (s) => s.created_at);
    under.forEach(put);
    for (const item of cells.flatMap(cellItems)) {
      if (item.kind === "rect") doc.setFillColor(item.fill).rect(item.x, item.y, item.w, item.h, "F");
      else if (item.kind === "image") doc.addImage(item.href, "PNG", item.x, item.y, item.w, item.h, undefined, "FAST");
      else doc.setFont("courier", "normal").setFontSize(item.size).setTextColor(item.fill).text(item.text, item.x, item.y);
    }

    for (const item of over) {
      if ("photo" in item) {
        put(item.photo);
        continue;
      }
      const { stroke } = item;
      const highlighter = stroke.tool === "highlighter";
      const curve = quadSegments(outlinePoints(stroke.points, stroke.size, true, highlighter ? 0 : 0.3));
      if (!curve) continue;
      // jsPDF takes cubic segments relative to where each one starts.
      let [x, y] = curve.start;
      const segments = curve.segments.map(([c, end]) => {
        const seg = [
          ((c[0] - x) * 2) / 3, ((c[1] - y) * 2) / 3,
          end[0] - x + ((c[0] - end[0]) * 2) / 3, end[1] - y + ((c[1] - end[1]) * 2) / 3,
          end[0] - x, end[1] - y,
        ];
        [x, y] = end;
        return seg;
      });
      doc.setGState(new GState({ opacity: highlighter ? 0.35 : 1 }));
      doc.setFillColor(stroke.color);
      doc.lines(segments, curve.start[0], curve.start[1], [1, 1], "F", true);
    }
  });
  return doc.output("blob");
}

/** Hand files to the iOS share sheet (Files, Nextcloud...), or download them where sharing is unavailable. */
export async function shareFiles(named: [Blob, string][]) {
  const files = named.map(([blob, name]) => new File([blob], name, { type: blob.type }));
  if (navigator.canShare?.({ files })) {
    try {
      await navigator.share({ files, title: files.length === 1 ? files[0].name : undefined });
      return;
    } catch (error) {
      if ((error as DOMException).name === "AbortError") return; // the user closed the sheet
      // Anything else (e.g. the tap "expired" while the file was built): fall through to a download.
    }
  }
  for (const [i, file] of files.entries()) {
    if (i) await new Promise((next) => setTimeout(next, 250)); // browsers drop downloads that start at once
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

export const shareFile = (blob: Blob, filename: string) => shareFiles([[blob, filename]]);

export const safeName = (name: string) => name.replace(/[\/:*?"<>|]+/g, "-").trim() || "cuaderno";

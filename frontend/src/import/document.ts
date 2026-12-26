// "Bring your old notes with you": pages of a PDF, or pictures, become pages of
// a notebook to write on. GoodNotes, Notability, OneNote and Samsung Notes all
// export PDF; their own files are closed formats, so the old ink arrives as
// part of the picture and cannot be edited stroke by stroke.
import { PAGE_H, PAGE_W } from "../canvas/view";
import { announce } from "../backup/live";
import { markPending } from "../backup/sync";
import { db, loadPages, type Asset, type Page, type Photo } from "../db";
import { placed } from "../canvas/photos";
import { addNotebook, ImportError, importNotebookFile } from "../export/notebook";

/** Dots per page unit: about 180 per inch, sharp enough to read zoomed in and light enough for a long PDF. */
const SCALE = 2.5;
const MAX_PAGES = 300;
export const MAX_TEXT = 4000;

declare const __PDFJS_VERSION__: string;

interface Sheet { asset: Asset; text: string }
export type Progress = (done: number, total: number) => void;

const NATIVE: [RegExp, string][] = [
  [/\.goodnotes$/i, "GoodNotes: Compartir → Exportar → PDF"],
  [/\.(note|ntb)$/i, "Notability: Compartir → PDF"],
  [/\.(one|onepkg|onetoc2)$/i, "OneNote: Compartir o Imprimir → PDF"],
  [/\.(sdocx?|spd)$/i, "Samsung Notes: Guardar como archivo → PDF"],
];

/** Fit a picture of `w` × `h` on a page, centred, keeping its proportions. */
export function fitOnPage(w: number, h: number) {
  const s = Math.min(PAGE_W / w, PAGE_H / h);
  return { s, x: (PAGE_W - w * s) / 2, y: (PAGE_H - h * s) / 2 };
}

/** The text of a page as pdf.js gives it, piece by piece, back into lines. */
export function textOf(items: { str?: string; hasEOL?: boolean }[]): string {
  return items.map((i) => (i.str ?? "") + (i.hasEOL ? "\n" : " ")).join("").replace(/[^\S\n]+/g, " ").replace(/ ?\n\s*/g, "\n").trim().slice(0, MAX_TEXT);
}

function sheet(): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(PAGE_W * SCALE);
  canvas.height = Math.round(PAGE_H * SCALE);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return [canvas, ctx];
}

async function keep(canvas: HTMLCanvasElement, text: string): Promise<Sheet> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  // Safari keeps the memory of a canvas until it is told otherwise.
  canvas.width = canvas.height = 0;
  if (!blob) throw new ImportError("No hay memoria suficiente para convertir una página.");
  return { asset: { id: crypto.randomUUID(), type: "image/jpeg", data: await blob.arrayBuffer() }, text };
}

async function readPdf(file: File, add: (sheet: Sheet) => void, progress: Progress) {
  const [pdfjs, { default: PdfWorker }] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker"),
  ]);
  const port = new PdfWorker();
  const worker = new pdfjs.PDFWorker({ port } as never);
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()), worker,
    wasmUrl: new URL(`/pdfjs/${__PDFJS_VERSION__}/wasm/`, location.origin).href, standardFontDataUrl: new URL(`/pdfjs/${__PDFJS_VERSION__}/fonts/`, location.origin).href,
  });
  try {
    const pdf = await task.promise.catch((e: Error) => {
      throw new ImportError(e.name === "PasswordException" ? `«${file.name}» tiene contraseña. Quítasela y vuelve a importarlo.` : `No se pudo abrir «${file.name}»: el PDF parece dañado.`);
    });
    if (pdf.numPages > MAX_PAGES) throw new ImportError(`«${file.name}» tiene ${pdf.numPages} páginas; el máximo es ${MAX_PAGES}. Divídelo en partes.`);
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const size = page.getViewport({ scale: 1 }), { s, x, y } = fitOnPage(size.width, size.height);
      const [canvas] = sheet();
      await page.render({ canvas, viewport: page.getViewport({ scale: s * SCALE, offsetX: x * SCALE, offsetY: y * SCALE }) } as never).promise;
      add(await keep(canvas, textOf((await page.getTextContent()).items as never)));
      page.cleanup();
      progress(n, pdf.numPages);
    }
  } finally {
    await task.destroy().catch(() => {});
    port.terminate();
  }
}

/** Longest side of a photo put on a page, in pixels: sharp when it is cropped and enlarged, and some 12 MB once decoded. */
const PHOTO_EDGE = 2000;

/** Photos to put on a page, around a point of it. Each one can then be moved, stretched, turned and cropped. */
export async function photosFrom(files: File[], notebookId: string, at: { pageId: string; x: number; y: number }): Promise<Photo[]> {
  const photos: Photo[] = [];
  for (const [i, file] of files.entries()) {
    const picture = await createImageBitmap(file).catch(() => {
      throw new ImportError(`No se pudo abrir la imagen «${file.name}».`);
    });
    const k = Math.min(1, PHOTO_EDGE / Math.max(picture.width, picture.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(picture.width * k));
    canvas.height = Math.max(1, Math.round(picture.height * k));
    const ctx = canvas.getContext("2d")!, type = file.type === "image/png" ? "image/png" : "image/jpeg";
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close();
    // Several at once are laid out as a fan, so that each can be seen and picked up.
    const { h, ...place } = placed(canvas.width, canvas.height, [at.x + i * 18, at.y + i * 18]);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.88));
    canvas.width = canvas.height = 0;
    if (!blob) throw new ImportError("No hay memoria suficiente para agregar la foto.");
    const asset: Asset = { id: crypto.randomUUID(), type, data: await blob.arrayBuffer() };
    await db.assets.add(asset);
    photos.push({
      id: crypto.randomUUID(), notebook_id: notebookId, page_id: at.pageId, ...place, code: "", output: null, updated_at: Date.now(),
      picture: { asset_id: asset.id, h, crop: [0, 0, 1, 1], angle: 0, z: 0 },
    });
  }
  return photos;
}

/** The picture a page is written on becomes a photo on it, to be moved, cropped or removed like any other. */
export async function loosenBackground(pageId: string): Promise<Photo | null> {
  const found = await db.transaction("rw", db.pages, db.cells, async () => {
    const page = await db.pages.get(pageId);
    if (!page?.asset_id) return null;
    const { asset_id, ...rest } = page;
    const photo: Photo = {
      id: crypto.randomUUID(), notebook_id: page.notebook_id, page_id: pageId, x: 0, y: 0, w: PAGE_W, code: "", output: null, updated_at: Date.now(),
      picture: { asset_id, h: PAGE_H, crop: [0, 0, 1, 1], angle: 0, z: 0 },
    };
    await db.pages.put(rest);
    await db.cells.add(photo);
    return photo;
  });
  if (found) {
    announce(found.notebook_id, { pages: await loadPages(found.notebook_id) });
    markPending(found.notebook_id);
  }
  return found;
}

async function readImage(file: File): Promise<Sheet> {
  const picture = await createImageBitmap(file).catch(() => {
    throw new ImportError(`No se pudo abrir la imagen «${file.name}».`);
  });
  const { s, x, y } = fitOnPage(picture.width, picture.height), [canvas, ctx] = sheet();
  ctx.drawImage(picture, x * SCALE, y * SCALE, picture.width * s * SCALE, picture.height * s * SCALE);
  picture.close();
  return keep(canvas, "");
}

async function readSheets(files: File[], progress: Progress): Promise<Sheet[]> {
  for (const { name } of files) {
    const app = NATIVE.find(([pattern]) => pattern.test(name));
    if (app) throw new ImportError(`«${name}» es un formato cerrado que solo abre su app. Expórtalo a PDF e importa el PDF. En ${app[1]}.`);
  }
  const sheets: Sheet[] = [];
  for (const [i, file] of files.entries()) {
    if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) await readPdf(file, (s) => sheets.push(s), progress);
    else if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|heic|heif)$/i.test(file.name)) {
      sheets.push(await readImage(file));
      progress(i + 1, files.length);
    } else throw new ImportError(`«${file.name}» no es un PDF ni una imagen.`);
  }
  return sheets;
}

const pagesFrom = (sheets: Sheet[], notebookId: string, first: number): Page[] =>
  sheets.map(({ asset, text }, i) => ({ id: crypto.randomUUID(), notebook_id: notebookId, position: first + i, background: "blank", asset_id: asset.id, ...(text ? { text } : {}) }));

/** Import whatever was picked as new notebooks of a subject: backups as they were, PDFs one each, pictures together. */
export async function importFiles(files: File[], subjectId: string, progress: Progress): Promise<string[]> {
  const made: string[] = [], pictures: File[] = [];
  const create = async (title: string, picked: File[]) => {
    const id = crypto.randomUUID(), sheets = await readSheets(picked, progress);
    await addNotebook(subjectId, { id, title }, { pages: pagesFrom(sheets, id, 0), assets: sheets.map((s) => s.asset) });
    markPending(id);
    made.push(id);
  };
  for (const file of files) {
    if (/\.json$/i.test(file.name)) made.push(await importNotebookFile(file, subjectId));
    else if (file.type.startsWith("image/")) pictures.push(file);
    else await create(file.name.replace(/\.[^.]+$/, "").trim() || "Apuntes importados", [file]);
  }
  if (pictures.length) await create(pictures.length === 1 ? pictures[0].name.replace(/\.[^.]+$/, "") : "Fotos importadas", pictures);
  return made;
}

/** Put the pages of a PDF, or pictures, into a notebook after one of its pages. Returns the first new page. */
export async function insertFiles(files: File[], notebookId: string, afterPageId: string, progress: Progress): Promise<string> {
  const sheets = await readSheets(files, progress);
  const first = await db.transaction("rw", db.pages, db.assets, async () => {
    const pages = await loadPages(notebookId);
    const at = pages.findIndex((p) => p.id === afterPageId) + 1;
    const added = pagesFrom(sheets, notebookId, 0);
    const all = [...pages.slice(0, at), ...added, ...pages.slice(at)].map((p, position) => ({ ...p, position }));
    await db.assets.bulkAdd(sheets.map((s) => s.asset));
    await db.pages.bulkPut(all);
    return added[0].id;
  });
  announce(notebookId, { pages: await loadPages(notebookId) });
  markPending(notebookId);
  return first;
}

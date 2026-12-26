// A page as a list of things to draw, for every way out of the app but ink on
// screen: PNG and SVG draw all of it, the PDF adds its own vectors for the ink.
import { db, isPhoto, type Asset, type Cell, type Photo } from "../db";
import { centreOf, drawPhoto, layered, photoBox } from "../canvas/photos";
import { BACKGROUND_COLOR, BACKGROUND_LINE_WIDTH, backgroundLines, PAGE_H, PAGE_W } from "../canvas/view";
import { loadPicture } from "../canvas/pictures";
import { outlinePoints, svgPath } from "../strokes/outline";
import { toDataUrl, type ExportedPage } from "./notebook";

type Box = { x: number; y: number; w: number; h: number };
export type CellItem =
  | ({ kind: "rect"; fill: string } & Box)
  | { kind: "text"; x: number; y: number; size: number; fill: string; text: string }
  | ({ kind: "image"; href: string } & Box);

const CODE = 8, LEADING = 11, PAD = 6;
/** Width of a character of a monospaced font, as a part of its size. */
const ADVANCE = 0.6;

/** Width and height of a PNG, read from its header. */
export function pngSize(dataUrl: string): [number, number] | null {
  try {
    const head = atob(dataUrl.slice(dataUrl.indexOf(",") + 1).slice(0, 32));
    const at = (i: number) => ((head.charCodeAt(i) << 24) | (head.charCodeAt(i + 1) << 16) | (head.charCodeAt(i + 2) << 8) | head.charCodeAt(i + 3)) >>> 0;
    return head.startsWith("\x89PNG") && at(16) && at(20) ? [at(16), at(20)] : null;
  } catch {
    return null;
  }
}

/** A cell as text and pictures in page coordinates: its code on grey, what it answered below. */
export function cellItems(cell: Cell): CellItem[] {
  if (cell.picture) return []; // a photo: drawn before, under everything
  const room = Math.max(10, Math.floor((cell.w - 2 * PAD) / (CODE * ADVANCE)));
  const wrap = (text: string) => text.replaceAll("\t", "    ").split("\n").flatMap((line) => line.match(new RegExp(`.{1,${room}}`, "gu")) ?? [""]);
  const items: CellItem[] = [];
  let y = cell.y;
  const block = (text: string, fill: string, back: string) => {
    const lines = wrap(text), h = lines.length * LEADING + 2 * PAD;
    items.push({ kind: "rect", x: cell.x, y, w: cell.w, h, fill: back });
    lines.forEach((line, i) => line && items.push({ kind: "text", x: cell.x + PAD, y: y + PAD + CODE + i * LEADING, size: CODE, fill, text: line }));
    y += h;
  };
  if (cell.code) block(cell.code, "#1f2a44", "#eef1f6");
  if (cell.output?.text) block(cell.output.text, cell.output.ok ? "#1f2a44" : "#b42318", "#ffffff");
  for (const href of cell.output?.images ?? []) {
    const size = pngSize(href);
    if (!size) continue;
    const h = (cell.w * size[1]) / size[0];
    items.push({ kind: "image", href, x: cell.x, y, w: cell.w, h });
    y += h;
  }
  return items;
}

export const assetOf = (id: string | undefined): Promise<Asset | undefined> => (id ? db.assets.get(id) : Promise.resolve(undefined));

/** A photo as the page shows it, cropped and turned, as one plain picture: a PDF is given nothing else. */
export async function flatPhoto(photo: Photo): Promise<{ data: Uint8Array; type: "PNG" | "JPEG"; x: number; y: number; w: number; h: number } | null> {
  const [asset, bitmap] = [await assetOf(photo.picture.asset_id), await loadPicture(photo.picture.asset_id)];
  if (!asset || !bitmap) return null;
  const [x0, y0, x1, y1] = photoBox(photo), w = x1 - x0, h = y1 - y0;
  // As many pixels as the photo has there, up to some 290 per inch.
  const scale = Math.min(4, (photo.picture.crop[2] * bitmap.width) / photo.w);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, (-x0 * canvas.width) / w, (-y0 * canvas.height) / h);
  drawPhoto(ctx, photo, bitmap);
  // Tilted, its box has corners that are not photo: they must let the page through.
  const type = asset.type === "image/png" || photo.picture.angle % 90 ? "PNG" : "JPEG";
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, type === "PNG" ? "image/png" : "image/jpeg", 0.88));
  canvas.width = canvas.height = 0;
  return blob && { data: new Uint8Array(await blob.arrayBuffer()), type, x: x0, y: y0, w, h };
}

const photoSvg = (p: Photo, asset: Pick<Asset, "type" | "data">) => {
  const [x, y, w, h] = p.picture.crop, [cx, cy] = centreOf(p);
  // The whole picture is one unit wide and tall, and the frame shows its part of it.
  return `<g transform="rotate(${p.picture.angle} ${cx} ${cy})"><svg x="${p.x}" y="${p.y}" width="${p.w}" height="${p.picture.h}" viewBox="${x} ${y} ${w} ${h}" preserveAspectRatio="none"><image width="1" height="1" preserveAspectRatio="none" href="${toDataUrl(asset)}"/></svg></g>`;
};

const xml = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`).replace(/[\0-\x08\x0b\x0c\x0e-\x1f]/g, "");

export function pageSvg({ page, strokes, cells = [] }: ExportedPage, asset?: Pick<Asset, "type" | "data">, photos: Map<string, Pick<Asset, "type" | "data">> = new Map()): string {
  const lines = backgroundLines(page.background).map(([x1, y1, x2, y2]) => `M${x1} ${y1}L${x2} ${y2}`).join("");
  const { under, over } = layered(cells.filter(isPhoto), strokes, (s) => s.created_at);
  const photo = (p: Photo) => (photos.has(p.picture.asset_id) ? photoSvg(p, photos.get(p.picture.asset_id)!) : "");
  const ink = over.map((item) => {
    if ("photo" in item) return photo(item.photo);
    const s = item.stroke;
    const marker = s.tool === "highlighter";
    return `<path d="${svgPath(outlinePoints(s.points, s.size, true, marker ? 0 : 0.3))}" fill="${xml(s.color)}"${marker ? ' fill-opacity="0.35"' : ""}/>`;
  });
  const drawn = cells.flatMap(cellItems).map((i) =>
    i.kind === "rect" ? `<rect x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}" fill="${i.fill}"/>`
    : i.kind === "image" ? `<image x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}" href="${i.href}"/>`
    : `<text x="${i.x}" y="${i.y}" font-family="monospace" font-size="${i.size}" fill="${i.fill}" xml:space="preserve">${xml(i.text)}</text>`);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PAGE_W} ${PAGE_H}" width="${PAGE_W}" height="${PAGE_H}">`,
    `<rect width="${PAGE_W}" height="${PAGE_H}" fill="#fff"/>`,
    asset ? `<image width="${PAGE_W}" height="${PAGE_H}" href="${toDataUrl(asset)}"/>` : "",
    lines ? `<path d="${lines}" stroke="${BACKGROUND_COLOR}" stroke-width="${BACKGROUND_LINE_WIDTH}" fill="none"/>` : "",
    ...under.map(photo),
    ...drawn, ...ink, "</svg>",
  ].filter(Boolean).join("\n");
}

/** The same with every picture it needs, read from this device. */
export async function pageSvgFile(page: ExportedPage): Promise<Blob> {
  const photos = new Map<string, Asset>();
  for (const { picture } of (page.cells ?? []).filter(isPhoto)) {
    const asset = await assetOf(picture.asset_id);
    if (asset) photos.set(asset.id, asset);
  }
  return new Blob([pageSvg(page, await assetOf(page.page.asset_id), photos)], { type: "image/svg+xml" });
}

const PNG_SCALE = 3; // 216 points per inch: sharp in a report

export async function pagePng({ page, strokes, cells = [] }: ExportedPage): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = PAGE_W * PNG_SCALE;
  canvas.height = PAGE_H * PNG_SCALE;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(PNG_SCALE, PNG_SCALE);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);
  const picture = page.asset_id ? await loadPicture(page.asset_id) : null;
  if (picture) ctx.drawImage(picture, 0, 0, PAGE_W, PAGE_H);
  ctx.beginPath();
  for (const [x1, y1, x2, y2] of backgroundLines(page.background)) ctx.moveTo(x1, y1), ctx.lineTo(x2, y2);
  ctx.strokeStyle = BACKGROUND_COLOR;
  ctx.lineWidth = BACKGROUND_LINE_WIDTH;
  ctx.stroke();
  const put = async (photo: Photo) => {
    ctx.globalAlpha = 1;
    const bitmap = await loadPicture(photo.picture.asset_id);
    if (bitmap) drawPhoto(ctx, photo, bitmap);
  };
  const { under, over } = layered(cells.filter(isPhoto), strokes, (s) => s.created_at);
  for (const photo of under) await put(photo);
  for (const item of cells.flatMap(cellItems)) {
    if (item.kind === "image") {
      ctx.drawImage(await createImageBitmap(await (await fetch(item.href)).blob()), item.x, item.y, item.w, item.h);
      continue;
    }
    ctx.fillStyle = item.fill;
    if (item.kind === "rect") ctx.fillRect(item.x, item.y, item.w, item.h);
    else {
      ctx.font = `${item.size}px monospace`;
      ctx.fillText(item.text, item.x, item.y);
    }
  }
  for (const item of over) {
    if ("photo" in item) {
      await put(item.photo);
      continue;
    }
    const s = item.stroke;
    ctx.globalAlpha = s.tool === "highlighter" ? 0.35 : 1;
    ctx.fillStyle = s.color;
    ctx.fill(new Path2D(svgPath(outlinePoints(s.points, s.size, true, s.tool === "highlighter" ? 0 : 0.3))));
  }
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No se pudo crear la imagen."))), "image/png"));
}

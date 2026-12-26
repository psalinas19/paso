// Photos through everything that copies a notebook: none may lose one, or its picture.
import "fake-indexeddb/auto";
import { beforeEach, expect, test } from "vitest";
import { db, type Cell, type Page } from "../db";
import { backupFile, importNotebook, readCells } from "../export/notebook";
import { loosenBackground } from "../import/document";
import { deletePage, sweepPictures } from "../library/actions";
import { baseOf, merge, type Copy } from "./merge";

const page: Page = { id: "p1", notebook_id: "n", position: 0, background: "grid" };
const photo = (id: string, asset_id: string, updated_at = 1): Cell => ({
  id, notebook_id: "n", page_id: "p1", x: 10, y: 20, w: 200, code: "", output: null, updated_at,
  picture: { asset_id, h: 100, crop: [0.1, 0, 0.5, 1], angle: 30, z: 2, over: 9 },
});
const bytes = (...data: number[]) => new Uint8Array(data).buffer;

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.subjects.add({ id: "s", semester_id: "m", name: "Dinámica", slug: "dinamica", template: "generic", tags: [] });
  await db.notebooks.add({ id: "n", subject_id: "s", title: "Clase", position: 0 });
  await db.pages.bulkAdd([page, { ...page, id: "p2", position: 1 }]);
});

test("a backup brings the photo back whole, with a picture of its own", async () => {
  await db.assets.add({ id: "pic", type: "image/jpeg", data: bytes(1, 2, 3) });
  await db.cells.bulkAdd([photo("a", "pic"), photo("b", "pic")]);
  const file = JSON.parse(JSON.stringify(await backupFile("n")));
  expect(Object.keys(file.assets)).toEqual(["pic"]);
  await importNotebook(file, "s");
  const copies = (await db.cells.toArray()).filter((c) => c.notebook_id !== "n");
  expect(copies).toHaveLength(2);
  expect(copies[0].picture).toMatchObject({ h: 100, crop: [0.1, 0, 0.5, 1], angle: 30, z: 2, over: 9 });
  // Two photos of one picture still share it, and it is not the one of the notebook it came from.
  const own = copies[0].picture!.asset_id;
  expect(own).not.toBe("pic");
  expect(copies[1].picture!.asset_id).toBe(own);
  expect([...new Uint8Array((await db.assets.get(own))!.data)]).toEqual([1, 2, 3]);
});

test("a damaged photo is left out, and does not become an empty Python cell", () => {
  const good = photo("a", "pic");
  const read = readCells([{ ...good, x: 7 }, { ...photo("b", "pic"), picture: { asset_id: "pic" } }, { ...photo("c", "pic"), picture: null }], "n", "p1");
  expect(read.map((c) => c.x)).toEqual([7]);
  expect(readCells([{ ...good, picture: { ...good.picture, crop: [0, 0, 0, 0] } }], "n", "p1")[0].picture!.crop).toEqual([0, 0, 1, 1]);
});

test("a device that does not know photos cannot take the picture away", () => {
  const copy = (...cells: Cell[]): Copy => ({ title: "Clase", pages: [{ page, strokes: [], cells }] });
  const { picture: _, ...stripped } = photo("a", "pic");
  const start = copy(photo("a", "pic")), base = baseOf("n", 1, start);
  expect(merge(base, start, copy(stripped)).pages[0].cells![0].picture).toBeTruthy();
  // Moved here meanwhile: still a photo, where it was put.
  expect(merge(base, copy({ ...photo("a", "pic", 9), x: 300 }), copy(stripped)).pages[0].cells![0]).toMatchObject({ x: 300, picture: { asset_id: "pic" } });
  // Deleted there, it is deleted.
  expect(merge(base, start, copy()).pages[0].cells ?? []).toEqual([]);
});

test("pictures nobody uses are cleaned at the start, and only those", async () => {
  for (const id of ["page", "photo", "gone"]) await db.assets.add({ id, type: "image/png", data: bytes(1) });
  await db.pages.update("p2", { asset_id: "page" });
  await db.cells.add(photo("a", "photo"));
  await sweepPictures();
  expect((await db.assets.toArray()).map((a) => a.id).sort()).toEqual(["page", "photo"]);
  await deletePage("p1");
  expect(await db.cells.count()).toBe(0);
});

test("the picture of an imported page can be let loose as a photo over all of it", async () => {
  await db.assets.add({ id: "page", type: "image/jpeg", data: bytes(1) });
  await db.pages.update("p2", { asset_id: "page", text: "Guía 1" });
  const loose = await loosenBackground("p2");
  expect(loose).toMatchObject({ page_id: "p2", x: 0, y: 0, w: 612, picture: { asset_id: "page", h: 792, angle: 0 } });
  expect(await db.pages.get("p2")).toEqual({ ...page, id: "p2", position: 1, text: "Guía 1" });
  expect(await loosenBackground("p1")).toBeNull();
  await sweepPictures();
  expect(await db.assets.count()).toBe(1);
});

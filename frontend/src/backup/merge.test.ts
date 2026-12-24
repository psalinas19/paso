import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { db, loadPages, loadStrokes, type Cell, type Page } from "../db";
import { collectNotebook } from "../export/notebook";
import type { Stroke } from "../strokes/format";
import { follow } from "./live";
import { baseOf, difference, matches, merge, type Copy } from "./merge";
import { markPending, pendingNotebooks, pullNotebook, uploadNotebook } from "./sync";
import { archiveSemester } from "./archive";

const page = (id: string, position: number): Page => ({ id, notebook_id: "n", position, background: "grid" });
const stroke = (id: string, page_id: string, x = 1): Stroke => ({ format_version: 1, id, page_id, tool: "pen", color: "#111", size: 1.8, created_at: id.charCodeAt(0), points: [[x, 2, 0.5], [3, 4, 0.5]] });
const cell = (id: string, page_id: string, code: string, updated_at: number): Cell => ({ id, notebook_id: "n", page_id, x: 0, y: 0, w: 200, code, updated_at });
const copy = (title: string, pages: [Page, Stroke[], Cell[]?][]): Copy => ({ title, pages: pages.map(([p, strokes, cells]) => ({ page: p, strokes, ...(cells ? { cells } : {}) })) });
const ids = (c: Copy) => c.pages.map((p) => `${p.page.id}:${p.strokes.map((s) => s.id).join("")}`);

const start = copy("Apuntes", [[page("p1", 0), [stroke("a", "p1"), stroke("b", "p1")]], [page("p2", 1), [stroke("c", "p2")]]]);
const base = baseOf("n", 1, start);

test("what each device wrote is kept, and what either erased stays erased", () => {
  const here = copy("Apuntes", [[page("p1", 0), [stroke("b", "p1"), stroke("x", "p1")]], [page("p2", 1), [stroke("c", "p2")]]]); // erased a, wrote x
  const there = copy("Clase", [[page("p1", 0), [stroke("a", "p1"), stroke("b", "p1"), stroke("y", "p1")]], [page("p2", 1), []]]); // renamed, wrote y, erased c
  const both = merge(base, here, there);
  expect(ids(both)).toEqual(["p1:bxy", "p2:"]);
  expect(both.title).toBe("Clase");
  // The other device, merging the other way round, ends up the same.
  expect(ids(merge(base, there, here))).toEqual(ids(both));
  expect(matches(baseOf("n", 2, both), merge(base, there, here))).toBe(true);
});

test("ink is never lost to a deletion made elsewhere", () => {
  // Moved here, erased there: it stays. Page deleted here, written on there: it comes back with the new ink only.
  const moved = copy("Apuntes", [[page("p1", 0), [stroke("a", "p1", 50), stroke("b", "p1")]]]);
  const there = copy("Apuntes", [[page("p1", 0), [stroke("b", "p1")]], [page("p2", 1), [stroke("c", "p2"), stroke("z", "p2")]]]);
  expect(ids(merge(base, moved, there))).toEqual(["p1:ab", "p2:z"]);
  // With nothing agreed before, everything both have is kept.
  expect(ids(merge(undefined, moved, there))).toEqual(["p1:ab", "p2:cz"]);
  // Each deleted the page the other kept: still a notebook with a page.
  const one = copy("Apuntes", [start.pages[0]].map((p) => [p.page, p.strokes])), two = copy("Apuntes", [start.pages[1]].map((p) => [p.page, p.strokes]));
  expect(merge(base, one, two).pages).toHaveLength(1);
});

test("pages added at the same place on both devices get places of their own, in the same order on both", () => {
  const here = copy("Apuntes", [...start.pages.map((p): [Page, Stroke[]] => [p.page, p.strokes]), [page("h", 2), []]]);
  const there = copy("Apuntes", [...start.pages.map((p): [Page, Stroke[]] => [p.page, p.strokes]), [page("g", 2), []]]);
  for (const both of [merge(base, here, there), merge(base, there, here)]) {
    expect(both.pages.map((p) => [p.page.id, p.page.position])).toEqual([["p1", 0], ["p2", 1], ["g", 2], ["h", 3]]);
  }
});

test("the newer version of a cell wins, and a difference says exactly what to write", () => {
  const withCell = copy("Apuntes", [[page("p1", 0), [stroke("a", "p1")], [cell("k", "p1", "1", 10)]]]);
  const b = baseOf("n", 1, withCell);
  const mine = copy("Apuntes", [[page("p1", 0), [stroke("a", "p1")], [cell("k", "p1", "2", 20)]]]);
  const theirs = copy("Apuntes", [[page("p1", 0), [], [cell("k", "p1", "3", 30)]]]);
  const both = merge(b, mine, theirs);
  expect(both.pages[0].cells![0].code).toBe("3");
  expect(difference(mine, both)).toMatchObject({ pages: null, gonePages: [], strokes: [], goneStrokes: ["a"], goneCells: [], cells: [{ code: "3" }] });
});

// --- two devices and one server that keeps revisions ----------------------

const config = { url: "https://back.example", token: "t" };
let copyThere: Record<string, any>, assets: string[], during: (() => Promise<unknown>) | null;

beforeEach(async () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  copyThere = {}; assets = []; during = null;
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("fetch", vi.fn(async (address: string, init: RequestInit = {}) => {
    const url = new URL(address), reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.pathname.startsWith("/api/assets/")) return assets.push(url.pathname.split("/").pop()!), reply({ ok: true });
    const id = url.pathname.split("/").pop()!, now = copyThere[id];
    if (init.method !== "PUT") return now ? reply(now) : reply({ detail: "no" }, 404);
    await during?.();
    if (Number(url.searchParams.get("base")) !== (now?.rev ?? 0)) return reply({ detail: "Hay que mezclar." }, 409);
    const body = JSON.parse(init.body as string);
    copyThere[id] = { ...body, rev: (now?.rev ?? 0) + 1 };
    return reply({ id, title: body.notebook.title, pages: body.pages.length, strokes: body.pages.reduce((n: number, p: any) => n + p.strokes.length, 0), rev: copyThere[id].rev });
  }));
  await db.semesters.add({ id: "sem", name: "2026-2", archived: false });
  await db.subjects.add({ id: "sub", semester_id: "sem", name: "ED", slug: "ed", template: "ed", tags: [] });
  await db.notebooks.add({ id: "n", subject_id: "sub", title: "Apuntes", position: 0 });
  await db.pages.add(page("p1", 0));
  await db.strokes.bulkAdd([stroke("a", "p1"), stroke("b", "p1")]);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(db.tables.map((t) => t.clear()));
});
const ink = async () => (await Promise.all((await loadPages("n")).map((p) => loadStrokes(p.id)))).flat().map((s) => s.id);

/** What another device did: change the server's copy and give it a new revision. */
function elsewhere(change: (data: any) => void) {
  const next = structuredClone(copyThere.n);
  change(next);
  copyThere.n = { ...next, rev: next.rev + 1 };
}

test("an upload that comes second merges instead of overwriting, and whoever has it open is told", async () => {
  await uploadNotebook(config, "n");
  elsewhere((data) => {
    data.pages[0].strokes = [data.pages[0].strokes[1], stroke("y", "p1")]; // erased a, wrote y
  });
  await db.strokes.add(stroke("x", "p1"));
  markPending("n");
  const heard: unknown[] = [];
  const stop = follow("n", (change) => heard.push(change));

  await uploadNotebook(config, "n");
  stop();

  expect(await ink()).toEqual(["b", "x", "y"]);
  expect(copyThere.n.pages[0].strokes.map((s: Stroke) => s.id)).toEqual(["b", "x", "y"]);
  expect(heard).toEqual([expect.objectContaining({ strokes: [expect.objectContaining({ id: "y" })], goneStrokes: ["a"], pages: null })]);
  expect(await pendingNotebooks()).toEqual([]);
});

test("pulling brings the other device's ink without marking anything to upload", async () => {
  await uploadNotebook(config, "n");
  elsewhere((data) => data.pages.push({ page: page("p2", 1), strokes: [stroke("z", "p2")] }));
  await pullNotebook(config, "n");
  expect(await ink()).toEqual(["a", "b", "z"]);
  expect(await pendingNotebooks()).toEqual([]);

  // With something written here meanwhile, that part still has to go up.
  await db.strokes.add(stroke("x", "p1"));
  elsewhere((data) => (data.pages[1].strokes = []));
  await pullNotebook(config, "n");
  expect(await ink()).toEqual(["a", "b", "x"]);
  expect((await pendingNotebooks()).map((n) => n.id)).toEqual(["n"]);
});

test("ink written while a semester is being archived is not lost", async () => {
  let once = true;
  during = async () => { if (once) { once = false; await db.strokes.add(stroke("w", "p1")); } };
  await expect(archiveSemester(config, "sem")).rejects.toThrow("mientras se guardaba");
  expect(await ink()).toEqual(["a", "b", "w"]);
  expect((await db.semesters.get("sem"))!.archived).toBe(false);
  await archiveSemester(config, "sem");
  expect(copyThere.n.pages[0].strokes).toHaveLength(3);
  expect(await db.strokes.count()).toBe(0);
});

test("the picture of a page goes up once, before the notebook that needs it", async () => {
  await db.assets.add({ id: "pic", type: "image/jpeg", data: new Uint8Array([1, 2]).buffer });
  await db.pages.add({ ...page("p2", 1), asset_id: "pic", text: "Guía 1" });
  await uploadNotebook(config, "n");
  markPending("n");
  await uploadNotebook(config, "n");
  expect(assets).toEqual(["pic"]);
  expect(copyThere.n.pages[1].page).toMatchObject({ asset_id: "pic", text: "Guía 1" });
  expect((await collectNotebook("n")).pages).toHaveLength(2);
});

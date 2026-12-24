import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { db } from "../db";
import type { NotebookCard } from "../review/api";
import { behind, syncOnce } from "./engine";
import { ignored, syncedAt } from "./sync";

const config = { url: "https://back.example", token: "secret", speed: "fast" as const };
const card = (id: string, rev = 1): NotebookCard =>
  ({ id, title: id, subject_name: "ED", semester_name: "2026-2", updated_at: "2026-12-24T00:00:00Z", pages: 1, strokes: 0, size_bytes: 10, rev });

let store: Map<string, string>;
beforeEach(() => {
  store = new Map();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  vi.stubGlobal("navigator", { onLine: true });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all([db.semesters.clear(), db.subjects.clear(), db.notebooks.clear(), db.pages.clear(), db.bases.clear()]);
});

/** A server that lists these notebooks and has nothing else to say. */
const serve = (cards: NotebookCard[]) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ notebooks: cards }), { status: 200 })));

async function library() {
  await db.semesters.bulkAdd([{ id: "now", name: "2026-2" }, { id: "old", name: "2025-2", archived: true }] as never);
  await db.subjects.bulkAdd([{ id: "s", semester_id: "now", name: "ED", slug: "ed", template: "ed", tags: [] }, { id: "o", semester_id: "old", name: "Cálculo", slug: "c", template: "generic", tags: [] }]);
  await db.notebooks.bulkAdd([{ id: "same", subject_id: "s", title: "", position: 0 }, { id: "changed", subject_id: "s", title: "", position: 1 }, { id: "away", subject_id: "s", title: "", position: 2, evicted: true }, { id: "archived", subject_id: "o", title: "", position: 0 }] as never);
  await db.bases.bulkAdd(["same", "changed", "archived"].map((notebook_id) => ({ notebook_id, rev: 3, title: "", pages: [], strokes: [], cells: [] })) as never);
}

test("only what changed elsewhere is fetched, and a server put back from an older backup counts as a change", async () => {
  await library();
  const all = [card("same", 3), card("changed", 5), card("away", 9), card("archived", 9)];
  expect((await behind(all)).newer).toEqual(["changed"]);
  expect((await behind([card("same", 2)])).newer).toEqual(["same"]);
});

test("a new device lists every notebook of the server without downloading it", async () => {
  serve([card("one"), card("two")]);
  expect(await syncOnce(config)).toBe(true);
  expect((await db.notebooks.toArray()).map((n) => [n.id, n.evicted])).toEqual([["one", true], ["two", true]]);
  expect(await db.pages.count()).toBe(0);
  expect(await syncOnce(config)).toBe(false); // nothing left to do
});

test("on a device that already backed up, what it had deleted does not come back", async () => {
  store.set("paso:backup-synced", JSON.stringify({ mine: 1 }));
  expect(syncedAt()).toEqual({ mine: 1 });
  serve([card("deleted")]);
  await syncOnce(config);
  expect(await db.notebooks.count()).toBe(0);
  expect(ignored()).toEqual(["deleted"]);
  // One made on another device afterwards does appear.
  serve([card("deleted"), card("new")]);
  await syncOnce(config);
  expect((await db.notebooks.toArray()).map((n) => n.id)).toEqual(["new"]);
});

test("a server out of reach is an error, so that the engine waits longer", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("down"))));
  await expect(syncOnce(config)).rejects.toThrow();
});

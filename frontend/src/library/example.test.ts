import "fake-indexeddb/auto";
import { beforeEach, expect, test } from "vitest";
import { db, ensureFirstPage } from "../db";
import { marksFor, placeSteps } from "../review/marks";
import { boxOf } from "../strokes/geometry";
import { handwriting, openExample } from "./example";
import { orphans } from "../account/SignIn";

const store = new Map<string, string>();
globalThis.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } as Storage;

beforeEach(async () => {
  store.clear();
  await db.delete();
  await db.open();
});

test("the example is written in as many lines as it has steps, and each is marked", async () => {
  await ensureFirstPage();
  const shown = (await openExample())!;
  const review = (await db.reviews.get(shown.reviewId))!, strokes = await db.strokes.toArray();
  // Its marks are where the app itself would have put them.
  const placed = placeSteps(["s1", "s2", "s3"], strokes.map((s) => ({ id: s.id, box: boxOf(s.points, s.size / 2) })))!;
  for (const id of ["s1", "s2", "s3"]) expect(new Set(placed[id])).toEqual(new Set(review.step_strokes![id]));
  const marks = marksFor([review], () => true);
  expect(marks.map((m) => [m.stepId, m.tone])).toEqual([["s2", "error"], ["s3", "correct"]]);
  for (const s of strokes) for (const [x, y, p] of s.points) expect(x > 60 && x < 552 && y > 60 && y < 732 && p > 0 && p < 1).toBe(true);
  expect(handwriting("p", 0)).toHaveLength(3);
});

test("asking for the example twice opens the same one, and it is nobody's notes", async () => {
  await ensureFirstPage();
  const first = await openExample();
  expect(await openExample()).toEqual(first);
  expect(await orphans()).toBe(0);
  const mine = (await db.notebooks.toArray()).find((n) => !n.example)!, page = (await db.pages.where("[notebook_id+position]").equals([mine.id, 0]).first())!;
  await db.strokes.add({ ...handwriting(page.id, 0)[0][0] });
  expect(await orphans()).toBe(1);
  // What a personal server keeps belongs to its owner, not to whoever signs in.
  await db.bases.put({ notebook_id: mine.id, rev: 1 } as never);
  expect(await orphans()).toBe(0);
});

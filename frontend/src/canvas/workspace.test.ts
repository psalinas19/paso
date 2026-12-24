import { expect, test } from "vitest";
import { close, EMPTY, only, open, remember, split, unsplit } from "./workspace";

const shown = (w: ReturnType<typeof open>) => w.panes.map((p) => p.notebookId);

test("opening notebooks makes tabs, and a tab comes back where it was left", () => {
  let w = open(EMPTY, "a");
  w = remember(w, w.panes[0].key, "a7");
  const key = w.panes[0].key;
  expect(open(w, "a").panes[0].key).toBe(key); // already there: not restarted
  w = open(w, "b");
  expect(w.tabs.map((t) => t.notebookId)).toEqual(["a", "b"]);
  expect(shown(w)).toEqual(["b"]);
  w = open(w, "a");
  expect(w.panes[0]).toMatchObject({ notebookId: "a", pageId: "a7" });
  expect(w.panes[0].key).not.toBe(key);
  // Sent to a page: it goes there even if the notebook was already on screen.
  expect(open(w, "a", "a1").panes[0]).toMatchObject({ pageId: "a1" });
});

test("side by side, a tab opens in the half last touched", () => {
  let w = split(open(open(EMPTY, "a"), "b", "b1"), "b2");
  expect(w.panes.map((p) => [p.notebookId, p.pageId])).toEqual([["b", "b1"], ["b", "b2"]]);
  w = open(w, "a");
  expect(shown(w)).toEqual(["b", "a"]);
  w = open({ ...w, focus: 0 }, "c");
  expect(shown(w)).toEqual(["c", "a"]);
  expect(shown(unsplit(w))).toEqual(["c"]);
  expect(split(split(w)).panes).toHaveLength(2);
});

test("closing a tab leaves its half on a neighbour, and never the same notebook twice by accident", () => {
  let w = open(open(open(EMPTY, "a"), "b"), "c");
  w = open(split(w), "a"); // c | a
  expect(shown(close(w, "a"))).toEqual(["c", "b"]);
  expect(shown(close(close(w, "b"), "a"))).toEqual(["c"]);
  expect(close(open(EMPTY, "a"), "a")).toMatchObject({ tabs: [], panes: [] });
  expect(shown(only(w, new Set(["a"])))).toEqual(["a"]);
});

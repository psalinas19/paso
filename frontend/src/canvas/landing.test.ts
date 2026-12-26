import { expect, test } from "vitest";
import type { Stroke } from "../strokes/format";
import { landing, strayInk } from "./landing";

const PITCH = 808; // a page of 792 and a gap of 16
const stroke = (id: string, ...points: [number, number][]): Stroke => ({ format_version: 1, id, page_id: "a", tool: "pen", color: "#111", size: 1.8, created_at: 1, points: points.map(([x, y]) => [x, y, 0.5]) });

test("what is dropped over another page goes to it, to the same spot on screen", () => {
  expect(landing([100, 900, 200, 940], 0, 3, PITCH, true)).toEqual({ page: 1, dx: 0, dy: -PITCH });
  expect(landing([100, -700, 200, -660], 1, 3, PITCH, true)).toEqual({ page: 0, dx: 0, dy: PITCH });
  expect(landing([100, 300, 200, 340], 1, 3, PITCH, true)).toEqual({ page: 1, dx: 0, dy: 0 });
});

test("dropped across the edge, all of the ink stays in sight", () => {
  // Mostly above the gap: it stays, pushed up; mostly below: it goes on, pushed down.
  expect(landing([10, 760, 60, 800], 0, 2, PITCH, true)).toEqual({ page: 0, dx: 0, dy: -8 });
  expect(landing([10, 790, 60, 830], 0, 2, PITCH, true)).toEqual({ page: 1, dx: 0, dy: -PITCH + 18 });
  expect(landing([-30, 100, 20, 120], 0, 2, PITCH, true)).toEqual({ page: 0, dx: 30, dy: 0 });
  // Past the first and the last page there is no other to go to.
  expect(landing([10, -90, 60, -50], 0, 2, PITCH, true)).toEqual({ page: 0, dx: 0, dy: 90 });
  expect(landing([10, 850, 60, 890], 1, 2, PITCH, true)).toEqual({ page: 1, dx: 0, dy: -98 });
});

test("a photo may hang over the edge, never go out of sight", () => {
  expect(landing([-40, 100, 160, 200], 0, 1, PITCH, false)).toEqual({ page: 0, dx: 0, dy: 0 });
  expect(landing([-300, 100, -100, 200], 0, 1, PITCH, false)).toEqual({ page: 0, dx: 200, dy: 0 });
  // One as big as the page can still be moved.
  expect(landing([50, 60, 662, 852], 0, 1, PITCH, false)).toEqual({ page: 0, dx: 0, dy: 0 });
});

test("ink lost by an earlier version is found on the page where it was dropped", () => {
  const seen = stroke("seen", [10, 700], [20, 795]), word = stroke("word", [100, 900], [150, 930]), minus = stroke("minus", [80, 798], [90, 799]);
  const { before, after } = strayInk([seen, word, minus], 0, ["a", "b"], PITCH);
  expect(before.map((s) => s.id)).toEqual(["word", "minus"]);
  expect(after.every((s) => s.page_id === "b")).toBe(true);
  // Pushed in by ten to show the minus, and both by the same: what was written keeps its shape.
  expect(after.map((s) => s.points[0])).toEqual([[100, 102, 0.5], [80, 0, 0.5]]);
  // Found once, there is nothing more to find.
  expect(strayInk(after, 1, ["a", "b"], PITCH).before).toEqual([]);
});

test("ink begun outside the paper is not brought in", () => {
  expect(strayInk([stroke("below", [10, 797], [50, 800]), stroke("last", [10, 900], [20, 905])], 0, ["a"], PITCH).before).toEqual([]);
  expect(strayInk([stroke("gap", [10, 797], [50, 800])], 0, ["a", "b"], PITCH).before).toEqual([]);
});

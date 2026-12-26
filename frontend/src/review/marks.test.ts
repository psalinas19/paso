import { expect, test } from "vitest";
import type { Review } from "../db";
import type { Step, StepStatus } from "./api";
import type { Box } from "../strokes/geometry";
import { groupRows, markAnchor, markAt, marksFor, placeByBoxes, placeSteps, type Inked } from "./marks";

const ink = (id: string, x0: number, y0: number, x1: number, y1: number): Inked => ({ id, box: [x0, y0, x1, y1] });
const ids = (rows: Inked[][]) => rows.map((row) => row.map((s) => s.id));

test("strokes are grouped into the lines they were written on", () => {
  const page = [
    ink("a1", 100, 100, 130, 112), ink("a2", 135, 102, 160, 111), ink("a=", 165, 105, 175, 108),
    ink("b1", 100, 130, 150, 142), ink("b2", 155, 128, 190, 143),
    ink("c1", 100, 160, 180, 172),
  ];
  expect(ids(groupRows(page))).toEqual([["a1", "a2", "a="], ["b1", "b2"], ["c1"]]);
  // Written order does not matter, only where the ink is.
  expect(ids(groupRows([...page].reverse()))).toEqual([["a1", "a2", "a="], ["b1", "b2"], ["c1"]]);
});

test("a fraction is one line, and a descender does not join two lines", () => {
  const fraction = [ink("num", 100, 100, 130, 110), ink("bar", 98, 112, 132, 113), ink("den", 100, 115, 130, 126), ink("eq", 140, 110, 150, 114)];
  expect(groupRows(fraction)).toHaveLength(1);
  // A "y" on the first line reaches down into the second line's band.
  const lines = [ink("x", 100, 100, 110, 112), ink("y", 115, 100, 125, 131), ink("next", 100, 128, 160, 140)];
  expect(ids(groupRows(lines))).toEqual([["x", "y"], ["next"]]);
});

test("a fraction with room around its bar is still one line, and signs do not join two", () => {
  // y = A/(s+1), with 6 units between the bar and what is above and below it; then another line.
  const page = [
    ink("y", 100, 118, 110, 134), ink("=1", 116, 122, 126, 123), ink("=2", 116, 127, 126, 128),
    ink("A", 140, 100, 150, 116), ink("bar", 134, 122, 162, 123), ink("s", 136, 129, 144, 138), ink("1", 154, 128, 157, 144),
    ink("B", 100, 160, 110, 176), ink("-", 116, 168, 126, 169), ink("2", 132, 160, 142, 176),
  ];
  expect(groupRows(page).map((row) => row.length)).toEqual([7, 3]);
});

test("an exponent belongs to the line it is raised over", () => {
  const page = [ink("y", 100, 106, 110, 124), ink("e", 130, 108, 140, 118), ink("x", 142, 94, 150, 104), ink("C", 170, 102, 180, 118)];
  expect(groupRows(page)).toHaveLength(1);
});

test("steps are placed only when there is exactly one line for each", () => {
  const three = [ink("a", 100, 100, 160, 112), ink("b", 100, 130, 160, 142), ink("c", 100, 160, 160, 172)];
  expect(placeSteps(["s1", "s2", "s3"], three)).toEqual({ s1: ["a"], s2: ["b"], s3: ["c"] });
  // One line too many or too few: somewhere a line was split or two were joined.
  // Guessing where would put a mark on the wrong line, so nothing is placed.
  expect(placeSteps(["s1", "s2"], three)).toBeNull();
  expect(placeSteps(["s1", "s2", "s3", "s4"], three)).toBeNull();
  expect(placeSteps([], three)).toBeNull();
});

const step = (id: string, relation = "equivalent"): Step => ({ id, latex: id, sympy: null, kind: "equation", relation, derives_from: [], confidence: 1, legible: true, notes: null });
const review = (id: string, created: number, statuses: StepStatus[], strokes: Record<string, string[]> | null, extra: Partial<Review> = {}): Review => {
  const steps = statuses.map((_, i) => step(`s${i + 1}`, i === 0 ? "given" : "equivalent"));
  return {
    id, notebook_id: "n", page_id: "p", box: [0, 0, 1, 1], created_at: created,
    recognition: { steps, model: "m", warnings: [] },
    verification: { steps: statuses.map((status, i) => ({ step_id: `s${i + 1}`, status, detail: "", method_used: "", depends_on_error: null })) },
    cost_usd: 0, month_spend_usd: 0, budget_usd: 20,
    stroke_ids: strokes ? Object.values(strokes).flat() : ["a", "b", "c"],
    step_strokes: strokes,
    ...extra,
  };
};
const all = () => true;

test("each checked step gets its mark; problem data gets none", () => {
  const marks = marksFor([review("r", 1, ["correct", "correct", "error"], { s1: ["a"], s2: ["b"], s3: ["c"] })], all);
  expect(marks.map((m) => [m.stepId, m.tone, m.strokeIds])).toEqual([["s2", "correct", ["b"]], ["s3", "error", ["c"]]]);
});

test("a review whose steps could not be placed gets one badge and no line marks", () => {
  const [badge, ...rest] = marksFor([review("r", 1, ["correct", "correct", "error"], null)], all);
  expect(rest).toEqual([]);
  expect([badge.stepId, badge.tone, badge.errors]).toEqual([null, "error", 1]);
  expect(marksFor([review("r", 1, ["correct", "correct"], null)], all)[0].tone).toBe("correct");
  expect(marksFor([review("r", 1, ["correct", "unverifiable"], null)], all)[0].tone).toBe("correct");
});

test("the newest review of the same ink wins", () => {
  const older = review("old", 1, ["correct", "error"], { s1: ["a"], s2: ["b"] });
  const newer = review("new", 2, ["correct", "correct"], { s1: ["a"], s2: ["b"] });
  const elsewhere = review("other", 0, ["correct", "error"], { s1: ["x"], s2: ["y"] });
  const marks = marksFor([older, elsewhere, newer], all);
  expect(marks.map((m) => [m.reviewId, m.tone])).toEqual([["new", "correct"], ["other", "error"]]);
});

test("ink erased after the review turns its marks stale, and gone ink has no mark", () => {
  const r = review("r", 1, ["correct", "correct", "error"], { s1: ["a"], s2: ["b"], s3: ["c"] });
  // The line with the error was erased: what is left no longer matches the verdict.
  const stale = marksFor([r], (id) => id !== "c");
  expect(stale.map((m) => [m.stepId, m.tone])).toEqual([["s2", "stale"]]);
  expect(marksFor([r], () => false)).toEqual([]);
  // Reviews saved before marks existed carry no strokes and draw nothing.
  expect(marksFor([{ ...r, stroke_ids: undefined }], all)).toEqual([]);
});

test("a mark sits in the left margin of its line, or at its end when there is no room", () => {
  expect(markAnchor([100, 200, 300, 220], false, 612)).toEqual([87, 210]);
  expect(markAnchor([8, 200, 300, 220], false, 612)).toEqual([313, 210]); // would fall off the page
  const [x, y] = markAnchor([100, 200, 300, 260], true, 612); // the badge: top-right corner
  expect(x).toBeGreaterThan(300);
  expect(y).toBeLessThan(200);
});

test("a tap finds the nearest mark within reach", () => {
  const placed = [{ name: "a", anchor: [50, 50] as [number, number] }, { name: "b", anchor: [70, 50] as [number, number] }];
  expect(markAt(placed, 52, 51, 10)?.name).toBe("a");
  expect(markAt(placed, 64, 50, 10)?.name).toBe("b");
  expect(markAt(placed, 120, 50, 10)).toBeUndefined();
});

test("the model's approximate boxes place steps the ink alone cannot tell apart", () => {
  // Three written lines read as two steps: the first one takes two lines.
  const ink: Inked[] = [
    { id: "a", box: [100, 100, 300, 112] }, { id: "b", box: [100, 130, 300, 142] },
    { id: "c1", box: [100, 200, 190, 212] }, { id: "c2", box: [200, 200, 300, 212] },
  ];
  const selection: Box = [100, 100, 300, 212]; // the image adds 12 of margin on every side
  const at = (top: number, bottom: number, x0 = 0, x1 = 1) => ({ x0, x1, y0: (top - 88) / 136, y1: (bottom - 88) / 136 });
  const steps = [{ id: "s1", box: at(95, 146) }, { id: "s2", box: at(193, 218) }];

  expect(placeSteps(["s1", "s2"], ink)).toBeNull();
  expect(placeByBoxes(steps, ink, selection)).toEqual({ s1: ["a", "b"], s2: ["c1", "c2"] });
  // Two steps written side by side on one line.
  const beside = [steps[0], { id: "s2", box: at(193, 218, 0, 0.48) }, { id: "s3", box: at(193, 218, 0.5, 1) }];
  expect(placeByBoxes(beside, ink, selection)).toEqual({ s1: ["a", "b"], s2: ["c1"], s3: ["c2"] });
});

test("boxes that do not fit the page place nothing: better one badge than a mark on the wrong line", () => {
  const line = (id: string, y: number): Inked[] => [0, 1, 2, 3].map((i) => ({ id: `${id}${i}`, box: [100 + i * 50, y, 140 + i * 50, y + 12] }));
  const ink = [...line("a", 100), ...line("b", 140)];
  const selection: Box = [100, 100, 290, 152];
  const whole = { x0: 0, x1: 1 };

  expect(placeByBoxes([{ id: "s1", box: null }, { id: "s2" }], ink, selection)).toBeNull(); // positions not asked for
  expect(placeByBoxes([{ id: "s1", box: { ...whole, y0: 0, y1: 0.4 } }], ink, selection)).toBeNull(); // half the ink unexplained
  // One box cut into the middle of a line the other also holds.
  const tangled = [{ id: "s1", box: { ...whole, y0: 0, y1: 1 } }, { id: "s2", box: { x0: 0.3, x1: 0.5, y0: 0.1, y1: 0.35 } }];
  expect(placeByBoxes(tangled, ink, selection)).toBeNull();
});

import { expect, test } from "vitest";
import { barPlace } from "./barPlace";

const bar = { width: 300, height: 52 }, room = { top: 64, width: 1000, height: 700 };

test("it goes above what was written, clear of its handles", () => {
  expect(barPlace([400, 300, 600, 400], bar, room, false)).toEqual({ x: 350, y: 230 });
});

test("under it when the toolbar is in the way", () => {
  expect(barPlace([400, 100, 600, 200], bar, room, false)).toEqual({ x: 350, y: 218 });
});

test("over it, still on screen, when the selection is taller than the page in view", () => {
  const at = barPlace([100, 70, 900, 690], bar, room, false)!;
  expect(at.y).toBeGreaterThan(64);
  expect(at.y + bar.height).toBeLessThanOrEqual(700);
});

test("never past an edge, even in a narrow half of the screen", () => {
  expect(barPlace([950, 300, 990, 340], bar, room, false)!.x).toBe(692);
  expect(barPlace([0, 300, 20, 340], bar, room, false)!.x).toBe(8);
  expect(barPlace([0, 300, 200, 340], { width: 500, height: 100 }, { ...room, width: 400 }, false)!.x).toBe(8);
});

test("a photo has its knob above: the bar goes under, or beyond the knob", () => {
  expect(barPlace([400, 300, 600, 400], bar, room, true)!.y).toBe(418);
  expect(barPlace([400, 300, 600, 680], bar, room, true)!.y).toBe(178);
});

test("out of sight with its selection", () => {
  expect(barPlace([400, -300, 600, -20], bar, room, false)).toBeNull();
  expect(barPlace([400, 720, 600, 800], bar, room, false)).toBeNull();
});

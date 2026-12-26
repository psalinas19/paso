import { describe, expect, it } from "vitest";
import type { PlotTree } from "./evaluate";
import { evaluate } from "./evaluate";
import { facesOf, project, sampleSurface, START, turn, widen } from "./surface";

const x: PlotTree = { v: 1 }, y: PlotTree = { v: 2 }, n = (value: number): PlotTree => ({ n: value });
const saddle: PlotTree = { op: "+", args: [{ op: "^", args: [x, n(2)] }, { op: "*", args: [n(-1), { op: "^", args: [y, n(2)] }] }] };

describe("a surface", () => {
  it("takes each variable for itself", () => {
    expect(evaluate(saddle, 3, 2)).toBe(5);
    // Asked for as a curve it has no value, instead of the value of something else.
    expect(evaluate(saddle, 3)).toBeNaN();
  });
  it("is sampled over the whole square, and its range is the one it has", () => {
    const s = sampleSurface(saddle, START, 10);
    expect([s.z0, s.z1]).toEqual([-25, 25]);
    expect(s.z[0]).toBe(0); // (-5, -5)
    expect(s.z[5]).toBe(-25); // (0, -5)
    expect(s.z[5 * 11]).toBe(25); // (-5, 0)
    expect(facesOf(s, START)).toHaveLength(100);
  });
  it("leaves a hole where there is no value or it shoots off", () => {
    const log = sampleSurface({ f: "log", args: [x] }, START, 10);
    expect(facesOf(log, START)).toHaveLength(40); // x > 0 only
    const pole = sampleSurface({ op: "^", args: [{ op: "+", args: [{ op: "^", args: [x, n(2)] }, { op: "^", args: [y, n(2)] }, n(1e-9)] }, n(-1)] }, START, 44);
    expect(pole.z1).toBeLessThan(10);
    expect(facesOf(pole, START).every((f) => f.level >= 0 && f.level <= 1)).toBe(true);
  });
  it("gives a constant some room, and nothing at all when it has no values", () => {
    const flat = sampleSurface(n(3), START, 4);
    expect([flat.z0, flat.z1]).toEqual([2, 4]);
    expect(facesOf(sampleSurface({ f: "log", args: [n(-1)] }, START, 4), START)).toEqual([]);
  });
  it("is painted from the back to the front", () => {
    const depths = facesOf(sampleSurface(saddle, START, 8), START).map((f) => f.depth);
    expect(depths).toEqual([...depths].sort((a, b) => a - b));
  });
  it("seen from above, x goes right and y goes up", () => {
    const above = { yaw: 0, pitch: Math.PI / 2 };
    const [right, up] = project(above, 1, 0.5, 0);
    expect(right).toBeCloseTo(1);
    expect(up).toBeCloseTo(0.5);
    // The higher of two points is the nearer one.
    expect(project(above, 0, 0, 1)[2]).toBeGreaterThan(project(above, 0, 0, -1)[2]);
  });
  it("turns with the finger without tipping over", () => {
    expect(turn(START, 0, 9).pitch).toBe(Math.PI / 2);
    expect(turn(START, 0, -9).pitch).toBe(-0.2);
    expect(turn(START, 0.5, 0).yaw).toBeCloseTo(START.yaw + Math.PI / 2);
    expect(widen(START, 2).half).toBe(10);
    expect(widen({ ...START, half: 1e4 }, 2).half).toBe(1e4);
  });
});

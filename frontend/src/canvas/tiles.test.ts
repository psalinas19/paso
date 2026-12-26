import { describe, expect, it } from "vitest";
import { tileKey, tileSize, tilesAround } from "./tiles";

const around = (view: { s: number; tx: number; ty: number }, margin = 0, s = view.s, dpr = 2) => tilesAround(view, s, dpr, 1180, 820, 5000, margin);

describe("tilesAround", () => {
  it("covers every point in sight where there is notebook", () => {
    for (const view of [{ s: 1.9, tx: 8, ty: 76 }, { s: 1.9, tx: 8, ty: -3333.5 }, { s: 6, tx: -1500, ty: -9000 }, { s: 0.7, tx: 300, ty: -40 }]) {
      const keys = new Set(around(view).map(tileKey)), [w, h] = tileSize(2);
      for (let x = 0; x < 1180; x += 37) {
        for (let y = 0; y < 820; y += 29) {
          const docX = x - view.tx, docY = y - view.ty;
          if (docX < 0 || docX >= 612 * view.s || docY < 0 || docY >= 5000 * view.s) continue;
          expect(keys).toContain(tileKey({ col: Math.floor((docX * 2) / w), row: Math.floor((docY * 2) / h) }));
        }
      }
    }
  });

  it("has none outside the notebook, whatever the margin", () => {
    const all = around({ s: 1, tx: 284, ty: 76 }, 2);
    expect(Math.min(...all.map((t) => t.col))).toBe(0);
    expect(Math.min(...all.map((t) => t.row))).toBe(0);
    expect(Math.max(...all.map((t) => t.col))).toBe(1); // 612 px of page in tiles of 512
  });

  it("finds the tiles of another scale that are in sight, in the middle of a pinch", () => {
    // Twice as close: half as much of the notebook is in sight.
    const near = around({ s: 2, tx: 0, ty: -2000 }, 0, 1), rows = near.map((t) => t.row);
    expect(Math.min(...rows)).toBe(3); // 1000 px down, at the scale they were drawn
    expect(Math.max(...rows)).toBe(5);
  });

  it("keeps few enough for the memory of a tablet", () => {
    const [w, h] = tileSize(2), bytes = around({ s: 6, tx: -1000, ty: -9000 }, 2).length * w * h * 4;
    expect(bytes).toBeLessThan(180e6);
  });
});

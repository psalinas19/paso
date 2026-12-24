import { expect, test } from "vitest";
import type { Cell, Page } from "../db";
import { cellItems, pageSvg, pngSize } from "./scene";

// A 2 × 1 PNG: only its header matters.
const PNG = `data:image/png;base64,${btoa("\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x02\0\0\0\x01\x08\x06\0\0\0")}`;
const cell = (more: Partial<Cell> = {}): Cell => ({ id: "c", notebook_id: "n", page_id: "p", x: 10, y: 20, w: 100, code: "print(1)", output: null, updated_at: 0, ...more });
const page: Page = { id: "p", notebook_id: "n", position: 0, background: "grid" };

test("a cell is laid out as its code, what it printed and its plots, one under another", () => {
  expect(pngSize(PNG)).toEqual([2, 1]);
  expect(pngSize("data:image/png;base64,AAAA")).toBeNull();
  const items = cellItems(cell({ code: "x".repeat(40), output: { ok: true, text: "1", images: [PNG] } }));
  const texts = items.filter((i) => i.kind === "text");
  expect(texts.length).toBe(4); // the long line wraps in three
  const image = items.at(-1)!;
  expect(image).toMatchObject({ kind: "image", x: 10, w: 100, h: 50 });
  expect((image as { y: number }).y).toBeGreaterThan(texts.at(-1)!.y);
});

test("a page as SVG carries its picture, its lines, its ink and its cells, with the text escaped", () => {
  const stroke = { id: "s", page_id: "p", tool: "highlighter", color: "#ffd400", size: 12, points: [[10, 10, 0.5, 0], [60, 12, 0.5, 5], [90, 40, 0.5, 9]], bbox: [10, 10, 90, 40] };
  const svg = pageSvg({ page, strokes: [stroke as never], cells: [cell({ code: "a < b & c" })] }, { type: "image/jpeg", data: new Uint8Array([1, 2, 3]).buffer });
  expect(svg).toContain('href="data:image/jpeg;base64,AQID"');
  expect(svg).toContain('fill-opacity="0.35"');
  expect(svg).toContain("a &#60; b &#38; c");
  expect(svg).not.toMatch(/NaN|undefined/);
});

import { describe, expect, it } from "vitest";
import type { Photo } from "../db";
import type { XY } from "../strokes/geometry";
import { cropped, draggedAngle, hitsPhoto, inLasso, MIN_SIDE, photoAt, photoBox, placed, transformed, withAngle } from "./photos";

const photo = (angle = 0, z = 1): Photo => ({
  id: `p${z}`, notebook_id: "n", page_id: "a", x: 100, y: 100, w: 200, code: "", updated_at: 1,
  picture: { asset_id: "s", h: 100, crop: [0, 0, 1, 1], angle, z },
});
const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));
const stretch = (sx: number, sy: number, [ax, ay]: XY) => (x: number, y: number): XY => [ax + (x - ax) * sx, ay + (y - ay) * sy];

describe("a photo on the page", () => {
  it("has the box of what is seen, turned or not", () => {
    near(photoBox(photo()), [100, 100, 300, 200]);
    near(photoBox(photo(90)), [150, 50, 250, 250]);
  });
  it("is touched where it is seen, and the top one first", () => {
    expect(hitsPhoto(photo(), 110, 110)).toBe(true);
    expect(hitsPhoto(photo(90), 110, 110)).toBe(false);
    expect(photoAt([photo(0, 2), photo(0, 7), photo(0, 3)], 200, 150)?.id).toBe("p7");
    expect(photoAt([photo()], 5, 5)).toBeUndefined();
  });
  it("is taken by a lasso that goes around most of it", () => {
    expect(inLasso(photo(), [[90, 90], [310, 90], [310, 210], [90, 210]])).toBe(true);
    expect(inLasso(photo(), [[90, 90], [180, 90], [180, 210], [90, 210]])).toBe(false);
  });
  it("moves and stretches exactly as its box does", () => {
    near(photoBox(transformed(photo(), (x, y) => [x + 7, y - 4])), [107, 96, 307, 196]);
    for (const angle of [0, 90, 180, 270]) {
      const p = photo(angle), b = photoBox(p), f = stretch(1.5, 0.5, [b[0], b[1]]);
      near(photoBox(transformed(p, f)), [...f(b[0], b[1]), ...f(b[2], b[3])]);
    }
    // In proportion, whatever its angle.
    const p = photo(30), b = photoBox(p), f = stretch(2, 2, [b[0], b[1]]);
    near(photoBox(transformed(p, f)), [...f(b[0], b[1]), ...f(b[2], b[3])]);
  });
  it("cannot be made too small to grab, nor turned inside out", () => {
    const tiny = transformed(photo(), stretch(0.001, 0.001, [100, 100]));
    expect([tiny.w, tiny.picture.h]).toEqual([2 * MIN_SIDE, MIN_SIDE]);
    expect(transformed(photo(), stretch(-1, 1, [100, 100])).w).toBe(200);
  });
  it("turns with the knob and holds on to straight angles", () => {
    expect(draggedAngle(photo(), [200, 50], [300, 150])).toBeCloseTo(90);
    expect(draggedAngle(photo(), [200, 50], [203, 50])).toBe(0);
    expect(withAngle(photo(270), 360).picture.angle).toBe(0);
    expect(withAngle(photo(), -90).picture.angle).toBe(270);
  });
  it("cropping leaves what was in view where it was, and can be undone by showing all again", () => {
    const right = cropped(photo(), [0.5, 0, 0.5, 1]);
    near(photoBox(right), [200, 100, 300, 200]);
    near(photoBox(cropped(right, [0, 0, 1, 1])), photoBox(photo()));
    // Turned a quarter, the right half of the picture is the lower half of what is seen.
    near(photoBox(cropped(photo(90), [0.5, 0, 0.5, 1])), [150, 150, 250, 250]);
    const p = photo(37);
    near(photoBox(cropped(cropped(p, [0.2, 0.1, 0.3, 0.6]), [0, 0, 1, 1])), photoBox(p));
  });
  it("lands whole on the page, near where it was asked for", () => {
    const wide = placed(4000, 3000, [600, 780]);
    expect(wide.x + wide.w).toBeLessThanOrEqual(600);
    expect(wide.y + wide.h).toBeLessThanOrEqual(780);
    expect(wide.w / wide.h).toBeCloseTo(4 / 3);
  });
});

import { expect, test } from "vitest";
import type { Page, Review } from "../db";
import { buildMap, layout, textOfReview, type Source } from "./graph";

const source = (id: string, text: string, imported = ""): Source => ({
  page: { id, notebook_id: "n", position: 0, background: "grid", ...(imported ? { text: imported } : {}) }, title: `Apuntes, página ${id}`, subject: "ED", text: `${text}\n${imported}`,
});

test("pages about the same thing are linked, by formulas or by words", () => {
  const map = buildMap([
    source("1", "Eq(LaplaceTransform(y(t), t, s), 1/(s + 1))"),
    source("2", "", "La transformada de Laplace convierte una EDO en álgebra."),
    source("3", "Matrix([[1, 2], [3, 4]])"),
    source("4", "x + 1"),
  ]);
  const laplace = map.concepts.find((c) => c.name === "Transformada de Laplace")!;
  expect(laplace.pages).toEqual(["1", "2"]);
  expect(map.pages.find((p) => p.id === "1")!.related).toEqual(["2"]);
  expect(map.pages.find((p) => p.id === "3")!.related).toEqual([]);
  expect(map.pages.map((p) => p.id)).toEqual(["1", "2", "3"]); // nothing is known of the fourth
});

test("a word becomes a concept only when a few imported pages share it", () => {
  const pages = ["Turbinas hidráulicas y ejercicios", "Eficiencia de las turbinas, ejercicios", "Bombas, ejercicios", "Válvulas", "Tuberías"].map((t, i) => source(String(i), "", t));
  const names = buildMap(pages).concepts.map((c) => c.name);
  expect(names).toEqual(["Turbinas"]); // not "ejercicios", which says nothing, nor what appears once
});

test("what a review says of its page includes the topics it was filed under", () => {
  const review = { recognition: { steps: [{ latex: "y''", sympy: "Derivative(y(t), (t, 2))" }] }, hint: { topic: "Fracciones parciales" } } as unknown as Review;
  const map = buildMap([{ page: { id: "1" } as Page, title: "", subject: "", text: textOfReview(review) }]);
  expect(map.concepts.map((c) => c.name)).toEqual(expect.arrayContaining(["Derivadas", "EDO de segundo orden", "Fracciones parciales"]));
});

test("the layout is stable, stays inside and puts linked nodes nearer", () => {
  const ids = ["a", "b", "c", "d", "e", "f"], links: [string, string][] = [["a", "b"], ["b", "c"], ["a", "c"], ["d", "e"], ["e", "f"], ["d", "f"]];
  const one = layout(ids, links);
  expect(layout(ids, links)).toEqual(one);
  for (const { x, y } of one.values()) expect(Math.min(x, y, 1000 - x, 1000 - y)).toBeGreaterThanOrEqual(0);
  const far = (p: string, q: string) => Math.hypot(one.get(p)!.x - one.get(q)!.x, one.get(p)!.y - one.get(q)!.y);
  expect(far("a", "b")).toBeLessThan(far("a", "e"));
  expect(layout([], []).size).toBe(0);
});

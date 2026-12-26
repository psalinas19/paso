import { expect, test } from "vitest";
import { colorOf, freeColor, guessTemplate, SUBJECT_COLORS } from "./names";

test("what a subject is reviewed as is guessed from its name, and only when it is clear", () => {
  expect(guessTemplate("Ecuaciones Diferenciales")).toBe("ed");
  expect(guessTemplate("EDO")).toBe("ed");
  expect(guessTemplate("Circuitos Eléctricos I")).toBe("circuitos1");
  expect(guessTemplate("Métodos numéricos")).toBe("metodos");
  expect(guessTemplate("Dinámica")).toBe("dinamica");
  for (const other of ["Cálculo Diferencial", "Termodinámica", "Dinámica de sistemas", "Redes", ""]) expect(guessTemplate(other)).toBe("generic");
});

test("a new subject takes a colour nobody has, while there are any", () => {
  const taken: { name: string; color?: number }[] = [];
  for (const _ of SUBJECT_COLORS) taken.push({ name: "x", color: freeColor(taken) });
  expect(new Set(taken.map(colorOf)).size).toBe(SUBJECT_COLORS.length);
  expect(SUBJECT_COLORS[freeColor(taken)]).toBeDefined();
  // One from another device has none: always the same for the same name.
  expect(colorOf({ name: "Redes" })).toBe(colorOf({ name: "Redes" }));
});

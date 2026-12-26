import { expect, test } from "vitest";
import { withMinus } from "./merge";

test("a negative number is written with a minus sign, and nothing else changes", () => {
  expect(withMinus("La diferencia es -4.")).toBe("La diferencia es \u22124.");
  expect(withMinus("x = -2.5, y = (-3)")).toBe("x = \u22122.5, y = (\u22123)");
  expect(withMinus("semestre 2026-2, paso-a-paso")).toBe("semestre 2026-2, paso-a-paso");
});

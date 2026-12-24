import "fake-indexeddb/auto";
import { expect, test, vi } from "vitest";
import { db } from "../db";
import { fitOnPage, importFiles, textOf } from "./document";

test("a page of another shape is fitted whole and centred", () => {
  expect(fitOnPage(612, 792)).toEqual({ s: 1, x: 0, y: 0 });
  const wide = fitOnPage(1224, 792);
  expect(wide).toMatchObject({ s: 0.5, x: 0, y: 198 });
});

test("the text of a page comes back in lines", () => {
  expect(textOf([{ str: "Transformada" }, { str: "de  Laplace", hasEOL: true }, { str: "" , hasEOL: true }, { str: "y'' + y = 0" }])).toBe("Transformada de Laplace\ny'' + y = 0");
});

test("the closed files of other apps are refused saying how to export them, and leave nothing behind", async () => {
  vi.stubGlobal("navigator", { onLine: true });
  for (const [name, app] of [["Física.goodnotes", "GoodNotes"], ["clase.note", "Notability"], ["Sección.one", "OneNote"], ["hoja.sdocx", "Samsung Notes"]]) {
    await expect(importFiles([new File(["x"], name)], "s", () => {})).rejects.toThrow(app);
  }
  await expect(importFiles([new File(["x"], "tarea.docx")], "s", () => {})).rejects.toThrow("no es un PDF ni una imagen");
  expect(await db.notebooks.count()).toBe(0);
  vi.unstubAllGlobals();
});

import { expect, it } from "vitest";

/** Windows does not tell "Consent.tsx" from "consent.ts" in an import: it builds
 * here and in CI, and fails on the machine that publishes. */
it("no two modules differ only in upper and lower case", () => {
  const seen = new Map<string, string>();
  const clashes: string[] = [];
  for (const path of Object.keys(import.meta.glob("./**/*.{ts,tsx}"))) {
    const name = path.replace(/\.tsx?$/, "").toLowerCase();
    const other = seen.get(name);
    if (other) clashes.push(`${other} and ${path}`);
    seen.set(name, path);
  }
  expect(seen.size).toBeGreaterThan(50);
  expect(clashes).toEqual([]);
});

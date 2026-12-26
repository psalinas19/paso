import { beforeEach, expect, test, vi } from "vitest";

/** A device: its storage outlives each load of the app. */
let saved: Record<string, string>;
const ANA = { id: "a".repeat(32), email: "ana@example.com", token: "t-ana", url: "https://w.example" };
const BETO = { id: "b".repeat(32), email: "beto@example.com", token: "t-beto", url: "https://w.example" };

/** The app loaded anew, as after closing it. */
async function load() {
  vi.resetModules();
  return import("./space");
}

beforeEach(() => {
  saved = {};
  const storage = new Proxy(
    {
      getItem: (k: string) => saved[k] ?? null,
      setItem: (k: string, v: string) => void (saved[k] = String(v)),
      removeItem: (k: string) => void delete saved[k],
    },
    { ownKeys: () => Object.keys(saved), getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) },
  );
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", { location: { reload: vi.fn() }, dispatchEvent: vi.fn(), addEventListener: vi.fn() });
});

test("without an account everything stays under the names it always had", async () => {
  const { SPACE, own, session } = await load();
  expect(session).toBeNull();
  expect(SPACE).toBe("paso");
  expect(own("backend")).toBe("paso:backend");
  // Something else in its place, or half written, changes nothing.
  for (const junk of ["{", "[]", "null", '{"local":"otra","accounts":{"x":7}}']) {
    saved = { "paso:spaces": junk, "paso:session": junk };
    expect((await load()).SPACE).toBe("paso");
  }
});

test("two accounts on one device never share a database, and each finds its own again", async () => {
  (await load()).enter(ANA);
  const ana = await load();
  expect(ana.session).toEqual(ANA);
  const hers = ana.SPACE;
  expect(hers).not.toBe("paso");
  ana.leave();
  const nobody = await load();
  expect([nobody.session, nobody.SPACE]).toEqual([null, "paso"]);

  nobody.enter(BETO);
  const beto = await load();
  expect(new Set([hers, beto.SPACE, "paso"]).size).toBe(3);
  beto.leave();
  (await load()).enter({ ...ANA, token: "t-new" });
  const back = await load();
  expect([back.SPACE, back.session?.token]).toEqual([hers, "t-new"]);
});

test("notes written without an account become the account's where they are, and nobody else's", async () => {
  (await load()).enter(ANA, true);
  const ana = await load();
  expect(ana.SPACE).toBe("paso");
  ana.leave();
  // Whoever writes next without an account starts from nothing, not from Ana's notes.
  const nobody = await load(), empty = nobody.SPACE;
  expect(empty).not.toBe("paso");
  nobody.enter(BETO, true);
  expect((await load()).SPACE).toBe(empty);
  (await load()).leave();
  expect([empty, "paso"]).not.toContain((await load()).SPACE);
  // Entering again adopts nothing: her notes are where they were.
  (await load()).enter(ANA, true);
  expect((await load()).SPACE).toBe("paso");
});

test("a session the server closed keeps its notes open", async () => {
  (await load()).enter(ANA);
  const ana = await load();
  ana.expire();
  expect(ana.session?.token).toBe("");
  const later = await load();
  expect([later.session?.id, later.session?.token, later.SPACE]).toEqual([ANA.id, "", ana.SPACE]);
});

test("closing an old session does not touch one opened since in another tab", async () => {
  (await load()).enter(ANA);
  const old = await load();
  old.enter({ ...ANA, token: "t-new" }); // what the other tab wrote down
  old.expire();
  expect((await load()).session?.token).toBe("t-new");
});

test("forgetting an account takes what it kept beside its notes, and only that", async () => {
  (await load()).enter(ANA, true);
  saved["paso:backup-pending"] = "{}";
  saved["paso:tools"] = "{}";
  saved[`paso-${BETO.id}:shelf`] = "x";
  const { forgetSpace } = await load();
  forgetSpace(ANA.id);
  expect(Object.keys(saved).sort()).toEqual([`paso-${BETO.id}:shelf`, "paso:session", "paso:spaces", "paso:tools", "paso:welcomed"].sort());
  expect(JSON.parse(saved["paso:spaces"]).accounts).toEqual({});
});

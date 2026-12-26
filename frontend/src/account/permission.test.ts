import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { ApiError, postHint, streamChat } from "../review/api";
import { onConsentNeeded } from "./permission";

afterEach(() => vi.unstubAllGlobals());
const config = { url: "https://back.example", token: "secret" };

/** A server that refuses until they agree. */
function server(state: { agreed: boolean }) {
  const fetch = vi.fn(async (url: string, _init: RequestInit) => {
    if (!state.agreed) return new Response(JSON.stringify({ detail: "Antes hay que aceptar." }), { status: 428 });
    if (url.endsWith("/chat")) return new Response('event: done\ndata: {"cost_usd": 0}\n\n');
    return new Response(JSON.stringify({ id: "abc" }));
  });
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("navigator", { onLine: true });
  return fetch;
}

test("a yes sends what they had asked for, asking once for all that waits", async () => {
  const state = { agreed: false };
  const fetch = server(state);
  const ask = vi.fn(async () => (state.agreed = true));
  const stop = onConsentNeeded(ask);
  const [one, two] = await Promise.all([postHint(config, "abc"), postHint(config, "xyz")]);
  expect([one.id, two.id]).toEqual(["abc", "abc"]);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(4);
  // The same request, whole: how fast it was asked for goes again too.
  expect((fetch.mock.calls[3][1].body as FormData).get("effort")).toBe("high");

  state.agreed = false;
  await streamChat(config, "abc", "¿por qué?", () => {});
  expect(ask).toHaveBeenCalledTimes(2);
  stop();
});

test("a no sends nothing else and says why", async () => {
  const fetch = server({ agreed: false });
  const stop = onConsentNeeded(async () => false);
  await expect(postHint(config, "abc")).rejects.toThrow(new ApiError("Antes hay que aceptar.", 428));
  expect(fetch).toHaveBeenCalledTimes(1);
  stop();
});

test("both texts are of the same version, and the app finds it", async () => {
  vi.stubGlobal("localStorage", { getItem: () => null });
  const { TEXTS_VERSION } = await import("./Legal");
  expect(TEXTS_VERSION).toMatch(/^\d{4}-\d\d-\d\d$/);
  expect(readFileSync("src/account/legal/terminos.md", "utf8")).toContain(`Versión: ${TEXTS_VERSION}`);
});

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "node:test";
import { cleanEmail, cleanSource, forgetTable, YEAR } from "../src/list.js";
import * as main from "../src/worker.js";

const worker = main.default;

/** D1's few calls that are used, over a real SQLite. */
function d1() {
  const db = new DatabaseSync(":memory:");
  const prepare = (sql, args = []) => ({ bind: (...a) => prepare(sql, a), run: async () => db.prepare(sql).run(...args) });
  return { prepare, rows: () => db.prepare("SELECT * FROM people ORDER BY email").all() };
}
let env, open;
beforeEach(() => { forgetTable(); open = true; env = { DB: d1(), LIMIT: { limit: async () => ({ success: open }) } }; });

const SITE = "https://write.example";
const post = (path, data, headers = {}) =>
  worker.fetch(new Request(SITE + path, { method: "POST", body: typeof data === "string" ? data : JSON.stringify(data), headers: { Origin: SITE, "Content-Type": "application/json", ...headers } }), env);
const ana = { email: " Ana@Correo.MX ", adult: true, subject: "ecuaciones", ipad: true, source: "video-1", notice: "2026-12-26" };

test("whoever joins is kept once, with a clean address", async () => {
  assert.equal((await post("/api/join", ana)).status, 200);
  const again = await post("/api/join", { ...ana, subject: "calculo", source: "otro" });
  // The same answer: the page never tells who is on the list.
  assert.deepEqual([again.status, await again.json()], [200, { ok: true }]);
  const [row, ...more] = env.DB.rows();
  assert.equal(more.length, 0);
  assert.deepEqual([row.email, row.subject, row.ipad, row.source, row.notice], ["ana@correo.mx", "calculo", 1, "video-1", "2026-12-26"]);
});

test("nobody under 18, no bad address, no robot", async () => {
  assert.equal((await post("/api/join", { ...ana, adult: false })).status, 400);
  assert.equal((await post("/api/join", { ...ana, adult: "true" })).status, 400);
  for (const email of ["", "ana", "ana@", "ana@correo", "a b@correo.mx", "<a>@correo.mx", `${"a".repeat(250)}@correo.mx`, null, {}]) assert.equal((await post("/api/join", { ...ana, email })).status, 400);
  assert.equal((await post("/api/join", { ...ana, website: "http://spam" })).status, 200);
  assert.equal(env.DB.rows().length, 0);
});

test("what is not on the lists is not kept", async () => {
  await post("/api/join", { ...ana, subject: "<script>", source: "Un texto cualquiera", ipad: "sí" });
  const [row] = env.DB.rows();
  assert.deepEqual([row.subject, row.source, row.ipad], ["", "", null]);
  assert.equal(cleanSource("tiktok-3"), "tiktok-3");
  assert.equal(cleanEmail("a.b+c@uni.edu.mx"), "a.b+c@uni.edu.mx");
});

test("leaving deletes, and says the same to anyone", async () => {
  await post("/api/join", ana);
  assert.equal((await post("/api/leave", { email: "nadie@correo.mx" })).status, 200);
  assert.equal(env.DB.rows().length, 1);
  assert.equal((await post("/api/leave", { email: "ANA@correo.mx" })).status, 200);
  assert.equal(env.DB.rows().length, 0);
});

test("only this page may write, and not too often", async () => {
  assert.equal((await post("/api/join", ana, { Origin: "https://otra.example" })).status, 403);
  assert.equal((await post("/api/join", ana, { "Content-Type": "text/plain" })).status, 400);
  assert.equal((await post("/api/join", "{roto")).status, 400);
  assert.equal((await post("/api/join", { ...ana, source: "x".repeat(3000) })).status, 400);
  assert.equal((await worker.fetch(new Request(SITE + "/api/join"), env)).status, 405);
  assert.equal((await post("/api/people", {})).status, 404);
  open = false;
  assert.equal((await post("/api/join", ana)).status, 429);
});

test("after a year waiting, they are forgotten", async (t) => {
  await post("/api/join", ana);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + YEAR - 60_000 });
  await worker.scheduled({}, env);
  assert.equal(env.DB.rows().length, 1);
  t.mock.timers.tick(120_000);
  await worker.scheduled({}, env);
  assert.equal(env.DB.rows().length, 0);
});

test("the main file gives Cloudflare nothing but the handlers", () => assert.deepEqual(Object.keys(main), ["default"]));

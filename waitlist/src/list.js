// The waiting list: join it, leave it, and forget who has waited too long.
// Pages are static files; only /api/* gets here.

export const SUBJECTS = ["calculo", "ecuaciones", "algebra", "circuitos", "dinamica", "metodos", "otra"];
export const YEAR = 365 * 24 * 60 * 60 * 1000;

const answer = (status, body) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** The address as it is kept, or null when it cannot be one. */
export function cleanEmail(text) {
  if (typeof text !== "string") return null;
  const email = text.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>"(),;:\\]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(email) ? email : null;
}

/** Which video or post brought them, from ?de= in the link. Anything odd counts as none. */
export const cleanSource = (text) => (typeof text === "string" && /^[a-z0-9-]{1,30}$/.test(text) ? text : "");

let ready = false;
async function table(db) {
  if (ready) return;
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS people (email TEXT PRIMARY KEY, subject TEXT NOT NULL, ipad INTEGER, source TEXT NOT NULL, notice TEXT NOT NULL, joined_at INTEGER NOT NULL)",
  ).run();
  ready = true;
}
/** For the tests, which start over with an empty database. */
export const forgetTable = () => { ready = false; };

async function body(request) {
  if (!request.headers.get("Content-Type")?.startsWith("application/json")) return null;
  const text = await request.text();
  if (text.length > 2000) return null;
  try {
    const data = JSON.parse(text);
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

async function join(db, data, now) {
  const email = cleanEmail(data.email);
  if (!email) return answer(400, { error: "Revisa tu correo: parece incompleto." });
  if (data.adult !== true) return answer(400, { error: "Por ahora Write es solo para mayores de 18 años." });
  // People do not see this field; what fills in every field does.
  if (data.website) return answer(200, { ok: true });
  const subject = SUBJECTS.includes(data.subject) ? data.subject : "";
  const ipad = typeof data.ipad === "boolean" ? Number(data.ipad) : null;
  const notice = typeof data.notice === "string" ? data.notice.slice(0, 20) : "";
  await db.prepare(
    "INSERT INTO people (email, subject, ipad, source, notice, joined_at) VALUES (?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT (email) DO UPDATE SET subject = excluded.subject, ipad = excluded.ipad",
  ).bind(email, subject, ipad, cleanSource(data.source), notice, now).run();
  return answer(200, { ok: true });
}

async function leave(db, data) {
  const email = cleanEmail(data.email);
  if (!email) return answer(400, { error: "Revisa tu correo: parece incompleto." });
  await db.prepare("DELETE FROM people WHERE email = ?").bind(email).run();
  return answer(200, { ok: true });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const act = { "/api/join": join, "/api/leave": leave }[url.pathname];
    if (!act) return answer(404, { error: "No existe." });
    if (request.method !== "POST") return answer(405, { error: "No existe." });
    if (request.headers.get("Origin") !== url.origin) return answer(403, { error: "Abre la página otra vez e inténtalo de nuevo." });
    const { success } = await env.LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") ?? "" });
    if (!success) return answer(429, { error: "Van muchos intentos seguidos. Espera un minuto." });
    const data = await body(request);
    if (!data) return answer(400, { error: "No se entendió lo que llegó. Inténtalo de nuevo." });
    // The answer is the same whether the address was already there or not:
    // nobody can ask this page who is on the list.
    await table(env.DB);
    return act(env.DB, data, Date.now());
  },

  async scheduled(_event, env) {
    await table(env.DB);
    await env.DB.prepare("DELETE FROM people WHERE joined_at < ?").bind(Date.now() - YEAR).run();
  },
};

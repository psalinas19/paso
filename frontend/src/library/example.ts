// The notebook that comes with the app: an exercise already written, reviewed
// and explained, to see what Write does without spending anything. The verdicts
// are the verifier's (example.json is written by backend/tests/test_example.py);
// the handwriting is drawn here.
import { own } from "../account/space";
import { db, type Notebook, type Page, type Review } from "../db";
import type { CheckResponse } from "../review/api";
import { boxOf, unionBox } from "../strokes/geometry";
import type { Point, Stroke } from "../strokes/format";
import answer from "./example.json";

/** Each sign as the pen draws it, on a line one unit tall: [width, stroke, stroke…]. */
const SIGNS: Record<string, [number, ...[number, number][][]]> = {
  "3": [0.6, [[0.04, 0.14], [0.2, 0.02], [0.44, 0.06], [0.48, 0.24], [0.34, 0.42], [0.18, 0.47], [0.4, 0.5], [0.55, 0.68], [0.46, 0.92], [0.22, 1.01], [0.02, 0.88]]],
  "(": [0.3, [[0.28, -0.08], [0.1, 0.18], [0.04, 0.5], [0.1, 0.84], [0.28, 1.1]]],
  ")": [0.3, [[0.02, -0.08], [0.2, 0.18], [0.26, 0.5], [0.2, 0.84], [0.02, 1.1]]],
  x: [0.56, [[0.02, 0.46], [0.14, 0.42], [0.26, 0.7], [0.4, 1.0], [0.54, 0.94]], [[0.52, 0.42], [0.36, 0.6], [0.18, 0.84], [0.02, 1.0]]],
  "2": [0.6, [[0.06, 0.24], [0.14, 0.05], [0.36, 0.0], [0.5, 0.16], [0.44, 0.42], [0.24, 0.7], [0.04, 0.97], [0.26, 0.95], [0.58, 0.98]]],
  "5": [0.6, [[0.14, 0.04], [0.11, 0.24], [0.07, 0.46], [0.28, 0.38], [0.5, 0.5], [0.53, 0.76], [0.36, 0.98], [0.04, 0.95]], [[0.12, 0.05], [0.3, 0.05], [0.52, 0.01]]],
  "7": [0.58, [[0.03, 0.07], [0.26, 0.05], [0.55, 0.03], [0.44, 0.3], [0.28, 0.66], [0.2, 1.02]]],
  "-": [0.5, [[0.03, 0.56], [0.24, 0.54], [0.47, 0.55]]],
  "+": [0.52, [[0.02, 0.58], [0.26, 0.56], [0.5, 0.57]], [[0.27, 0.32], [0.26, 0.58], [0.25, 0.83]]],
  "=": [0.54, [[0.03, 0.44], [0.26, 0.42], [0.5, 0.44]], [[0.04, 0.7], [0.27, 0.69], [0.52, 0.7]]],
};
const LINES = ["3(x - 2) = 2x + 5", "3x - 2 = 2x + 5", "x = 7"];
const LEFT = 96, TOP = 90, TALL = 26, APART = 64;

/** A smooth pen stroke through a few points, with the hand's pressure: light, firm, light. */
function through(points: [number, number][]): Point[] {
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  const out: Point[] = [], per = 6, last = (points.length - 1) * per;
  for (let k = 0; k <= last; k++) {
    const i = Math.min(points.length - 2, Math.floor(k / per)), t = k / per - i;
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const mix = (n: 0 | 1) => 0.5 * (2 * b[n] + (c[n] - a[n]) * t + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * t * t + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * t ** 3);
    out.push([Math.round(mix(0) * 100) / 100, Math.round(mix(1) * 100) / 100, Math.round((0.42 + 0.16 * Math.sin((Math.PI * k) / last)) * 100) / 100]);
  }
  return out;
}

/** The strokes of each line of the exercise. */
export function handwriting(pageId: string, start: number): Stroke[][] {
  let n = 0;
  return LINES.map((line, row) => {
    let x = LEFT;
    const strokes: Stroke[] = [];
    for (const sign of line) {
      if (sign === " ") {
        x += TALL * 0.26;
        continue;
      }
      const [width, ...paths] = SIGNS[sign];
      // No two alike: a hand does not repeat itself.
      const lift = Math.sin(n * 2.4) * 1.1, lean = 0.03 * Math.sin(n * 1.7);
      for (const path of paths) {
        strokes.push({
          format_version: 1, id: crypto.randomUUID(), page_id: pageId, tool: "pen", color: "#111111", size: 1.8, scale: 1.4, created_at: start + n++,
          points: through(path.map(([px, py]) => [x + (px + lean * (1 - py)) * TALL, TOP + row * APART + lift + py * TALL])),
        });
      }
      x += (width + 0.2) * TALL;
    }
    return strokes;
  });
}

const CHAT: Review["chat"] = [
  { role: "user", content: "¿Por qué no puedo multiplicar solo la x?" },
  {
    role: "assistant",
    content: "Porque el 3 multiplica a **todo** lo que está en el paréntesis.\n\nPruébalo con un número: si $x = 4$, entonces $3(4 - 2) = 6$. Repartiendo bien, $3 \\cdot 4 - 6 = 6$. Multiplicando solo la $x$ saldría $3 \\cdot 4 - 2 = 10$.",
  },
];

/** Put the example under a subject. Returns where to open it. */
export async function createExample(subjectId: string): Promise<{ id: string; pageId: string; reviewId: string }> {
  const now = Date.now();
  const position = 1 + Math.max(-1, ...(await db.notebooks.filter((n) => n.subject_id === subjectId).toArray()).map((n) => n.position));
  const notebook: Notebook = { id: crypto.randomUUID(), subject_id: subjectId, title: "Ejemplo", position, example: true };
  const page: Page = { id: crypto.randomUUID(), notebook_id: notebook.id, position: 0, background: "grid" };
  const lines = handwriting(page.id, now), strokes = lines.flat();
  const steps = answer.recognition.steps.map((s) => s.id);
  const review: Review = {
    ...(structuredClone(answer) as unknown as Pick<CheckResponse, "recognition" | "verification" | "hint" | "explanation" | "solution">),
    id: crypto.randomUUID(), notebook_id: notebook.id, page_id: page.id, created_at: now, example: true,
    box: unionBox(strokes.map((s) => boxOf(s.points, s.size / 2))),
    stroke_ids: strokes.map((s) => s.id),
    step_strokes: Object.fromEntries(steps.map((id, i) => [id, lines[i].map((s) => s.id)])),
    chat: CHAT, cost_usd: 0, month_spend_usd: 0, budget_usd: 0,
  };
  await db.transaction("rw", [db.notebooks, db.pages, db.strokes, db.reviews], async () => {
    await db.notebooks.add(notebook);
    await db.pages.add(page);
    await db.strokes.bulkAdd(strokes);
    await db.reviews.add(review);
  });
  return { id: notebook.id, pageId: page.id, reviewId: review.id };
}

/** The example that is here, or a new one. Null when there is no subject to put it under. */
export async function openExample() {
  const here = await db.notebooks.filter((n) => !!n.example && !n.evicted).first();
  const review = here && (await db.reviews.where("notebook_id").equals(here.id).filter((r) => !!r.example).first());
  if (here && review) return { id: here.id, pageId: review.page_id, reviewId: review.id };
  const semesters = new Set((await db.semesters.toArray()).filter((s) => !s.archived).map((s) => s.id));
  const subject = await db.subjects.filter((s) => semesters.has(s.semester_id)).first();
  return subject ? createExample(subject.id) : null;
}

const KEY = "no-example";
/** An account that opens here for the first time but already uses Write elsewhere. */
export const skipExample = (accountId: string) => localStorage.setItem(`paso-${accountId}:${KEY}`, "1");
export const wantsExample = () => localStorage.getItem(own(KEY)) !== "1";

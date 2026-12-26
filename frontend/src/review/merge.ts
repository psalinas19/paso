import type { Review } from "../db";
import type { CheckResponse } from "./api";

/**
 * Fold the backend's answer to a correction or a hint into the review kept on
 * the iPad. The answer carries the review's whole current state, so it replaces
 * what was there; only the cost adds up.
 */
export function mergeReview(review: Review, response: CheckResponse, totalSeconds?: number): Review {
  return {
    ...review,
    timing: timingOf(response, totalSeconds) ?? review.timing,
    recognition: response.recognition,
    verification: response.verification,
    corrected: response.corrected ?? [],
    hint: response.hint ?? null,
    explanation: response.explanation ?? null,
    solution: response.solution ?? null,
    practice: practiceOf(response, review.practice),
    cost_usd: review.cost_usd + response.cost_usd,
    month_spend_usd: response.usage.month_spend_usd,
    budget_usd: response.usage.budget_usd,
    reported: response.reported ?? review.reported,
  };
}

/**
 * The exercise a review attempts, as the backend last described it. The streak
 * only comes with the call that scored the attempt, so an earlier one is kept.
 */
export function practiceOf(response: CheckResponse, before?: Review["practice"]): Review["practice"] {
  if (!response.exercise) return before;
  return { exercise: response.exercise, progress: response.progress ?? before?.progress ?? null };
}

/** Text with `$...$` maths, as the tutor writes it, split into plain and maths runs. */
export function splitMath(text: string): { math: boolean; text: string }[] {
  const parts = text.split("$");
  // An odd count of "$" means one is a literal dollar sign, not a delimiter: show the text as is.
  if (parts.length % 2 === 0) return [{ math: false, text }];
  return parts.map((part, i) => ({ math: i % 2 === 1, text: part })).filter((part) => part.text !== "");
}

/**
 * The one-line verdict at the top of a review. Says what was actually checked:
 * a page with only the problem on it has no errors because nothing was checked,
 * and calling that "all correct" would be false comfort.
 */
export function summarise(review: Pick<Review, "recognition" | "verification">): { tone: "ok" | "bad" | "idle"; text: string } {
  const status = new Map(review.verification.steps.map((v) => [v.step_id, v.status]));
  const derived = review.recognition.steps.filter((step) => step.relation !== "given");
  if (!derived.length) {
    return { tone: "idle", text: "Solo veo el enunciado: todavía no hay un desarrollo que revisar. Puedes pedir que te lo explique o ver la solución." };
  }
  const count = (wanted: string) => derived.filter((step) => (status.get(step.id) ?? "unverifiable") === wanted).length;
  const errors = count("error"), proved = count("correct"), unchecked = count("unverifiable");
  const steps = (n: number) => (n === 1 ? "un paso" : `${n} pasos`);
  if (errors) return { tone: "bad", text: `Encontré ${steps(errors)} con error.` };
  const rest = unchecked ? ` ${unchecked === 1 ? "Un paso no se pudo" : `${unchecked} pasos no se pudieron`} comprobar con matemáticas.` : "";
  if (!proved) return { tone: "idle", text: "No pude comprobar ningún paso con matemáticas." };
  return { tone: "ok", text: `Comprobé ${steps(proved)} y ${proved === 1 ? "se sigue" : "todos se siguen"} del anterior.${rest}` };
}

/** A minus sign for a negative number: a hyphen lets the line break between it and the number. */
export function withMinus(text: string): string {
  return text.replace(/(^|[\s(=:,])-(?=\d)/g, "$1\u2212");
}

/** How long a request took and where, or undefined when nothing was measured or nothing was called. */
export function timingOf(response: CheckResponse, totalSeconds?: number): Review["timing"] {
  if (totalSeconds === undefined) return undefined;
  return { total: totalSeconds, model: response.model_seconds ?? 0, verify: response.verify_seconds ?? 0 };
}

/** "Tardó 9 s: 7 s el modelo, 1 s comprobar, 1 s la conexión." */
export function describeTiming(timing: NonNullable<Review["timing"]>): string {
  const s = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)} s`;
  const network = Math.max(0, timing.total - timing.model - timing.verify);
  return `Tardó ${s(timing.total)}: ${s(timing.model)} el modelo, ${s(timing.verify)} comprobar, ${s(network)} la conexión.`;
}

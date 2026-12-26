// What is left and what each thing costs, as last told by the server. Kept on
// the device so that the price is beside its button from the first moment.
import { useSyncExternalStore } from "react";
import type { BackendConfig } from "../review/api";
import { getCredits, type Credits, type Movement, type Paid } from "./api";
import { own, session } from "./space";

export interface Purse {
  total: number;
  prices: Credits["prices"];
}

const KEY = own("credits");
const listeners = new Set<() => void>();
let purse: Purse | null = load();

function load(): Purse | null {
  if (!session) return null;
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return typeof saved?.total === "number" && saved.prices && typeof saved.prices === "object" ? saved : null;
  } catch {
    return null;
  }
}

function keep(next: Purse) {
  purse = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: it is asked for again next time.
  }
  for (const tell of listeners) tell();
}

/** Every answer that spends says what is left. */
export function noteCredits(total: unknown) {
  if (typeof total === "number" && purse && total !== purse.total) keep({ ...purse, total });
}

export async function refreshCredits(config: BackendConfig): Promise<Credits> {
  const now = await getCredits(config);
  keep({ total: now.total, prices: now.prices });
  return now;
}

/** Null on a personal server, or before the first answer: then no price is shown. */
export const usePurse = (): Purse | null =>
  useSyncExternalStore((tell) => {
    listeners.add(tell);
    return () => listeners.delete(tell);
  }, () => purse, () => purse);

export const credits = (n: number) => (n === 1 ? "1 crédito" : `${n} créditos`);

/** What an action costs, in words; undefined where nothing is charged by it. */
export function usePrice(action: Paid): string | undefined {
  const price = usePurse()?.prices[action];
  return price === undefined ? undefined : credits(price);
}

const ACTIONS: Record<Paid, string> = {
  check: "Revisión", plot: "Gráfica", correct: "Corregir una lectura", hint: "Pista",
  explain: "Explicación", solve: "Solución", chat: "Pregunta al tutor", practice: "Ejercicios de repaso",
};

/** A movement as one line of the list. */
export function describeMovement({ kind, action, note }: Movement): string {
  if (kind === "spent") return ACTIONS[action as Paid] ?? "Uso de IA";
  if (kind === "monthly") return "Créditos del mes";
  if (kind === "refund") return "Devueltos: dijiste que una revisión estaba mal";
  return note || (kind === "gift" ? "Créditos agregados" : "Ajuste");
}

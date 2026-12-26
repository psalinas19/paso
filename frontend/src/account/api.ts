// What the server says about an account (ADR 0021 and 0022).
import { ACCOUNTS_URL } from "./server";
import { call, request, type BackendConfig } from "../review/api";

/** Ask for a code. The answer is the same whether or not the address has an account. */
export const askCode = (email: string) => request<{ ok: boolean }>(`${ACCOUNTS_URL}/api/auth/code`, asJson({ email }));

export const openSession = (email: string, code: string, device: string) =>
  request<{ id: string; token: string; email: string }>(`${ACCOUNTS_URL}/api/auth/session`, asJson({ email, code, device }));

export const closeSession = (config: BackendConfig) => call(config, "/api/auth/session", { method: "DELETE" });

export interface Device {
  id: string;
  name: string;
  current: boolean;
  last_seen_at: string;
}

export const getAccount = (config: BackendConfig) => call<{ id: string; email: string; devices: Device[] }>(config, "/api/account");

export const closeDevice = (config: BackendConfig, id: string) => call(config, `/api/account/devices/${encodeURIComponent(id)}`, { method: "DELETE" });

export const deleteAccount = (config: BackendConfig, email: string) => call(config, "/api/account/delete", asJson({ email }));

/** They read the texts of `version`, are of age, and agree. */
export const giveConsent = (config: BackendConfig, version: string) => call(config, "/api/account/consent", asJson({ version, adult: true }));

export type Paid = "check" | "plot" | "correct" | "hint" | "explain" | "solve" | "chat" | "practice";

export interface Movement {
  kind: "monthly" | "gift" | "adjust" | "refund" | "spent";
  amount: number;
  action: string;
  note: string;
  created_at: string;
}

export interface Credits {
  total: number;
  /** Of those, the ones that go away on `renews_on`. */
  month: number;
  monthly_credits: number;
  /** A date: "2027-01-01". */
  renews_on: string;
  spent_today: number;
  daily_limit: number;
  prices: Partial<Record<Paid, number>>;
  movements: Movement[];
}

export const getCredits = (config: BackendConfig) => call<Credits>(config, "/api/credits");

/** Say that a review is wrong: what it cost comes back, up to a limit each month. */
export const reportReview = (config: BackendConfig, checkId: string, note: string, share: boolean) =>
  call<{ refunded: number; credits: number }>(config, `/api/checks/${encodeURIComponent(checkId)}/report`, asJson({ note, share }));

const asJson = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** What to call this device in the list of open sessions. */
export function deviceName(agent = navigator.userAgent, touch = navigator.maxTouchPoints): string {
  // An iPad says it is a Mac; no Mac has a touch screen.
  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && touch > 1)) return "iPad";
  if (/iPhone/.test(agent)) return "iPhone";
  if (/Android/.test(agent)) return "Android";
  if (/Windows/.test(agent)) return "PC con Windows";
  if (/Macintosh/.test(agent)) return "Mac";
  return "Navegador";
}

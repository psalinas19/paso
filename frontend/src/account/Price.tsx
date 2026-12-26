import { usePrice } from "./credits";
import type { Paid } from "./api";

/** The price beside the button that spends it. Nothing where credits are not used. */
export function Price({ of, short, plain }: { of: Paid; short?: boolean; plain?: boolean }) {
  const price = usePrice(of);
  if (!price) return null;
  // On the toolbar there is no room for the word: a coin says it.
  return short ? (
    <span className="price" aria-label={price}>
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><circle cx="7" cy="7" r="5.8" /><path d="M8.8 5.2a2.5 2.5 0 100 3.6" strokeLinecap="round" /></svg>
      {parseInt(price)}
    </span>
  ) : <span className="price">{plain ? " " : " · "}{price}</span>;
}

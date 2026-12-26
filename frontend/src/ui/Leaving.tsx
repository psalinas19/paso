import { useEffect, useRef, useState, type ReactNode } from "react";

/** How long something takes to go away, in ms. The same as `--leave` in index.css. */
export const LEAVE_MS = 180;

/**
 * What comes and goes: a panel, a window, a notice. When it is no longer given,
 * the last one stays for as long as it takes to leave, out of reach of a finger.
 */
export function Leaving({ children }: { children: ReactNode }) {
  const here = !!children, last = useRef<ReactNode>(null);
  if (here) last.current = children;
  const [gone, setGone] = useState(!here);
  useEffect(() => {
    if (here) return setGone(false);
    const timer = setTimeout(() => {
      last.current = null;
      setGone(true);
    }, LEAVE_MS);
    return () => clearTimeout(timer);
  }, [here]);
  if (!here && gone) return null;
  return <div className={here ? "staying" : "leaving"} inert={!here}>{last.current}</div>;
}

import type { ReactNode } from "react";

/** A line drawing for a button. The button carries the name. */
export function Icon({ children }: { children: ReactNode }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export const GearIcon = () => (
  <Icon>
    <path d="M10.4 5.2L10.6 2.9L13.4 2.9L13.6 5.2L15.7 6.0L17.5 4.6L19.4 6.5L18.0 8.3L18.8 10.4L21.1 10.6L21.1 13.4L18.8 13.6L18.0 15.7L19.4 17.5L17.5 19.4L15.7 18.0L13.6 18.8L13.4 21.1L10.6 21.1L10.4 18.8L8.3 18.0L6.5 19.4L4.6 17.5L6.0 15.7L5.2 13.6L2.9 13.4L2.9 10.6L5.2 10.4L6.0 8.3L4.6 6.5L6.5 4.6L8.3 6.0z" />
    <circle cx="12" cy="12" r="2.8" />
  </Icon>
);

export const PlusIcon = () => <Icon><path d="M12 5v14M5 12h14" /></Icon>;

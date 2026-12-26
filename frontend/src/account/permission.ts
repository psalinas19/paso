// The server refuses to send anything to the model until whoever asks has read
// how their work is used and said yes (428). This is what turns that refusal
// into a question, and a yes into the review they had asked for.

type Ask = () => Promise<boolean>;

let ask: Ask | null = null;
let asking: Promise<boolean> | null = null;

/** The app says how to ask. Returns how to stop. */
export function onConsentNeeded(how: Ask): () => void {
  ask = how;
  return () => {
    if (ask === how) ask = null;
  };
}

/** Ask once, however many requests are waiting for the answer. */
export function askConsent(): Promise<boolean> {
  asking ??= (ask ? ask() : Promise.resolve(false)).finally(() => (asking = null));
  return asking;
}

/** The answer of the server to whoever has not agreed yet. */
export const CONSENT_NEEDED = 428;

// Whose notes this device is showing (ADR 0023). Each account has a database of
// its own, and so does "nobody signed in": the same device can change hands
// without mixing a stroke. The one there always was, "paso", keeps its name.
//
// Which one is open is read ONCE, when the app loads, and never again: changing
// it is writing it down and loading the app anew. Read twice, a screen could
// send the notes of one person with the session of another.

export interface Session {
  /** The account's id on the server. */
  id: string;
  email: string;
  /** Empty when the server closed the session: the notes stay open, nothing is sent. */
  token: string;
  url: string;
}

interface Spaces {
  /** The database of whoever writes without an account. */
  local: string;
  /** The database of each account that has signed in here, by its id. */
  accounts: Record<string, string>;
}

const FIRST = "paso", SESSION = "paso:session", SPACES = "paso:spaces", WELCOMED = "paso:welcomed";

function read(key: string): Record<string, unknown> | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : null;
  } catch {
    return null; // storage blocked, or something else wrote there
  }
}

const isName = (value: unknown): value is string => typeof value === "string" && /^paso(-[\w-]+)?$/.test(value);

export function readSpaces(): Spaces {
  const saved = read(SPACES), accounts = (saved?.accounts ?? {}) as Record<string, unknown>;
  return {
    local: isName(saved?.local) ? saved.local : FIRST,
    accounts: Object.fromEntries(Object.entries(accounts).filter((e): e is [string, string] => isName(e[1]))),
  };
}

export function readSession(): Session | null {
  const saved = read(SESSION);
  if (!saved || ![saved.id, saved.email, saved.token, saved.url].every((v) => typeof v === "string") || !saved.id) return null;
  return saved as unknown as Session;
}

/** The database of an account here. One never seen gets a name made from its id, the same every time. */
export const spaceOf = (spaces: Spaces, id: string) => spaces.accounts[id] ?? `${FIRST}-${id}`;

/** Who was signed in when the app loaded. */
export const session = readSession();
/** The name of the open database, and the prefix of everything kept beside it in localStorage. */
export const SPACE = session ? spaceOf(readSpaces(), session.id) : readSpaces().local;

/** A key of localStorage that belongs to whoever is writing. "paso:shelf" for the first database, as it always was. */
export const own = (name: string) => `${SPACE}:${name}`;

/** Load the app again: the only way into another space. */
const reload = () => window.location.reload();

/**
 * Open an account on this device. `adopt`: what was written here without an
 * account is theirs, so its database becomes the account's, as it is, and
 * whoever writes without an account next starts a new one.
 */
export function enter(next: Session, adopt = false) {
  const spaces = readSpaces();
  if (!spaces.accounts[next.id]) {
    spaces.accounts[next.id] = adopt ? spaces.local : spaceOf(spaces, next.id);
    if (adopt) spaces.local = `${FIRST}-local-${crypto.randomUUID().slice(0, 8)}`;
  }
  // The spaces first: a session whose database is not written down yet would open another one.
  localStorage.setItem(SPACES, JSON.stringify(spaces));
  localStorage.setItem(SESSION, JSON.stringify(next));
  localStorage.setItem(WELCOMED, "1");
  reload();
}

/** Go back to no account. The account's notes stay in its database, for when it returns. */
export function leave() {
  localStorage.removeItem(SESSION);
  localStorage.removeItem(WELCOMED);
  reload();
}

/** Forget an account that no longer exists. Its database is deleted by whoever calls. */
export function forgetSpace(id: string) {
  const spaces = readSpaces(), name = spaces.accounts[id];
  delete spaces.accounts[id];
  localStorage.setItem(SPACES, JSON.stringify(spaces));
  if (!name) return;
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(`${name}:`) && ![SESSION, SPACES, WELCOMED, "paso:tools"].includes(key)) localStorage.removeItem(key);
  }
}

/** The server no longer takes this session. The notes stay; what needs the server asks to come in again. */
export function expire() {
  if (!session?.token) return;
  const refused = session.token;
  session.token = "";
  const saved = readSession();
  // Another tab may have come in again already: that session is good.
  if (saved?.token === refused) localStorage.setItem(SESSION, JSON.stringify({ ...saved, token: "" }));
  window.dispatchEvent(new Event(SESSION_EVENT));
}

/** Fired on `window` when the session stops being good. */
export const SESSION_EVENT = "paso:session-closed";

/** Another tab changed who is signed in: this one has the wrong notes open. */
export function followOtherTabs() {
  window.addEventListener("storage", (e) => {
    if (e.key !== SESSION) return;
    const now = readSession();
    if (now?.id !== session?.id || (now?.token && now.token !== session?.token)) reload();
  });
}

export const welcomed = () => localStorage.getItem(WELCOMED) === "1";
export const setWelcomed = () => localStorage.setItem(WELCOMED, "1");

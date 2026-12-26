/**
 * Where accounts live: the server anyone invited signs in to. While it is empty
 * the app never mentions accounts, and works with a personal server or none.
 * `VITE_ACCOUNTS_URL` replaces it in a build, to try the screens against another one.
 */
const PUBLISHED = "";

export const ACCOUNTS_URL: string = (import.meta.env?.VITE_ACCOUNTS_URL as string | undefined) ?? PUBLISHED;

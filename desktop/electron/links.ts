// The web addresses the main process hands to the system browser on its own.

/** Where a computer is linked to an account: the engine's default, or the one `PLURAL_ACCOUNTS_URL` names for it too. */
const ACCOUNTS = "https://accounts.plrl.host";

/** Whether the sign-in page `plural login` printed is on the accounts service, over https (or the scheme it was set to). */
export function isSignInUrl(url: unknown, accounts = process.env["PLURAL_ACCOUNTS_URL"] || ACCOUNTS): boolean {
  try {
    const page = new URL(String(url));
    return /^https?:$/.test(page.protocol) && page.origin === new URL(accounts).origin;
  } catch {
    return false;
  }
}

const OPENABLE = /^https:\/\/(t\.me|plrl\.host|github\.com|skills\.sh|docs\.plrl\.host)\//;

/**
 * Whether the app's page may ask for this address to be opened in the browser: Plural's own sites, the few
 * others its screens link to, and the sign-in page, which "Open the page again" asks for a second time.
 */
export function opensOnRequest(url: unknown, accounts?: string): boolean {
  return typeof url === "string" && (OPENABLE.test(url) || isSignInUrl(url, accounts));
}

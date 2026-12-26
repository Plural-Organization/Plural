// The web addresses the main process hands to the system browser on its own.

/** Where a computer is linked to an account: the engine's default, or the one `PLURAL_ACCOUNTS_URL` names for it too. */
const ACCOUNTS = "https://accounts.plrl.host";
/** Plural's own site. The accounts service sends a person there to confirm the code (`/app?device=…`). */
const SITES = ["https://plrl.host", "https://www.plrl.host"];

/**
 * Whether the sign-in page `plural login` printed is one of ours: the accounts service (over https, or
 * the scheme it was set to), or Plural's site over https. The service names the page, and it names the
 * site's; held to the service's own address alone, the browser never opened and nobody could sign in.
 */
export function isSignInUrl(url: unknown, accounts = process.env["PLURAL_ACCOUNTS_URL"] || ACCOUNTS): boolean {
  try {
    const page = new URL(String(url));
    if (!/^https?:$/.test(page.protocol)) return false;
    return page.origin === new URL(accounts).origin || SITES.includes(page.origin);
  } catch {
    return false;
  }
}

// polar.sh: the plan screen's checkout and billing pages (ADR 0042).
const OPENABLE = /^https:\/\/(t\.me|plrl\.host|www\.plrl\.host|github\.com|skills\.sh|docs\.plrl\.host|polar\.sh|buy\.polar\.sh|sandbox\.polar\.sh)\//;

/**
 * Whether the app's page may ask for this address to be opened in the browser: Plural's own sites, the few
 * others its screens link to, and the sign-in page, which "Open the page again" asks for a second time.
 */
export function opensOnRequest(url: unknown, accounts?: string): boolean {
  return typeof url === "string" && (OPENABLE.test(url) || isSignInUrl(url, accounts));
}

/**
 * The scheme a web page opens the app with: `plural://open#join=…` for a session, `plural://open#org=…` for an organization,
 * `plural://open#continue=…` for another agent's session on this computer. */
export const SCHEME = "plural";

/**
 * What a `plural://` link asks the app to open, as the page reads it after `#`, or null for anything else.
 * The page reads it again as it reads any pasted link; here it is only held to its shape.
 */
export function openedLink(arg: unknown): string | null {
  if (typeof arg !== "string" || arg.length > 4096) return null;
  try {
    const url = new URL(arg);
    if (url.protocol !== `${SCHEME}:`) return null;
    const asked = new URLSearchParams(url.hash.slice(1));
    const join = asked.get("join");
    const org = asked.get("org");
    const session = asked.get("continue");
    if (join) return `join=${encodeURIComponent(join)}`;
    if (org) return `org=${encodeURIComponent(org)}`;
    if (session) return `continue=${encodeURIComponent(session)}`;
    return null;
  } catch {
    return null;
  }
}

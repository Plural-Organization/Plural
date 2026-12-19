// An invite to an organization, carried by a link: `…/app/#org=<code>` on the web, `plural://open#org=<code>` for the
// desktop app. The code is a pass, so it lives after `#`, where the web server never sees it, and leaves the address
// as soon as the page has it. It is kept for this tab until it is accepted or closed: signing in leaves the page.
import { HOSTED_APP } from "./joinLink";

const KEY = "plural.invite";
let held: string | null = null;

/** The link to an organization's invite: on this page in a browser, on the hosted web app from the desktop app (`page` null). */
export function orgLink(code: string, page: Pick<Location, "origin" | "pathname"> | null): string {
  const at = page ?? new URL(HOSTED_APP);
  return `${at.origin}${at.pathname}#org=${encodeURIComponent(code)}`;
}

/** The invite code a link carries after `#`, or "" for none. */
export function invitedBy(hash: string): string {
  return new URLSearchParams(hash.replace(/^#/, "")).get("org")?.trim() ?? "";
}

/** The code in what a person pasted: the invite link, or the code alone. */
export function inviteCode(pasted: string): string {
  const text = pasted.trim();
  try {
    return invitedBy(new URL(text).hash) || text;
  } catch {
    return text;
  }
}

/** Keeps the invite this page was opened with for the tab, and takes it out of the address. */
export function takeInvite(location: Pick<Location, "hash" | "pathname" | "search">, history: Pick<History, "replaceState">): void {
  const code = invitedBy(location.hash);
  if (code === "") return;
  holdInvite(code);
  history.replaceState(null, "", location.pathname + location.search);
}

export function holdInvite(code: string): void {
  held = code;
  try {
    sessionStorage.setItem(KEY, code);
  } catch {
    // A browser that keeps nothing still has it in memory until the page leaves.
  }
}

export function pendingInvite(): string | null {
  try {
    return sessionStorage.getItem(KEY) ?? held;
  } catch {
    return held;
  }
}

export function forgetInvite(): void {
  held = null;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was kept.
  }
}

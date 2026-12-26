// Handing the link a page was opened with to the installed desktop app. People send links to the hosted web app, since
// those open for anyone; whoever has the app is asked by their browser to open it there, without looking for a button.
import { appContinueLink } from "./continueLink";
import { handheld } from "./device";
import { appLink, HOSTED_APP, readLink } from "./joinLink";

/** Every build of the newest release. */
export const DOWNLOAD_PAGE = "https://plrl.host/download";

const ASKED = "plural.app.asked";

/** What the page was opened with: a session's link, or the code of an invite to an organization; "" for neither. */
export interface Opened {
  join: string;
  org: string;
  /** Another agent's session to continue ("codex:…"), when the link names one. */
  session?: string;
}

/** The same link for the installed app, or null when there is nothing in it to open. */
export function linkForApp({ join, org, session }: Opened): string | null {
  if (join !== "") {
    try {
      readLink(join);
      return appLink(join);
    } catch {
      return null;
    }
  }
  if (session) return appContinueLink(session);
  return org === "" ? null : `plural://open#org=${encodeURIComponent(org)}`;
}

/**
 * Whether a page may ask for the app by itself. Chrome, Edge and Firefox do nothing when no app takes the link.
 * Safari shows an error over the page then, so there the person presses the button.
 */
export function asksByItself(page: Pick<Location, "origin">, device: Pick<Navigator, "userAgent" | "maxTouchPoints">): boolean {
  const safari = /Safari\//.test(device.userAgent) && !/Chrome\/|Chromium\/|Android/.test(device.userAgent);
  return page.origin === new URL(HOSTED_APP).origin && !handheld(device) && !safari;
}

/** Tells links apart without keeping one: a link is a pass, and this mark outlives it. */
function markOf(link: string): string {
  let hash = 0;
  for (let index = 0; index < link.length; index++) hash = (Math.imul(hash, 31) + link.charCodeAt(index)) | 0;
  return `${link.length}.${hash}`;
}

/** Asks for the app once for each link in a tab: a reload, or coming back from signing in, does not ask again. */
export function askForApp(opened: Opened, page: Pick<Location, "origin" | "assign">, device: Pick<Navigator, "userAgent" | "maxTouchPoints">, storage: () => Pick<Storage, "getItem" | "setItem">): void {
  const link = linkForApp(opened);
  if (link === null || !asksByItself(page, device)) return;
  try {
    const mark = markOf(link);
    if (storage().getItem(ASKED) === mark) return;
    storage().setItem(ASKED, mark);
  } catch {
    // With no way to know it asked before, it would ask on every load.
    return;
  }
  page.assign(link);
}

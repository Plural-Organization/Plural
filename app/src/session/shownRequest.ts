// Which request is on the card and when an answer to it counts, for the mouse and the keys alike: an answer is
// for what the person read, not for what has just taken its place.
import { pagesTogether, type InboxRequest } from "@plural/client";
import { useState, type MouseEvent } from "react";

// Nobody reads a request faster than this.
const READ_MS = 500;

export const requestKey = (request: InboxRequest): string => `${request.kind}:${request.id}`;

/** What is on the card: the first request, or every web page that waits together with it. */
export function shownKey(requests: InboxRequest[]): string | null {
  const pages = pagesTogether(requests);
  if (pages.length > 0) return `pages:${pages.map((page) => page.id).join(",")}`;
  return requests[0] === undefined ? null : requestKey(requests[0]);
}

/** Whether an answer was meant for the card before this one: the second click of a double click, or one already on its way. */
export const isStray = (clicks: number, shownForMs: number): boolean => clicks > 1 || shownForMs < READ_MS;

/** The requests with the one already on screen first, so that none that comes later takes its place. Only an
 * approval goes before another kind: it ends by itself, and the agent stands still for it. */
export function keepShown(requests: InboxRequest[], shown: string | null): InboxRequest[] {
  const kept = requests.find((request) => requestKey(request) === shown);
  if (kept === undefined || (kept.kind !== "approval" && requests[0]?.kind === "approval")) return requests;
  return [kept, ...requests.filter((request) => request !== kept)];
}

export function useKeepShown(requests: InboxRequest[]): InboxRequest[] {
  const [shown, setShown] = useState<string | null>(null);
  const kept = keepShown(requests, shown);
  const first = kept[0] === undefined ? null : requestKey(kept[0]);
  if (first !== shown) setShown(first);
  return kept;
}

/** For the `onClickCapture` around a card's answers: a stray click does not reach them. */
export function useStrayClicks(): (event: MouseEvent) => void {
  const [since] = useState(() => performance.now());
  return (event) => {
    if (isStray(event.detail, performance.now() - since)) event.stopPropagation();
  };
}

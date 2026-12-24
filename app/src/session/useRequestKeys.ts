// Answering what waits from the keyboard, in the session on screen: y/n and friends for the first request,
// e to edit a proposed prompt, t for the trace and typing into the box when nothing waits.
import { answerPages, approvalDecisionFor, pagesTogether, type Command, type InboxRequest, type ProposalView } from "@plural/client";
import { useEffect, useRef, type RefObject } from "react";
import { DIALOGS, onScreen } from "~/lib/onScreen";
import { letterOf } from "~/lib/shortcuts";
import { isStray, shownKey } from "./shownRequest";

/** The command a key gives this request, or null when the key is not one of its answers. */
export function requestCommand(request: InboxRequest, key: string, approver: boolean): Command | null {
  const yesNo = key === "y" || key === "n";
  switch (request.kind) {
    case "join":
      return yesNo || key === "v" ? { type: "join.decide", request_id: request.id, decision: key === "y" ? "allow" : key === "v" ? "viewer" : "deny" } : null;
    case "briefing":
      return yesNo ? { type: "briefing.decide", request_id: request.id, decision: key === "y" ? "allow" : "deny" } : null;
    case "access":
      return yesNo ? { type: "access.decide", participant_id: request.id, decision: key === "y" ? "allow" : "deny" } : null;
    case "approval": {
      const decision = approvalDecisionFor(request.approval, key, approver);
      return decision === undefined ? null : { type: "approval.respond", approval_id: request.id, decision };
    }
    case "proposal":
      return yesNo ? { type: "proposal.decide", proposal_id: request.id, decision: key === "y" ? "approve" : "reject" } : null;
    default:
      return null;
  }
}

/** The commands a key gives what is on the card: for web pages that wait together, one answer to each of them. */
export function shownCommands(requests: InboxRequest[], key: string, approver: boolean): Command[] {
  const pages = pagesTogether(requests);
  if (pages.length > 0) {
    const decision = approvalDecisionFor(pages[0], key, approver);
    // A lasting "no" is given page by page: this card does not offer it.
    return decision === undefined || decision === "block" ? [] : answerPages(pages, decision);
  }
  const command = requests[0] === undefined ? null : requestCommand(requests[0], key, approver);
  return command === null ? [] : [command];
}

/** True when a bare key press is meant for the session on screen, not for a field, a dialog or a shortcut. */
export function bareKey(event: KeyboardEvent, root: HTMLElement | null): boolean {
  // A held key must not answer the next request too.
  if (event.defaultPrevented || event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return false;
  if (!onScreen(root)) return false;
  if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable], [data-terminal]") !== null) return false;
  return document.querySelector(`${DIALOGS}, [role="menu"]`) === null;
}

interface RequestKeys {
  root: RefObject<HTMLDivElement | null>;
  /** What waits, the one on the card first: requests the keys answer, or "other" for a question. */
  waiting: InboxRequest[] | "other";
  approver: boolean;
  send: (command: Command) => void;
  onEdit: (proposal: ProposalView) => void;
  onType: () => void;
  onTrace: () => void;
}

export function useRequestKeys(keys: RequestKeys) {
  const latest = useRef(keys);
  latest.current = keys;
  const shown = keys.waiting === "other" ? null : shownKey(keys.waiting);
  const since = useRef(0);
  useEffect(() => {
    since.current = performance.now();
  }, [shown]);
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      const { root, waiting, approver, send, onEdit, onType, onTrace } = latest.current;
      if (!bareKey(event, root.current)) return;
      const requests = waiting === "other" ? [] : waiting;
      const request = requests[0];
      const idle = waiting !== "other" && request === undefined;
      const commands = isStray(1, performance.now() - since.current) ? [] : shownCommands(requests, letterOf(event), approver);
      if (commands.length > 0) commands.forEach(send);
      else if (request?.kind === "proposal" && letterOf(event) === "e") onEdit(request.proposal);
      else if (idle && event.key === "t") onTrace();
      else {
        // Not prevented: the character lands in the box that just took the focus.
        if (event.key === "/" || (idle && event.key.length === 1 && /\S/.test(event.key))) onType();
        return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, []);
}

// Answering what waits from the keyboard, in the session on screen: y/n and friends for the first request,
// e to edit a proposed prompt, t for the trace and typing into the box when nothing waits.
import { approvalDecisionFor, type Command, type InboxRequest, type ProposalView } from "@plural/client";
import { useEffect, useRef, type RefObject } from "react";
import { isStray, requestKey } from "./shownRequest";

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

/** True when a bare key press is meant for the session on screen, not for a field, a dialog or a shortcut. */
export function bareKey(event: KeyboardEvent, root: HTMLElement | null): boolean {
  // A held key must not answer the next request too.
  if (event.defaultPrevented || event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return false;
  // Hidden sessions stay mounted, and one under a channel is inert: a "y" typed there is not an answer.
  if (root === null || root.offsetParent == null || root.closest("[inert]") !== null) return false;
  if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable], [data-terminal]") !== null) return false;
  return document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') === null;
}

interface RequestKeys {
  root: RefObject<HTMLDivElement | null>;
  /** The first thing waiting: a request the keys answer, "other" for a question, or nothing. */
  first: InboxRequest | "other" | undefined;
  approver: boolean;
  send: (command: Command) => void;
  onEdit: (proposal: ProposalView) => void;
  onType: () => void;
  onTrace: () => void;
}

export function useRequestKeys(keys: RequestKeys) {
  const latest = useRef(keys);
  latest.current = keys;
  const shown = typeof keys.first === "object" ? requestKey(keys.first) : null;
  const since = useRef(0);
  useEffect(() => {
    since.current = performance.now();
  }, [shown]);
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      const { root, first, approver, send, onEdit, onType, onTrace } = latest.current;
      if (!bareKey(event, root.current)) return;
      const request = typeof first === "object" ? first : null;
      const command = request === null || isStray(1, performance.now() - since.current) ? null : requestCommand(request, event.key, approver);
      if (command !== null) send(command);
      else if (request?.kind === "proposal" && event.key === "e") onEdit(request.proposal);
      else if (first === undefined && event.key === "t") onTrace();
      else {
        // Not prevented: the character lands in the box that just took the focus.
        if (event.key === "/" || (first === undefined && event.key.length === 1 && /\S/.test(event.key))) onType();
        return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, []);
}

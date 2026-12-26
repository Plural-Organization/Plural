import { isTrusted } from "./people";
import { label } from "./presenter";
import type { AccessRequestView, ApprovalDecision, ApprovalView, BriefingRequestView, HandoverView, JoinRequestView, ProposalView, SessionState, Command, DelegationView, PeerRequestView, QuestionItem, QuestionView, ToolCallView } from "./protocol";

// What waits for the host's answer. Each client adds its own kinds on top: the web one a plugin's question, the terminal one a finished plan.
export type InboxRequest =
  | { kind: "join"; id: string; request: JoinRequestView }
  | { kind: "access"; id: string; request: AccessRequestView }
  | { kind: "briefing"; id: string; request: BriefingRequestView }
  | { kind: "approval"; id: string; approval: ApprovalView }
  | { kind: "proposal"; id: string; proposal: ProposalView }
  | { kind: "handover"; id: string; offer: HandoverView }
  | { kind: "peer"; id: string; request: PeerRequestView };

/** Everything in the session that waits for the host, in the order it is shown: approvals first, for the agent
 * stands still until they are answered and they end by themselves. */
export function inboxRequests(state: SessionState): InboxRequest[] {
  return [
    ...Object.values(state.approvals).map((approval): InboxRequest => ({ kind: "approval", id: approval.id, approval })),
    ...Object.values(state.join_requests).map((request): InboxRequest => ({ kind: "join", id: request.id, request })),
    ...Object.values(state.access_requests).map((request): InboxRequest => ({ kind: "access", id: request.participant_id, request })),
    ...Object.values(state.briefing_requests).map((request): InboxRequest => ({ kind: "briefing", id: request.id, request })),
    ...Object.values(state.peer_requests ?? {}).map((request): InboxRequest => ({ kind: "peer", id: request.id, request })),
    ...Object.values(state.proposals).map((proposal): InboxRequest => ({ kind: "proposal", id: proposal.id, proposal })),
  ];
}

/** The host's seat, when the host has offered it to this person and they have not answered: it waits for them, not for the host. */
export function handoverRequests(state: SessionState, meId: string | null): InboxRequest[] {
  const offer = state.handover;
  return offer !== null && !offer.accepted && meId !== null && offer.participant_id === meId ? [{ kind: "handover", id: "handover", offer }] : [];
}

/** The name a person is shown under, or their id when they are not in the session any more. */
export function participantName(state: SessionState, participantId: string): string {
  const participant = state.participants[participantId];
  return participant ? label(state, participant) : participantId;
}

/** Whose prompt started the run that asks, or null when it is the host's own. */
export function approvalAskedBy(state: SessionState, approval: ApprovalView): string | null {
  return approval.provenance.initiator_role === "host" ? null : participantName(state, approval.provenance.initiator_id);
}

// These act on what their subject names: the command, the file, the folder or the web page, and what is done in it.
const SUBJECT_SAYS_ALL: ReadonlySet<string> = new Set(["bash", "read", "ls", "glob", "grep", "web_fetch", "browser_open", "browser_act"]);

/** Each line under its own sign, so what the text holds cannot pass for a line of the other side. */
const signed = (sign: string, text: string): string[] => (text !== "" ? text.split(/\r\n|[\r\n\u2028\u2029]/).map((line) => `${sign} ${line}`) : []);

/** What a call puts into a file and takes out of it; null for a call that changes none, or not in a way known here. */
function changeText(call: ToolCallView): string | null {
  const edits = call.name === "edit" ? [call.args] : call.name === "multi_edit" ? call.args["edits"] : null;
  if (call.name === "write" && typeof call.args["content"] === "string") return signed("+", call.args["content"].replace(/\n$/, "")).join("\n");
  if (!Array.isArray(edits)) return null;
  const parts = edits.map((edit) => {
    if (typeof edit !== "object" || edit === null || Array.isArray(edit) || typeof edit["old"] !== "string" || typeof edit["new"] !== "string") return null;
    return [...(edit["replace_all"] === true ? ["replace_all"] : []), ...signed("-", edit["old"]), ...signed("+", edit["new"])].join("\n");
  });
  return parts.includes(null) ? null : parts.join("\n\n");
}

/** What a person reads before they allow a call: for a file, what changes in it. The subject of the other tools only
 * names what is called ("github/delete_repo") or is cut short, so the arguments come with it: as JSON, where a line
 * break inside one cannot pass for the next. */
export function callText(call: ToolCallView): string {
  if (call.subject !== "" && SUBJECT_SAYS_ALL.has(call.name)) return call.subject;
  const args = changeText(call) ?? (Object.keys(call.args).length === 0 ? "" : JSON.stringify(call.args, null, 2));
  return [call.subject, args].filter((part) => part !== "").join("\n");
}

export interface ApprovalChoice {
  decision: ApprovalDecision;
  /** The key that gives this answer. */
  key: string;
}

const CALL_CHOICES: readonly ApprovalChoice[] = [
  { decision: "once", key: "y" },
  { decision: "always", key: "a" },
  { decision: "reject", key: "n" },
  { decision: "block", key: "b" },
];

// A folder outside the session is answered with how far it opens, or not at all.
const FOLDER_CHOICES: readonly ApprovalChoice[] = [
  { decision: "read", key: "r" },
  { decision: "write", key: "w" },
  { decision: "reject", key: "n" },
];

// An approver the host named answers this call once or refuses it; a rule that lasts stays with the host.
const APPROVER_CHOICES: readonly ApprovalChoice[] = CALL_CHOICES.filter(({ decision }) => decision === "once" || decision === "reject");

/** What an approval may be answered with, in the order the answers are shown. `approver`: the asker is not the host. */
export function approvalChoices(approval: ApprovalView, approver = false): readonly ApprovalChoice[] {
  if (approval.folder) {
    return FOLDER_CHOICES;
  }
  if (approver) return APPROVER_CHOICES;
  // Without a pattern there is nothing to remember: "always" would ask again the next time.
  return approval.suggested_patterns.length > 0 ? CALL_CHOICES : CALL_CHOICES.filter(({ decision }) => decision !== "always");
}

/** What "for the session" covers when it is more than calls like this one: the page's whole site, or every search. */
export function lastingScope(approval: ApprovalView): "site" | "searches" | null {
  const { call, suggested_patterns: patterns } = approval;
  if (call.name === "browser_act" && patterns.length > 0) return "site";
  if ((call.name === "web_fetch" || call.name === "browser_open") && patterns.some((pattern) => /^https?:\/\/[^/]+\/\*$/i.test(pattern))) return "site";
  return call.name === "web_search" && patterns.includes("*") ? "searches" : null;
}

/** The web pages that wait together with the first request, to be answered as one; none when it waits alone. A page
 * a plugin warns about is asked by itself, so its warning is read. */
export function pagesTogether(requests: readonly InboxRequest[]): ApprovalView[] {
  const page = (request: InboxRequest | undefined): ApprovalView[] =>
    request?.kind === "approval" && request.approval.call.name === "web_fetch" && !request.approval.folder && !request.approval.host_only && request.approval.warnings.length === 0 ? [request.approval] : [];
  const [first] = page(requests[0]);
  if (first === undefined) return [];
  const pages = requests.flatMap(page).filter((other) => other.provenance.initiator_id === first.provenance.initiator_id);
  return pages.length > 1 ? pages : [];
}

/** One answer to pages that wait together. A rule is made once for each site: the host lets its other pages go on by itself. */
export function answerPages(pages: readonly ApprovalView[], decision: ApprovalDecision): Command[] {
  const seen = new Set<string>();
  const answered = decision !== "always" ? pages : pages.filter(({ suggested_patterns: patterns }) => {
    const site = patterns.at(-1) ?? "";
    return seen.has(site) ? false : seen.add(site);
  });
  return answered.map((page): Command => ({ type: "approval.respond", approval_id: page.id, decision }));
}

/** The answer a key gives to this approval; a key of the other kind of approval gives none. */
export function approvalDecisionFor(approval: ApprovalView, key: string, approver = false): ApprovalDecision | undefined {
  return approvalChoices(approval, approver).find((choice) => choice.key === key)?.decision;
}

/** Whether this person is a participant the host named to approve tool calls, who is not the host. */
export function isApprover(state: SessionState, meId: string | null): boolean {
  const me = meId === null ? undefined : state.participants[meId];
  return me !== undefined && me.role === "participant" && state.approvers.includes(me.id);
}

/** The calls an approver may answer: someone else's, and their own once the host trusts them too. Never a run more
 * than one guest prompted, a folder outside the session or a command that cannot be undone. */
export function approverRequests(state: SessionState, meId: string | null): InboxRequest[] {
  const trusted = isTrusted(state, meId);
  return Object.values(state.approvals)
    .filter((approval) => !approval.folder && !approval.host_only && !approval.provenance.mixed && (approval.provenance.initiator_id !== meId || (trusted && approval.provenance.origin !== "inbox")))
    .map((approval): InboxRequest => ({ kind: "approval", id: approval.id, approval }));
}

/** The answer Enter takes first. A folder request starts on the refusal, so a stray Enter opens nothing. */
export function defaultApprovalChoice(approval: ApprovalView): number {
  return approval.folder ? FOLDER_CHOICES.length - 1 : 0;
}

/** The agent's questions this person may answer: their own, or every one for the host. */
export function questionsFor(state: SessionState, meId: string | null): QuestionView[] {
  const me = meId ? state.participants[meId] : undefined;
  // Only the person whose prompt it is gets the question; the host steps in only when they have gone,
  // so the run does not wait for nobody. Shown to everyone, two people answered over each other.
  return Object.values(state.questions ?? {}).filter(
    (question) =>
      question.asked_of === meId ||
      // Put to the whole room: everyone who works in it sees it, and the first answer stands.
      (question.everyone === true && me !== undefined && me.role !== "viewer") ||
      (me?.role === "host" && state.participants[question.asked_of]?.connected !== true),
  );
}

/** Tasks the agent handed to this person's lent agent, oldest first. */
export function tasksFor(state: SessionState, meId: string | null): DelegationView[] {
  return Object.values(state.delegations ?? {})
    .filter((task) => task.to === meId)
    .sort((a, b) => a.requested_at.localeCompare(b.requested_at));
}

/** One picked answer per question: chosen labels joined, or what the person typed. */
export function questionAnswer(item: QuestionItem, picked: readonly string[], typed: string): string {
  const own = typed.trim();
  if (own) return picked.length > 0 && item.multi_select ? `${picked.join(", ")}; ${own}` : own;
  return picked.join(", ");
}

/** The command that answers a question: one answer per item, or null to skip it. */
export function answerQuestion(questionId: string, answers: readonly string[] | null): Command {
  // The schema caps answers at four, one per item; the host checks the count against the question.
  return { type: "question.answer", question_id: questionId, answers: answers === null ? null : ([...answers] as [string]) };
}

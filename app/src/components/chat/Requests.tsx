// What waits for an answer, attached above the composer the way T3 Code shows a pending approval
// (https://github.com/pingdotgg/t3code, MIT License): the agent's tool calls and folder requests,
// people knocking, guests asking for the right to write, prompts to review, a plugin's question.
import { t } from "~/i18n";
import { approvalChoices, approverRequests, inboxRequests, questionsFor, participantName, type ApprovalDecision, type ApprovalView, type Command, type InboxRequest, type PluginAsked, type ProposalView, type SessionState } from "@plural/client";
import { DoorOpenIcon, NetworkIcon, FileQuestionIcon, FolderOpenIcon, HandIcon, MessageSquareQuoteIcon, ShieldAlertIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "../ui/button";
import { ComposerBanner } from "./ComposerBanner";
import { QuestionBanner } from "./AgentAsks";

const CALL_LABEL: Partial<Record<ApprovalDecision, string>> = { once: "Allow once", always: "For the session", reject: "Reject", block: "Block" };
const FOLDER_LABEL: Partial<Record<ApprovalDecision, string>> = { read: "Read", write: "Read and write", reject: "Refuse" };

function timeLeft(timeoutAt: string, now: number): string {
  const seconds = Math.max(0, Math.round((Date.parse(timeoutAt) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function Card({ icon, title, detail, actions, children }: { icon: ReactNode; title: ReactNode; detail?: ReactNode; actions: ReactNode; children?: ReactNode }) {
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root density="comfortable" variant="warning">
        <ComposerBanner.Row layout="approval">
          <ComposerBanner.Icon>{icon}</ComposerBanner.Icon>
          <div className="col-start-2 flex min-w-0 flex-col gap-1.5 py-0.5 text-sm">
            <div className="min-w-0 text-foreground">{title}</div>
            {detail ? <div className="text-xs text-muted-foreground">{detail}</div> : null}
            {children}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">{actions}</div>
          </div>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

function Approval({ approval, state, now, approver, send }: { approval: ApprovalView; state: SessionState; now: number; approver: boolean; send: (command: Command) => void }) {
  const call = approval.call;
  const folder = approval.folder;
  const who = participantName(state, approval.provenance.initiator_id);
  const guest = approval.provenance.initiator_role !== "host";
  const labels = folder ? FOLDER_LABEL : CALL_LABEL;
  const actions = approvalChoices(approval, approver).map((choice) => {
    const primary = folder ? choice.decision === "reject" : choice.decision === "once";
    const danger = choice.decision === "block" || choice.decision === "write";
    return (
      <Button
        key={choice.decision}
        size="xs"
        variant={primary ? "default" : danger ? "destructive-outline" : "outline"}
        onClick={() => send({ type: "approval.respond", approval_id: approval.id, decision: choice.decision })}
        title={`Key: ${choice.key}`}
      >
        {labels[choice.decision] ?? choice.decision}
      </Button>
    );
  });
  if (folder) {
    return (
      <Card
        icon={<FolderOpenIcon />}
        title={
          <>
            {who} asks the agent to <b>{folder.write ? "change" : "read"}</b> files outside the session
          </>
        }
        detail={`for ${call.name} ${call.subject} · ${timeLeft(approval.timeout_at, now)}`}
        actions={actions}
      >
        <pre className="max-h-24 overflow-auto rounded-lg bg-code px-2 py-1 font-mono text-xs">{folder.folder}</pre>
        {folder.broad ? <p className="text-xs text-destructive-foreground">{t("This is your whole disk or home folder, not a project.")}</p> : null}
      </Card>
    );
  }
  return (
    <Card
      icon={<ShieldAlertIcon />}
      title={
        <>
          The agent wants to run <b>{call.name}</b>
        </>
      }
      detail={`${guest ? `${who}'s prompt started this run` : `${call.risk} actions ask the host`}${approver ? ` · ${t("you approve for the host")}` : ""} · ${timeLeft(approval.timeout_at, now)}`}
      actions={actions}
    >
      <pre className="max-h-40 overflow-auto rounded-lg bg-code px-2 py-1.5 font-mono text-xs whitespace-pre-wrap">{call.subject || JSON.stringify(call.args, null, 2)}</pre>
      {approval.warnings.map((warning) => (
        <p key={warning} className="text-xs text-destructive-foreground">
          {warning}
        </p>
      ))}
    </Card>
  );
}

/** What waits for this person's answer, in the order it is shown and the keys answer it. */
export function waitingRequests(state: SessionState, isHost: boolean, approver: boolean, meId: string | null): InboxRequest[] {
  return isHost ? inboxRequests(state) : approver ? approverRequests(state, meId) : [];
}

function Request({ request, state, now, approver, send, onEdit }: { request: InboxRequest; state: SessionState; now: number; approver: boolean; send: (command: Command) => void; onEdit?: (proposal: ProposalView) => void }) {
  switch (request.kind) {
    case "approval":
      return <Approval approval={request.approval} state={state} now={now} approver={approver} send={send} />;
    case "join":
      return (
        <Card
          icon={<DoorOpenIcon />}
          title={
            <>
              <b>{request.request.name}</b> wants to join
            </>
          }
          detail={`from ${request.request.client}`}
          actions={
            <>
              <Button size="xs" title="Key: y" onClick={() => send({ type: "join.decide", request_id: request.id, decision: "allow" })}>{t("Let in")}</Button>
              <Button size="xs" variant="outline" title="Key: v" onClick={() => send({ type: "join.decide", request_id: request.id, decision: "viewer" })}>{t("Watch only")}</Button>
              <Button size="xs" variant="outline" title="Key: n" onClick={() => send({ type: "join.decide", request_id: request.id, decision: "deny" })}>{t("Deny")}</Button>
            </>
          }
        />
      );
    case "access":
      return (
        <Card
          icon={<HandIcon />}
          title={
            <>
              <b>{request.request.name}</b> asks for the right to write
            </>
          }
          detail={request.request.note ?? undefined}
          actions={
            <>
              <Button size="xs" title="Key: y" onClick={() => send({ type: "access.decide", participant_id: request.request.participant_id, decision: "allow" })}>{t("Allow")}</Button>
              <Button size="xs" variant="outline" title="Key: n" onClick={() => send({ type: "access.decide", participant_id: request.request.participant_id, decision: "deny" })}>{t("Deny")}</Button>
            </>
          }
        />
      );
    case "peer":
      return (
        <Card
          icon={<NetworkIcon />}
          title={
            <>
              <b>{request.request.name}</b>'s session{request.request.from_repo ? <> on <b>{request.request.from_repo}</b></> : null} asks your agent
            </>
          }
          detail="It runs here under this session's rules, and the answer goes back to them."
          actions={
            <>
              <Button size="xs" onClick={() => send({ type: "peer.decide", request_id: request.id, allow: true })}>{t("Let it in")}</Button>
              <Button size="xs" variant="outline" onClick={() => send({ type: "peer.decide", request_id: request.id, allow: false })}>{t("Not now")}</Button>
            </>
          }
        >
          <p className="line-clamp-3 rounded-lg bg-background/60 px-2.5 py-1.5 text-xs leading-relaxed text-foreground/85">{request.request.text}</p>
        </Card>
      );
    case "briefing":
      return (
        <Card
          icon={<FileQuestionIcon />}
          title={
            <>
              <b>{request.request.name}</b> asks for a briefing{request.request.update ? " update" : ""}
            </>
          }
          detail={request.request.focus ?? undefined}
          actions={
            <>
              <Button size="xs" title="Key: y" onClick={() => send({ type: "briefing.decide", request_id: request.id, decision: "allow" })}>{t("Share")}</Button>
              <Button size="xs" variant="outline" title="Key: n" onClick={() => send({ type: "briefing.decide", request_id: request.id, decision: "deny" })}>{t("Decline")}</Button>
            </>
          }
        />
      );
    case "proposal":
      return (
        <Card
          icon={<MessageSquareQuoteIcon />}
          title={
            <>
              <b>{participantName(state, request.proposal.author_id)}</b> proposes a prompt
            </>
          }
          actions={
            <>
              <Button size="xs" title="Key: y" onClick={() => send({ type: "proposal.decide", proposal_id: request.id, decision: "approve" })}>Send to the agent</Button>
              {onEdit ? <Button size="xs" variant="outline" title="Key: e" onClick={() => onEdit(request.proposal)}>{t("Edit")}</Button> : null}
              <Button size="xs" variant="outline" title="Key: n" onClick={() => send({ type: "proposal.decide", proposal_id: request.id, decision: "reject" })}>Reject</Button>
            </>
          }
        >
          <p className="max-h-32 overflow-auto rounded-lg bg-code px-2 py-1.5 text-xs whitespace-pre-wrap">{request.proposal.text}</p>
        </Card>
      );
  }
}

function Ask({ ask, answer }: { ask: PluginAsked; answer: (askId: string, value: string | null) => void }) {
  const [value, setValue] = useState(ask.default);
  return (
    <Card
      icon={<MessageSquareQuoteIcon />}
      title={ask.title}
      detail={`/${ask.command} asks`}
      actions={
        ask.kind === "confirm" ? (
          <>
            <Button size="xs" onClick={() => answer(ask.ask_id, "yes")}>Yes</Button>
            <Button size="xs" variant="outline" onClick={() => answer(ask.ask_id, "no")}>No</Button>
          </>
        ) : ask.kind === "select" ? (
          <>
            {ask.options.map((option) => (
              <Button key={option} size="xs" variant={option === ask.default ? "default" : "outline"} onClick={() => answer(ask.ask_id, option)}>
                {option}
              </Button>
            ))}
            <Button size="xs" variant="ghost-muted" onClick={() => answer(ask.ask_id, null)}>Cancel</Button>
          </>
        ) : (
          <>
            <input value={value} onChange={(event) => setValue(event.target.value)} className="h-6 min-w-40 rounded-md border bg-background px-2 text-xs outline-none" />
            <Button size="xs" onClick={() => answer(ask.ask_id, value)}>Send</Button>
            <Button size="xs" variant="ghost-muted" onClick={() => answer(ask.ask_id, null)}>Cancel</Button>
          </>
        )
      }
    />
  );
}

export function Requests({ state, isHost, approver = false, meId = null, asks, send, answer, onEdit, extra = null }: { state: SessionState; isHost: boolean; /** Named by the host to answer other people's tool calls. */ approver?: boolean; meId?: string | null; asks: PluginAsked[]; send: (command: Command) => void; answer: (askId: string, value: string | null) => void; onEdit?: (proposal: ProposalView) => void; extra?: ReactNode }) {
  const requests = waitingRequests(state, isHost, approver, meId);
  const questions = questionsFor(state, meId);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (requests.length === 0) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [requests.length]);
  if (requests.length === 0 && asks.length === 0 && questions.length === 0 && extra === null) return null;
  return (
    <>
      {questions.map((question) => (
        <QuestionBanner key={question.id} question={question} state={state} meId={meId} send={send} />
      ))}
      {extra}
      {asks.map((ask) => (
        <Ask key={ask.ask_id} ask={ask} answer={answer} />
      ))}
      {requests.map((request) => (
        <Request key={`${request.kind}:${request.id}`} request={request} state={state} now={now} approver={approver} send={send} onEdit={onEdit} />
      ))}
    </>
  );
}

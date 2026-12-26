// What waits for an answer, attached above the composer the way T3 Code shows a pending approval
// (https://github.com/pingdotgg/t3code, MIT License): the agent's tool calls and folder requests,
// people knocking, guests asking for the right to write, prompts to review, a plugin's question.
import { t, tx } from "~/i18n";
import { answerPages, approvalAskedBy, approvalChoices, approverRequests, callText, inboxRequests, lastingScope, pagesTogether, questionsFor, participantName, type ApprovalDecision, type ApprovalView, type Command, type FeedItem, type InboxRequest, type PluginAsked, type ProposalView, type SessionState } from "@plural/client";
import { BrainIcon, DoorOpenIcon, GlobeIcon, NetworkIcon, FileQuestionIcon, FolderOpenIcon, ForwardIcon, HandIcon, ListTodoIcon, SendIcon, MessageSquareQuoteIcon, PaperclipIcon, ShieldAlertIcon } from "lucide-react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { warningsOf } from "~/lib/approvals";
import { askedFile, savedTo } from "~/lib/files";
import { askedFiles, askedHandover, askedTasks } from "~/lib/taskCalls";
import { askedAct } from "~/lib/teamActs";
import { cn } from "~/lib/utils";
import { requestKey, shownKey, useStrayClicks } from "~/session/shownRequest";
import { Button } from "../ui/button";
import { actCard } from "./ActCard";
import { ComposerBanner } from "./ComposerBanner";
import { QuestionBanner } from "./AgentAsks";
import { AskedFileCard } from "../hub/files/parts";
import { AskedFileList, AskedHandoverCard, AskedTaskList } from "../hub/tasks/AgentTasks";
import { OpenFile } from "./FileLink";

const CALL_LABEL: Partial<Record<ApprovalDecision, string>> = { once: "Allow once", always: "For the session", reject: "Reject", block: "Block" };
// Why the call waits, by its kind: the host's rule, in words rather than the risk's code name.
const RISK_NOTE: Record<string, string> = { exec: "Commands wait for the host", write: "File changes wait for the host", read: "Reading waits for the host" };
const LASTING_LABEL = { site: "This site for the session", searches: "All searches for the session" };
const FOLDER_LABEL: Partial<Record<ApprovalDecision, string>> = { read: "Read only", write: "Read and write", reject: "Refuse" };

function timeLeft(timeoutAt: string, now: number): string {
  const seconds = Math.max(0, Math.round((Date.parse(timeoutAt) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const NOTHING_SEEN: readonly FeedItem[] = [];

// How many requests wait in all, when only the first one is shown. Each card reads it to say "1 of N".
const Waiting = createContext(0);

/** One thing that waits for an answer: what is asked, why, what it touches, then the answers at
 * the end of the card with the one that goes ahead last. */
function Card({ icon, tone = "neutral", title, detail, actions, children }: { icon: ReactNode; tone?: "neutral" | "warning"; title: ReactNode; detail?: ReactNode; actions: ReactNode; children?: ReactNode }) {
  const waiting = useContext(Waiting);
  const stray = useStrayClicks();
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root density="spacious" className="ask-banner">
        <div className="flex min-w-0 flex-col gap-2.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <span aria-hidden className={cn("mt-px flex size-5 shrink-0 items-center justify-center [&>svg]:size-4", tone === "warning" ? "text-warning" : "text-muted-foreground")}>
              {icon}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="text-sm leading-snug text-pretty text-foreground">{title}</div>
              {detail ? <div className="text-xs leading-relaxed text-muted-foreground">{detail}</div> : null}
            </div>
            {waiting > 1 ? <span className="shrink-0 rounded-full bg-foreground/[0.06] px-2 py-0.5 text-xs text-muted-foreground tabular-nums">{t("1 of {n}", { n: waiting })}</span> : null}
          </div>
          {children ? <div className="flex min-w-0 flex-col gap-2 ps-7.5">{children}</div> : null}
          <div onClickCapture={stray} className="flex flex-wrap items-center justify-end gap-1.5">{actions}</div>
        </div>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

// What policy_gate.py says of a call that waits in every mode. A card that names who will see the file has said it.
const ALWAYS_ASKED = "Asked in every mode:";

function Approval({ approval, state, items, now, approver, send }: { approval: ApprovalView; state: SessionState; items: readonly FeedItem[]; now: number; approver: boolean; send: (command: Command) => void }) {
  const call = approval.call;
  const openFile = useContext(OpenFile);
  const folder = approval.folder;
  const guest = approvalAskedBy(state, approval);
  const warned = (told: (warning: string) => boolean) => warningsOf(approval, told).map((warning) => (
    <p key={warning} className="text-xs text-destructive-foreground">
      {warning}
    </p>
  ));
  const warnings = warned(() => true);
  const scope = lastingScope(approval);
  const labels = folder ? FOLDER_LABEL : scope === null ? CALL_LABEL : { ...CALL_LABEL, always: LASTING_LABEL[scope] };
  // Going ahead is the last button, so it is never the first one Tab reaches; a lasting "no" sits
  // apart at the start.
  const choices = approvalChoices(approval, approver);
  const ahead = folder ? "read" : "once";
  const lasting = choices.filter((choice) => choice.decision === "block");
  const rest = choices.filter((choice) => choice.decision !== "block" && choice.decision !== ahead);
  const button = (choice: (typeof choices)[number]) => (
    <Button
      key={choice.decision}
      size="xs"
      variant={choice.decision === ahead ? "default" : choice.decision === "block" ? "ghost-destructive" : choice.decision === "write" ? "destructive-outline" : "outline"}
      onClick={() => send({ type: "approval.respond", approval_id: approval.id, decision: choice.decision })}
      title={t("Key: {key}", { key: choice.key })}
    >
      {t(labels[choice.decision] ?? choice.decision)}
    </Button>
  );
  const actions = (
    <>
      {lasting.length > 0 ? <div className="me-auto flex">{lasting.map(button)}</div> : null}
      {rest.map(button)}
      {choices.filter((choice) => choice.decision === ahead).map(button)}
    </>
  );
  if (folder) {
    const who = participantName(state, approval.provenance.initiator_id);
    return (
      <Card
        icon={<FolderOpenIcon />}
        tone="warning"
        title={
          <>
            {folder.write
              ? tx("{who} asks the agent to {change} files outside the session", { who, change: <b>{t("change")}</b> })
              : tx("{who} asks the agent to {read} files outside the session", { who, read: <b>{t("read")}</b> })}
          </>
        }
        detail={`${t("for {call}", { call: `${call.name} ${call.subject}` })} · ${t("{time} left", { time: timeLeft(approval.timeout_at, now) })}`}
        actions={actions}
      >
        <pre className="max-h-24 overflow-auto rounded-lg border border-foreground/[0.08] bg-foreground/[0.03] px-2.5 py-1.5 font-mono text-xs break-all whitespace-pre-wrap">{folder.folder}</pre>
        {warnings}
      </Card>
    );
  }
  if (call.name === "remember") {
    const note = typeof call.args["note"] === "string" ? call.args["note"].trim() : "";
    const before = typeof call.args["replaces"] === "string" ? call.args["replaces"].trim() : "";
    const answer = (decision: ApprovalDecision) => send({ type: "approval.respond", approval_id: approval.id, decision });
    return (
      <Card
        icon={<BrainIcon />}
        title={note === "" ? t("Forget this?") : t("Remember this?")}
        detail={[guest !== null ? t("{who} asked for it", { who: guest }) : t("Every later session in this project will know it"), t("{time} left", { time: timeLeft(approval.timeout_at, now) })].join(" · ")}
        actions={
          <>
            <Button size="xs" variant="outline" title={t("Key: {key}", { key: "n" })} onClick={() => answer("reject")}>
              {t("Not now")}
            </Button>
            <Button size="xs" title={t("Key: {key}", { key: "y" })} onClick={() => answer("once")}>
              {note === "" ? t("Forget") : t("Remember")}
            </Button>
          </>
        }
      >
        {before !== "" ? <p className="text-xs break-words text-muted-foreground line-through">{before}</p> : null}
        {note !== "" ? <p className="text-sm break-words">{note}</p> : null}
      </Card>
    );
  }
  const file = askedFile(call);
  if (file !== null) {
    const answer = (decision: ApprovalDecision) => send({ type: "approval.respond", approval_id: approval.id, decision });
    return (
      <Card
        icon={<SendIcon />}
        title={
          file.file !== null ? t("Send this as a new version of the team's file?")
          : file.channel === null ? t("Send this file to this session's channel?")
          : tx("Send this file to {channel}?", { channel: <b>#{file.channel}</b> })
        }
        detail={[guest !== null ? t("{who} asked for it", { who: guest }) : null, t("The whole organization will see it as yours"), t("{time} left", { time: timeLeft(approval.timeout_at, now) })].filter(Boolean).join(" · ")}
        actions={
          <>
            <Button size="xs" variant="outline" title={t("Key: {key}", { key: "n" })} onClick={() => answer("reject")}>
              {t("Not now")}
            </Button>
            <Button size="xs" title={t("Key: {key}", { key: "y" })} onClick={() => answer("once")}>
              {file.file !== null ? t("Send the version") : t("Send the file")}
            </Button>
          </>
        }
      >
        <AskedFileCard asked={file} onLook={openFile === null || file.edits !== null ? null : () => openFile(file.path, null)} />
        {warned((warning) => !warning.startsWith(ALWAYS_ASKED))}
      </Card>
    );
  }
  const tasks = askedTasks(call);
  if (tasks !== null) {
    const answer = (decision: ApprovalDecision) => send({ type: "approval.respond", approval_id: approval.id, decision });
    const one = tasks.tasks.length === 1;
    const count = tasks.tasks.length;
    return (
      <Card
        icon={<ListTodoIcon />}
        title={
          tasks.channel === null
            ? one ? t("Add this task to this session's channel?") : t("Add {count} tasks to this session's channel?", { count })
            : one ? tx("Add this task to {channel}?", { channel: <b>#{tasks.channel}</b> }) : tx("Add {count} tasks to {channel}?", { count, channel: <b>#{tasks.channel}</b> })
        }
        detail={[guest !== null ? t("{who} asked for it", { who: guest }) : null, t("The whole organization will see it as yours"), t("{time} left", { time: timeLeft(approval.timeout_at, now) })].filter(Boolean).join(" · ")}
        actions={
          <>
            <Button size="xs" variant="outline" title={t("Key: {key}", { key: "n" })} onClick={() => answer("reject")}>
              {t("Not now")}
            </Button>
            <Button size="xs" title={t("Key: {key}", { key: "y" })} onClick={() => answer("once")}>
              {one ? t("Add the task") : t("Add the tasks")}
            </Button>
          </>
        }
      >
        <AskedTaskList asked={tasks} />
      </Card>
    );
  }
  const handover = askedHandover(call);
  if (handover !== null) {
    const answer = (decision: ApprovalDecision) => send({ type: "approval.respond", approval_id: approval.id, decision });
    const place = handover.channel === null ? handover.task : `${handover.task ?? ""} #${handover.channel}`.trim();
    const to = <b>{handover.to}</b>;
    return (
      <Card
        icon={<ForwardIcon />}
        title={
          handover.to === null
            ? place === null ? t("Hand this task to whoever takes it first?") : tx("Hand {task} to whoever takes it first?", { task: <b>{place}</b> })
            : place === null ? tx("Hand this task over to {name}?", { name: to }) : tx("Hand {task} over to {name}?", { task: <b>{place}</b>, name: to })
        }
        detail={[guest !== null ? t("{who} asked for it", { who: guest }) : null, t("The code goes to its branch, and the whole organization can read the note"), t("{time} left", { time: timeLeft(approval.timeout_at, now) })].filter(Boolean).join(" · ")}
        actions={
          <>
            <Button size="xs" variant="outline" title={t("Key: {key}", { key: "n" })} onClick={() => answer("reject")}>
              {t("Not now")}
            </Button>
            <Button size="xs" title={t("Key: {key}", { key: "y" })} onClick={() => answer("once")}>
              {t("Hand over")}
            </Button>
          </>
        }
      >
        <AskedHandoverCard asked={handover} />
        {warned((warning) => !warning.startsWith(ALWAYS_ASKED))}
      </Card>
    );
  }
  const files = askedFiles(call);
  if (files !== null) {
    const answer = (decision: ApprovalDecision) => send({ type: "approval.respond", approval_id: approval.id, decision });
    const place = files.channel === null ? files.task : `${files.task ?? ""} #${files.channel}`.trim();
    return (
      <Card
        icon={<PaperclipIcon />}
        title={place === null ? t("Attach files to this session's task?") : tx("Attach files to {task}?", { task: <b>{place}</b> })}
        detail={[guest !== null ? t("{who} asked for it", { who: guest }) : null, t("The whole organization can open them"), t("{time} left", { time: timeLeft(approval.timeout_at, now) })].filter(Boolean).join(" · ")}
        actions={
          <>
            <Button size="xs" variant="outline" title={t("Key: {key}", { key: "n" })} onClick={() => answer("reject")}>
              {t("Not now")}
            </Button>
            <Button size="xs" title={t("Key: {key}", { key: "y" })} onClick={() => answer("once")}>
              {t("Attach files")}
            </Button>
          </>
        }
      >
        <AskedFileList asked={files} />
      </Card>
    );
  }
  const act = askedAct(call);
  if (act !== null) {
    const answer = (decision: ApprovalDecision) => send({ type: "approval.respond", approval_id: approval.id, decision });
    const card = actCard(act, items);
    return (
      <Card
        icon={card.icon}
        title={card.title}
        detail={[guest !== null ? t("{who} asked for it", { who: guest }) : null, card.seen, t("{time} left", { time: timeLeft(approval.timeout_at, now) })].filter(Boolean).join(" · ")}
        actions={
          <>
            <Button size="xs" variant="outline" title={t("Key: {key}", { key: "n" })} onClick={() => answer("reject")}>
              {t("Not now")}
            </Button>
            <Button size="xs" title={t("Key: {key}", { key: "y" })} onClick={() => answer("once")}>
              {card.go}
            </Button>
          </>
        }
      >
        {card.body}
        {warned((warning) => !warning.startsWith(ALWAYS_ASKED))}
      </Card>
    );
  }
  const saved = savedTo(call);
  return (
    <Card
      icon={<ShieldAlertIcon />}
      tone="warning"
      title={
        <>
          {saved !== null ? tx("The agent wants to save a team file as {path}", { path: <b className="wrap-anywhere">{saved}</b> }) : call.name === "web_fetch" || call.name === "browser_open" ? t("The agent wants to open a web page") : call.name === "browser_act" ? t("The agent wants to do something on a web page") : call.name in WANTS ? t(WANTS[call.name]!) : tx("The agent wants to run {tool}", { tool: <b>{call.name}</b> })}
        </>
      }
      detail={[guest !== null ? t("{who}'s prompt started this run", { who: guest }) : t((call.name === "browser_act" ? null : RISK_NOTE[call.risk]) ?? "This action waits for the host"), approver ? t("you approve for the host") : null, t("{time} left", { time: timeLeft(approval.timeout_at, now) })].filter(Boolean).join(" · ")}
      actions={actions}
    >
      {saved !== null ? null : <pre className="max-h-40 overflow-auto rounded-lg border border-foreground/[0.08] bg-foreground/[0.03] px-2.5 py-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">{callText(call)}</pre>}
      {warnings}
    </Card>
  );
}

// The calls asked about most, in words: their names say little to who does not write code.
const WANTS: Record<string, string> = {
  bash: "The agent wants to run a command",
  run_code: "The agent wants to run code",
  edit: "The agent wants to change a file",
  multi_edit: "The agent wants to change a file",
  write: "The agent wants to write a file",
  agent: "The agent wants to call a helper",
};

/** Web pages the agent asked for at once: every address on one card, and one answer to all of them. */
function Pages({ pages, state, now, approver, send }: { pages: ApprovalView[]; state: SessionState; now: number; approver: boolean; send: (command: Command) => void }) {
  const guest = approvalAskedBy(state, pages[0]);
  const soonest = pages.map((page) => page.timeout_at).reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b));
  const answer = (decision: ApprovalDecision) => answerPages(pages, decision).forEach(send);
  return (
    <Card
      icon={<GlobeIcon />}
      tone="warning"
      title={t("The agent wants to open {count} web pages", { count: pages.length })}
      detail={[guest !== null ? t("{who}'s prompt started this run", { who: guest }) : t("Reading waits for the host"), approver ? t("you approve for the host") : null, t("{time} left", { time: timeLeft(soonest, now) })].filter(Boolean).join(" · ")}
      actions={
        <>
          <Button size="xs" variant="outline" title={t("Key: {key}", { key: "n" })} onClick={() => answer("reject")}>
            {t("Reject all")}
          </Button>
          {approver ? null : (
            <Button size="xs" variant="outline" title={t("Key: {key}", { key: "a" })} onClick={() => answer("always")}>
              {t("These sites for the session")}
            </Button>
          )}
          <Button size="xs" title={t("Key: {key}", { key: "y" })} onClick={() => answer("once")}>
            {t("Allow all")}
          </Button>
        </>
      }
    >
      <ul tabIndex={0} aria-label={t("Web pages")} className="max-h-40 overflow-auto rounded-lg border border-foreground/[0.08] bg-foreground/[0.03] px-2.5 py-2 font-mono text-xs leading-relaxed break-all outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {pages.map((page) => (
          <li key={page.id}>{page.call.subject}</li>
        ))}
      </ul>
    </Card>
  );
}

/** What waits for this person's answer. The session keeps the one on screen first (useKeepShown). */
export function waitingRequests(state: SessionState, isHost: boolean, approver: boolean, meId: string | null): InboxRequest[] {
  return isHost ? inboxRequests(state) : approver ? approverRequests(state, meId) : [];
}

function Request({ request, state, items, now, approver, send, onEdit }: { request: InboxRequest; state: SessionState; items: readonly FeedItem[]; now: number; approver: boolean; send: (command: Command) => void; onEdit?: (proposal: ProposalView) => void }) {
  switch (request.kind) {
    case "approval":
      return <Approval approval={request.approval} state={state} items={items} now={now} approver={approver} send={send} />;
    case "join":
      return (
        <Card
          icon={<DoorOpenIcon />}
          title={
            <>
              {tx("{name} wants to join", { name: <b>{request.request.name}</b> })}
            </>
          }
          detail={t("from {client}", { client: request.request.client })}
          actions={
            <>
              <Button size="xs" title={t("Key: {key}", { key: "y" })} onClick={() => send({ type: "join.decide", request_id: request.id, decision: "allow" })}>{t("Let in")}</Button>
              <Button size="xs" variant="outline" title={t("Key: {key}", { key: "v" })} onClick={() => send({ type: "join.decide", request_id: request.id, decision: "viewer" })}>{t("Watch only")}</Button>
              <Button size="xs" variant="outline" title={t("Key: {key}", { key: "n" })} onClick={() => send({ type: "join.decide", request_id: request.id, decision: "deny" })}>{t("Deny")}</Button>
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
              {tx("{name} asks for the right to write", { name: <b>{request.request.name}</b> })}
            </>
          }
          detail={request.request.note ?? undefined}
          actions={
            <>
              <Button size="xs" title={t("Key: {key}", { key: "y" })} onClick={() => send({ type: "access.decide", participant_id: request.request.participant_id, decision: "allow" })}>{t("Let them write")}</Button>
              <Button size="xs" variant="outline" title={t("Key: {key}", { key: "n" })} onClick={() => send({ type: "access.decide", participant_id: request.request.participant_id, decision: "deny" })}>{t("Deny")}</Button>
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
              {request.request.from_repo
                ? tx("{name}'s session on {repo} asks your agent", { name: <b>{request.request.name}</b>, repo: <b>{request.request.from_repo}</b> })
                : tx("{name}'s session asks your agent", { name: <b>{request.request.name}</b> })}
            </>
          }
          detail={t("It runs here under this session's rules, and the answer goes back to them.")}
          actions={
            <>
              <Button size="xs" onClick={() => send({ type: "peer.decide", request_id: request.id, allow: true })}>{t("Let it in")}</Button>
              <Button size="xs" variant="outline" onClick={() => send({ type: "peer.decide", request_id: request.id, allow: false })}>{t("Not now")}</Button>
            </>
          }
        >
          {/* The whole request, never clipped: this is what the person lets in. */}
          <p tabIndex={0} aria-label={t("Full request")} className="max-h-48 overflow-y-auto rounded-lg bg-background/60 px-2.5 py-1.5 text-xs leading-relaxed break-words whitespace-pre-wrap text-foreground/85 outline-none focus-visible:ring-2 focus-visible:ring-ring">{request.request.text}</p>
        </Card>
      );
    case "briefing":
      return (
        <Card
          icon={<FileQuestionIcon />}
          title={
            <>
              {request.request.update
                ? tx("{name} asks for a briefing update", { name: <b>{request.request.name}</b> })
                : tx("{name} asks for a briefing", { name: <b>{request.request.name}</b> })}
            </>
          }
          detail={request.request.focus ?? undefined}
          actions={
            <>
              <Button size="xs" title={t("Key: {key}", { key: "y" })} onClick={() => send({ type: "briefing.decide", request_id: request.id, decision: "allow" })}>{t("Share")}</Button>
              <Button size="xs" variant="outline" title={t("Key: {key}", { key: "n" })} onClick={() => send({ type: "briefing.decide", request_id: request.id, decision: "deny" })}>{t("Decline")}</Button>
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
              {tx("{name} proposes a prompt", { name: <b>{participantName(state, request.proposal.author_id)}</b> })}
            </>
          }
          actions={
            <>
              <Button size="xs" title={t("Key: {key}", { key: "y" })} onClick={() => send({ type: "proposal.decide", proposal_id: request.id, decision: "approve" })}>{t("Send to the agent")}</Button>
              {onEdit ? <Button size="xs" variant="outline" title={t("Key: {key}", { key: "e" })} onClick={() => onEdit(request.proposal)}>{t("Edit")}</Button> : null}
              <Button size="xs" variant="outline" title={t("Key: {key}", { key: "n" })} onClick={() => send({ type: "proposal.decide", proposal_id: request.id, decision: "reject" })}>{t("Reject")}</Button>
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
      detail={t("/{command} asks", { command: ask.command })}
      actions={
        ask.kind === "confirm" ? (
          <>
            <Button size="xs" onClick={() => answer(ask.ask_id, "yes")}>{t("Yes")}</Button>
            <Button size="xs" variant="outline" onClick={() => answer(ask.ask_id, "no")}>{t("No")}</Button>
          </>
        ) : ask.kind === "select" ? (
          <>
            {ask.options.map((option) => (
              <Button key={option} size="xs" variant={option === ask.default ? "default" : "outline"} onClick={() => answer(ask.ask_id, option)}>
                {option}
              </Button>
            ))}
            <Button size="xs" variant="ghost-muted" onClick={() => answer(ask.ask_id, null)}>{t("Cancel")}</Button>
          </>
        ) : (
          <>
            <input value={value} onChange={(event) => setValue(event.target.value)} className="h-6 min-w-40 rounded-md border bg-background px-2 text-xs outline-none" />
            <Button size="xs" onClick={() => answer(ask.ask_id, value)}>{t("Send")}</Button>
            <Button size="xs" variant="ghost-muted" onClick={() => answer(ask.ask_id, null)}>{t("Cancel")}</Button>
          </>
        )
      }
    />
  );
}

export function Requests({ state, items = NOTHING_SEEN, requests, approver = false, meId = null, asks, send, answer, onEdit, extra = null }: { state: SessionState; /** The session so far, where a card finds what an id stands for. */ items?: readonly FeedItem[]; /** What waits for this person, the one to show first. */ requests: InboxRequest[]; /** Named by the host to answer other people's tool calls. */ approver?: boolean; meId?: string | null; asks: PluginAsked[]; send: (command: Command) => void; answer: (askId: string, value: string | null) => void; onEdit?: (proposal: ProposalView) => void; extra?: ReactNode }) {
  const questions = questionsFor(state, meId);
  const pages = pagesTogether(requests);
  const [, setTick] = useState(0);
  // Read on each draw: kept, it would be as old as the last card.
  const now = Date.now();
  useEffect(() => {
    if (requests.length === 0) return;
    const timer = setInterval(() => setTick((tick) => tick + 1), 1000);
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
      {/* Only the first request, the one the keys answer: a run of parallel tool calls would otherwise
          stack a card each and push the composer off the screen. The next one rises in its place. */}
      {requests.length > 0 ? (
        <Waiting.Provider value={pages.length > 0 ? requests.length - pages.length + 1 : requests.length}>
          {pages.length > 0 ? (
            // Another page starts the card over, so a click already on its way does not answer for it.
            <Pages key={shownKey(requests)} pages={pages} state={state} now={now} approver={approver} send={send} />
          ) : (
            <Request key={requestKey(requests[0])} request={requests[0]} state={state} items={items} now={now} approver={approver} send={send} onEdit={onEdit} />
          )}
        </Waiting.Provider>
      ) : null}
    </>
  );
}

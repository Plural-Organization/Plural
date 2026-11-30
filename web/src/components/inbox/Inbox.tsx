import type { Command, ProposalView, SessionState } from "@plural/client";
import { useNow } from "../../hooks/useNow";
import { AccessCard } from "./AccessCard";
import { BriefingAsk } from "./BriefingAsk";
import { ApprovalCard } from "./ApprovalCard";
import { JoinCard } from "./JoinCard";
import { PeerAsk } from "./PeerAsk";
import { PluginAskCard } from "./PluginAskCard";
import { QuestionCard } from "./QuestionCard";
import type { InboxItem } from "./items";
import { ProposalCard } from "./ProposalCard";
import styles from "./Inbox.module.css";

interface InboxProps {
  items: InboxItem[];
  state: SessionState;
  approver?: boolean;
  send: (command: Command) => void;
  onEdit: (proposal: ProposalView) => void;
  answer: (askId: string, value: string | null) => void;
  meId?: string | null;
}

export function Inbox({ items, state, approver = false, send, onEdit, answer, meId = null }: InboxProps) {
  const now = useNow(items.some((item) => item.kind === "approval"));
  const first = items[0];
  if (first === undefined) {
    return null;
  }
  return (
    <section className={styles.inbox} aria-label="Waits for you">
      {items.length > 1 ? <div className={styles.count}>{items.length} things wait for you · the oldest is first</div> : null}
      {first.kind === "question" ? (
        <QuestionCard key={first.id} question={first.question} state={state} meId={meId} send={send} />
      ) : first.kind === "plugin" ? (
        <PluginAskCard key={first.id} ask={first.ask} answer={answer} />
      ) : first.kind === "join" ? (
        <JoinCard request={first.request} send={send} />
      ) : first.kind === "access" ? (
        <AccessCard request={first.request} send={send} />
      ) : first.kind === "peer" ? (
        <PeerAsk request={first.request} send={send} />
      ) : first.kind === "briefing" ? (
        <BriefingAsk request={first.request} send={send} />
      ) : first.kind === "approval" ? (
        <ApprovalCard approval={first.approval} state={state} now={now} approver={approver} send={send} />
      ) : first.kind === "handover" ? null : (
        <ProposalCard proposal={first.proposal} state={state} send={send} onEdit={onEdit} />
      )}
    </section>
  );
}

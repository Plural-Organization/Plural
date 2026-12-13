// Every session at a glance: what each agent does, and what waits for this person, answerable
// from the card. Data comes from state/mission.ts.
import { displayName, type ApprovalView, type JoinRequestView, type Participant, type QuestionView } from "@plural/client";
import { CircleHelpIcon, DoorOpenIcon, FolderIcon, FolderPlusIcon, LinkIcon, MessageSquareIcon, ShieldAlertIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { agoPhrase, shell } from "~/platform";
import { decideJoin, isWorking, keepPlaces, respond, useMission, waitingCount, type Card, type Status } from "~/state/mission";
import { Avatar } from "./chat/Timeline";
import { LogoMark } from "./LogoMark";
import { BackButton } from "./PhoneBack";
import { GithubMark } from "./CloneDialog";
import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";
import { Skeleton } from "./ui/skeleton";
import { Spinner } from "./ui/spinner";
import "./mission.css";
import { track } from "~/lib/analytics";

export function MissionControl({
  mac,
  onClose,
  onOpen,
  onOpenFolder,
  onClone,
  onJoin,
  onQuickPrompt,
}: {
  mac: boolean;
  onClose: () => void;
  onOpen: (card: Card) => void;
  onOpenFolder: () => void;
  onClone: () => void;
  onJoin: () => void;
  onQuickPrompt: () => void;
}) {
  const places = useRef(new Map<string, number>());
  const cards = keepPlaces(useMission(), places.current);
  // Cards come in once, when mission control opens; one that later moves to another lane does not fade in again.
  const [entering, setEntering] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setEntering(false), 700);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => track("mission_control_opened"), []);
  const waiting = waitingCount(cards);
  const running = cards.filter(isWorking).length;
  // The times on the cards move on by themselves.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((value) => value + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  // Focus moves into mission control when it opens and back where it was when it closes.
  const region = useRef<HTMLElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    region.current?.focus({ preventScroll: true });
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  return (
    <section ref={region} tabIndex={-1} aria-label={t("Mission control")} className="mission-in absolute inset-0 z-20 flex flex-col bg-background outline-none">
      <header className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-3 border-b px-4">
        <BackButton />
        <h1 className="shrink-0 text-sm font-semibold tracking-tight">{t("Mission control")}</h1>
        <p className="min-w-0 truncate text-xs text-muted-foreground tabular-nums">
          {cards.length === 0
            ? ""
            : [
                waiting > 0 ? t("{count} waiting for you", { count: String(waiting) }) : t("Nothing waiting for you"),
                running > 0 ? t("{count} running", { count: String(running) }) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
        </p>
        <div className="no-drag ms-auto flex items-center gap-1">
          <Button size="xs" variant="ghost-muted" onClick={onQuickPrompt}>
            <MessageSquareIcon /> {t("Quick prompt")}
            <Kbd className="ms-1">⌥Space</Kbd>
          </Button>
          <Button size="icon-sm" variant="ghost" className="phone:hidden" title={`${t("Close")} (Esc)`} aria-label={t("Close")} onClick={onClose}>
            <XIcon />
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {cards.length === 0 ? (
          <Empty onOpenFolder={onOpenFolder} onClone={onClone} onJoin={onJoin} />
        ) : (
          <div className={cn("mx-auto flex max-w-[90rem] flex-col gap-6 p-4", mac && "pb-6")}>
            {LANES.map((lane) => {
              const inLane = cards.filter((card) => lane.statuses.includes(card.status));
              if (inLane.length === 0) return null;
              return (
                <section key={lane.id} aria-labelledby={`lane-${lane.id}`} className="flex flex-col gap-2.5">
                  <h2 id={`lane-${lane.id}`} className="flex items-center gap-2 px-0.5 text-xs font-medium text-muted-foreground">
                    <span className={cn("size-1.5 rounded-full", lane.dot)} />
                    {t(lane.label)}
                    <span className="tabular-nums text-muted-foreground/70">{inLane.length}</span>
                  </h2>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17.5rem),1fr))] gap-3">
                    {inLane.map((card) => (
                      <SessionCard key={card.room} card={card} index={entering ? cards.indexOf(card) : null} onOpen={() => onOpen(card)} />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

function Empty({ onOpenFolder, onClone, onJoin }: { onOpenFolder: () => void; onClone: () => void; onJoin: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
      <LogoMark className="size-9 text-muted-foreground" />
      <div className="space-y-1">
        <p className="text-sm font-medium">{t("No sessions running")}</p>
        <p className="max-w-[38ch] text-xs leading-relaxed text-muted-foreground">{t("Sessions you host or join show up here, with what each agent is doing and what waits for you.")}</p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {shell().can.host ? (
          <>
            <Button size="sm" onClick={onOpenFolder}>
              <FolderPlusIcon /> {t("Open a project folder")}
            </Button>
            <Button size="sm" variant="outline" onClick={onClone}>
              <GithubMark /> {t("Clone from GitHub")}
            </Button>
          </>
        ) : null}
        <Button size="sm" variant="outline" onClick={onJoin}>
          <LinkIcon /> {t("Join with a link")}
        </Button>
      </div>
    </div>
  );
}

/** Cards sit in lanes by what they need: you first, then work in progress, then the rest. */
const LANES: { id: string; label: string; dot: string; statuses: Status[] }[] = [
  { id: "you", label: "Waiting for you", dot: "bg-warning", statuses: ["approval", "question", "join"] },
  { id: "working", label: "Working", dot: "bg-success", statuses: ["running", "connecting"] },
  { id: "idle", label: "Ready for a prompt", dot: "bg-muted-foreground/40", statuses: ["idle"] },
  { id: "offline", label: "Not connected", dot: "bg-transparent ring-1 ring-inset ring-muted-foreground/50", statuses: ["offline"] },
];

const STATUS: Record<Status, { label: string; dot: string }> = {
  approval: { label: "Needs your approval", dot: "bg-warning" },
  question: { label: "Has a question", dot: "bg-info" },
  join: { label: "Someone wants to join", dot: "bg-warning" },
  running: { label: "Running", dot: "bg-success" },
  connecting: { label: "Connecting", dot: "bg-muted-foreground/50" },
  idle: { label: "Done", dot: "bg-muted-foreground/40" },
  offline: { label: "Offline", dot: "bg-transparent ring-1 ring-inset ring-muted-foreground/50" },
};

function SessionCard({ card, index, onOpen }: { card: Card; index: number | null; onOpen: () => void }) {
  const status = card.status === "idle" && card.lastPrompt === null ? { ...STATUS.idle, label: "New" } : STATUS[card.status];
  const needsYou = card.status === "approval" || card.status === "question" || card.status === "join";
  const when = agoPhrase(new Date(card.lastActivity).toISOString());
  // The card is a plain container; its title is the one control that opens the session, stretched
  // over the card so a click anywhere outside the approval and question buttons opens it too.
  return (
    <article
      aria-label={card.title}
      style={index === null ? undefined : { animationDelay: `${Math.min(index, 8) * 30}ms` }}
      className={cn(
        index !== null && "mission-card",
        "group relative flex flex-col gap-3 rounded-xl bg-card/60 p-3.5 text-left ring-1 ring-foreground/8 transition-[background-color,box-shadow,translate] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] hover:-translate-y-px hover:bg-card hover:ring-foreground/14 has-[[data-open]:focus-visible]:ring-2 has-[[data-open]:focus-visible]:ring-ring",
        needsYou && "ring-warning/30 hover:ring-warning/45",
        card.status === "question" && "ring-info/30 hover:ring-info/45",
        card.status === "offline" && "opacity-70",
      )}
    >
      <div className="flex items-center gap-2 text-2xs">
        <span className={cn("size-1.5 shrink-0 rounded-full", status.dot)} />
        <span className={cn("font-medium", needsYou ? "text-foreground" : "text-muted-foreground")}>{t(status.label)}</span>
        <span className="ms-auto text-muted-foreground tabular-nums">{when}</span>
      </div>

      <div className="min-w-0 space-y-1">
        <h3 className="line-clamp-2 text-sm font-medium leading-snug break-words">
          <button type="button" data-open onClick={onOpen} title={t("Open the session")} className="cursor-pointer text-left outline-none after:absolute after:inset-0 after:rounded-xl after:content-['']">
            {card.title}
          </button>
        </h3>
        <p className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
          {card.kind === "hosted" ? <FolderIcon className="size-3 shrink-0" /> : <Avatar name={card.place || card.room} className="size-3" />}
          <span className="truncate">{card.kind === "hosted" ? card.place : card.place ? t("Hosted by {name}", { name: card.place }) : t("Joined session")}</span>
        </p>
      </div>

      {card.approvals.length > 0 ? (
        <ApprovalBlock key={card.approvals[0]!.id} room={card.room} approval={card.approvals[0]!} more={card.approvals.length - 1} />
      ) : card.questions.length > 0 ? (
        <QuestionBlock question={card.questions[0]!} more={card.questions.length - 1} onOpen={onOpen} />
      ) : card.joins.length > 0 ? (
        <JoinBlock key={card.joins[0]!.id} room={card.room} request={card.joins[0]!} more={card.joins.length - 1} />
      ) : card.doing !== null ? (
        <p className="flex min-w-0 items-center gap-2 rounded-lg bg-foreground/[0.04] px-2.5 py-2 text-xs text-foreground/85">
          <Spinner size="xs" tone="muted" />
          <span className="truncate">{t(card.doing.text, { thing: card.doing.thing })}</span>
        </p>
      ) : card.status === "running" ? (
        <p className="flex min-w-0 items-center gap-2 rounded-lg bg-foreground/[0.04] px-2.5 py-2 text-xs text-foreground/85">
          <Spinner size="xs" tone="muted" />
          <span className="truncate">{t("Thinking…")}</span>
        </p>
      ) : card.status === "connecting" ? (
        <div aria-busy="true" className="flex flex-col gap-1.5 rounded-lg bg-foreground/[0.035] px-2.5 py-2">
          <span className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
            <Spinner size="xs" tone="muted" /> {t("Connecting to the session…")}
          </span>
          <Skeleton className="h-3 w-[85%] rounded-full" />
          <Skeleton className="h-3 w-[60%] rounded-full" />
        </div>
      ) : card.status === "offline" ? (
        <p className="rounded-lg bg-foreground/[0.035] px-2.5 py-2 text-xs leading-relaxed text-muted-foreground">{t("Its engine is not answering. Open the session to reconnect.")}</p>
      ) : card.waitingOnHost > 0 ? (
        <p className="rounded-lg bg-foreground/[0.035] px-2.5 py-2 text-xs text-muted-foreground">{t("Waiting for the host to approve")}</p>
      ) : card.status === "idle" ? (
        card.lastPrompt ? (
          // The title is usually the first prompt; it is not repeated underneath.
          card.lastPrompt.startsWith(card.title.trim().replace(/\s*(…|\.\.\.)$/, "")) ? null : (
          <div className="min-w-0 space-y-0.5">
            <p className="text-2xs text-muted-foreground">{t("Last prompt")}</p>
            <p className="line-clamp-2 text-xs leading-relaxed text-foreground/75">{card.lastPrompt}</p>
          </div>
          )
        ) : (
          <p className="text-xs leading-relaxed text-muted-foreground">{t("Ready for the first prompt")}</p>
        )
      ) : null}

      <div className="mt-auto flex items-center gap-3">
        <People people={card.people} />
        {card.context !== null && card.context >= 0.01 ? <ContextMeter share={card.context} /> : null}
      </div>
    </article>
  );
}

/** An answer sent from a card: busy until the host takes it, and why it did not. */
function useAnswer() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const answer = (send: () => Promise<void>) => {
    setBusy(true);
    setFailed(null);
    send()
      .catch((error: unknown) => setFailed(error instanceof Error && error.message.trim() ? t("Could not send: {reason}", { reason: error.message.trim() }) : t("Could not send. Try again.")))
      .finally(() => setBusy(false));
  };
  return { busy, failed, answer };
}

function Failed({ text }: { text: string | null }) {
  return text ? (
    <span role="alert" className="min-w-0 text-2xs text-destructive-foreground">
      {text}
    </span>
  ) : null;
}

function ApprovalBlock({ room, approval, more }: { room: string; approval: ApprovalView; more: number }) {
  const { busy, failed, answer } = useAnswer();
  // The whole command, never a clipped line: this is what the person allows.
  const subject = approval.folder ? approval.folder.folder : approval.call.subject.trim();
  return (
    <div className="relative z-10 space-y-2 rounded-lg bg-warning/[0.07] p-2.5 ring-1 ring-warning/20">
      <p className="flex items-center gap-1.5 text-2xs font-medium text-warning-foreground">
        <ShieldAlertIcon className="size-3.5" />
        {approval.folder ? t("Wants to open a folder") : t("Wants to use {tool}", { tool: displayName(approval.call.name) })}
        {more > 0 ? <span className="ms-auto font-normal text-muted-foreground">{t("+{count} more", { count: String(more) })}</span> : null}
      </p>
      {subject ? (
        <pre tabIndex={0} aria-label={t("Full command")} className="max-h-40 overflow-auto rounded-md bg-background/60 px-2 py-1.5 font-mono text-2xs leading-relaxed break-all whitespace-pre-wrap text-foreground/90 outline-none ring-1 ring-foreground/8 focus-visible:ring-2 focus-visible:ring-ring">{subject}</pre>
      ) : null}
      <div className="flex items-center gap-1.5">
        <Button size="xs" disabled={busy} onClick={() => answer(() => respond(room, approval.id, approval.folder ? "read" : "once"))}>
          {busy ? <Spinner size="xs" /> : null}
          {approval.folder ? t("Allow reading") : t("Allow once")}
        </Button>
        <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => answer(() => respond(room, approval.id, "reject"))}>
          {t("Reject")}
        </Button>
        <Failed text={failed} />
      </div>
    </div>
  );
}

function QuestionBlock({ question, more, onOpen }: { question: QuestionView; more: number; onOpen: () => void }) {
  return (
    <div className="relative z-10 space-y-2 rounded-lg bg-info/[0.07] p-2.5 ring-1 ring-info/20">
      <p className="flex items-center gap-1.5 text-2xs font-medium text-info-foreground">
        <CircleHelpIcon className="size-3.5" />
        {t("The agent asks")}
        {more > 0 ? <span className="ms-auto font-normal text-muted-foreground">{t("+{count} more", { count: String(more) })}</span> : null}
      </p>
      <p className="line-clamp-2 text-xs leading-relaxed text-foreground/90">{question.items[0].question}</p>
      <Button
        size="xs"
        variant="outline"
        onClick={onOpen}
      >
        {t("Answer")}
      </Button>
    </div>
  );
}

function JoinBlock({ room, request, more }: { room: string; request: JoinRequestView; more: number }) {
  const { busy, failed, answer } = useAnswer();
  return (
    <div className="relative z-10 space-y-2 rounded-lg bg-warning/[0.07] p-2.5 ring-1 ring-warning/20">
      <p className="flex items-center gap-1.5 text-2xs font-medium text-warning-foreground">
        <DoorOpenIcon className="size-3.5 shrink-0" />
        <span className="min-w-0 break-words">{t("{name} wants to join", { name: request.name })}</span>
        {more > 0 ? <span className="ms-auto font-normal text-muted-foreground">{t("+{count} more", { count: String(more) })}</span> : null}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="xs" disabled={busy} onClick={() => answer(() => decideJoin(room, request.id, "allow"))}>
          {busy ? <Spinner size="xs" /> : null}
          {t("Let in")}
        </Button>
        <Button size="xs" variant="outline" disabled={busy} onClick={() => answer(() => decideJoin(room, request.id, "viewer"))}>
          {t("Watch only")}
        </Button>
        <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => answer(() => decideJoin(room, request.id, "deny"))}>
          {t("Deny")}
        </Button>
        <Failed text={failed} />
      </div>
    </div>
  );
}

function People({ people }: { people: Participant[] }) {
  const shown = people.slice(0, 4);
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <div className="flex -space-x-1.5">
        {shown.map((person) => (
          <span key={person.id} className={cn("rounded-full ring-2 ring-card", !person.connected && "opacity-40 grayscale")} title={`${person.name}${person.connected ? "" : ` (${t("away")})`}`}>
            <Avatar name={person.name} className="size-5" />
          </span>
        ))}
      </div>
      <span className="truncate text-2xs text-muted-foreground tabular-nums">
        {people.length === 1 ? people[0]!.name : people.length > 1 ? t("{count} people", { count: String(people.length) }) : ""}
      </span>
    </div>
  );
}

function ContextMeter({ share }: { share: number }) {
  const percent = Math.min(100, Math.round(share * 100));
  return (
    <span className="ms-auto flex items-center gap-1.5 text-2xs text-muted-foreground tabular-nums" title={t("Context used")}>
      <span className="h-1 w-10 overflow-hidden rounded-full bg-foreground/10">
        <span className={cn("block h-full rounded-full", percent >= 80 ? "bg-warning" : "bg-foreground/45")} style={{ width: `${Math.max(percent, 3)}%` }} />
      </span>
      {percent}%
    </span>
  );
}
